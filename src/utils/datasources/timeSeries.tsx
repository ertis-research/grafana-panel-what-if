import { dateTime, dateTimeFormat } from "@grafana/data";
import log from "utils/logger";
import { idDefault, idNew, variableOutput, variableOutputTime, varEachInput, varEachInputEnd, varEachTag, varEachTagEnd, varInput, varTag, varTime, varTimestamps } from "../constants";
import { PreprocessCodeDefault } from "../default";
import { Calc, IData, IDataCollection, IDataPred, ISeriesModifier, SeriesModifierOperation, SeriesPointState, IFormat, IModel, IModelConnection, IResult, IResultByConnection, ITag, ITimeSeriesPrediction } from "../types";
import { checkAbort, constrainTagValue, deepCopy, getBinaryOptions, getConnections } from "../utils";
import { applyPreprocess, applyScaler, buildConnectionRequest } from "./predictions";

/**
 * Time series prediction pipeline. It is fully isolated from the single instant one
 * (`predictions.tsx`), which it only reuses for preprocess, scaler and connection request building.
 */

const pulse = () => new Promise(resolve => setTimeout(resolve, 0));

/** Max number of characters of a model response included in error messages. */
const ERROR_BODY_PREVIEW_LENGTH = 200

/** Template used when the model format has no input template. */
const DEFAULT_INPUT_TEMPLATE = `[${varInput}, ${varTimestamps}]`
/** Template used when the model format has no output template. */
const DEFAULT_OUTPUT_TEMPLATE = `[${variableOutput}, ${variableOutputTime}]`

/* -------------------------------------------------- */
/* MODIFIERS */
/* -------------------------------------------------- */

/** Significant digits kept in modified values to hide floating point noise (0.1 * 3 = 0.30000000000000004). */
const MODIFIER_PRECISION_DIGITS = 12

/**
 * Codes of the validation errors specific to tag value constraints, so the UI can show a localized message
 * instead of the English `message`.
 * - `binaryOnlyAllowed`: a binary tag only accepts `'set'` to one of its two values, or `'invert'`.
 * - `valueOutOfRange`: `'set'` to a value outside the [min, max] of the tag.
 * - `invertRequiresBinary`: `'invert'` on a tag that is not binary.
 */
export type SeriesModifierErrorCode = 'binaryOnlyAllowed' | 'valueOutOfRange' | 'invertRequiresBinary'

/** Validation error of a modifier that carries a `code` (see `SeriesModifierErrorCode`). */
export class SeriesModifierError extends Error {
    readonly code: SeriesModifierErrorCode

    constructor(code: SeriesModifierErrorCode, message: string) {
        super(message)
        this.name = 'SeriesModifierError'
        this.code = code
    }
}

/**
 * Applies one modifier operation to a single value, rounding away floating point noise.
 * `'invert'` needs the binary `tag`: the base snaps to the nearest option and the other one is returned.
 * @throws Error when `'invert'` is used with a tag that is not binary.
 */
const operateModifier = (operation: SeriesModifierOperation, value: number, base: number, tag?: ITag): number => {
    let result: number
    switch (operation) {
        case Calc.sum: result = base + value; break
        case Calc.sub: result = base - value; break
        case Calc.mul: result = base * value; break
        case Calc.div: result = base / value; break
        case 'percent': result = base * (1 + value / 100); break
        case 'set': result = value; break
        case 'invert': {
            const options = getBinaryOptions(tag)
            if (!options) throw new SeriesModifierError('invertRequiresBinary', 'Invert is only allowed in binary tags')
            result = constrainTagValue(tag, base) === options[0].value ? options[1].value : options[0].value
            break
        }
    }
    return Number.isFinite(result) ? Number(result.toPrecision(MODIFIER_PRECISION_DIGITS)) : result
}

const isTimestampInRange = (timestamp: number, fromTime: number, toTime: number): boolean => timestamp >= fromTime && timestamp <= toTime

const isInModifierRange = (modifier: ISeriesModifier, timestamp: number): boolean => isTimestampInRange(timestamp, modifier.fromTime, modifier.toTime)

/**
 * Number of series timestamps inside [`fromTime`, `toTime`] (epoch ms), both ends included.
 * The ends do not need to be timestamps of the series; a reversed range (`fromTime` > `toTime`) contains none.
 */
export const countTimestampsInRange = (timestamps: number[], fromTime: number, toTime: number): number =>
    timestamps.reduce((count, timestamp) => count + (isTimestampInRange(timestamp, fromTime, toTime) ? 1 : 0), 0)

/**
 * Validates a modifier before adding it to a line.
 * With a constrained `tag`: binary tags only accept `'set'` to one of their values or `'invert'`; numeric tags
 * reject `'invert'` and a `'set'` outside [min, max].
 * @throws Error when the value is not finite, the division is by zero or the range is invalid;
 * `SeriesModifierError` (with `code`) when the tag constraints are not respected.
 */
export const validateSeriesModifier = (modifier: ISeriesModifier, tag?: ITag): void => {
    const binaryOptions = getBinaryOptions(tag)
    if (modifier.operation === 'invert') {
        if (!binaryOptions) throw new SeriesModifierError('invertRequiresBinary', 'Invert is only allowed in binary tags')
    } else {
        if (!Number.isFinite(modifier.value)) {
            throw new Error('The modifier value must be a finite number')
        }
        if (binaryOptions && (modifier.operation !== 'set' || !binaryOptions.some((o) => o.value === modifier.value))) {
            throw new SeriesModifierError('binaryOnlyAllowed', 'Binary tags only allow setting one of their two values or inverting')
        }
        if (modifier.operation === 'set' && tag && !binaryOptions) {
            const { min, max } = tag
            const outOfRange = (Number.isFinite(min) && modifier.value < (min as number)) || (Number.isFinite(max) && modifier.value > (max as number))
            // Contradictory limits (min > max) are ignored, like in constrainTagValue
            const contradictory = Number.isFinite(min) && Number.isFinite(max) && (min as number) > (max as number)
            if (outOfRange && !contradictory) {
                throw new SeriesModifierError('valueOutOfRange', `The value ${modifier.value} is outside the limits of the tag`)
            }
        }
    }
    if (modifier.operation === Calc.div && modifier.value === 0) {
        throw new Error('Division by zero is not allowed')
    }
    if (!Number.isFinite(modifier.fromTime) || !Number.isFinite(modifier.toTime) || modifier.fromTime > modifier.toTime) {
        throw new Error(`Invalid time range: ${modifier.fromTime}..${modifier.toTime}`)
    }
}

/**
 * Applies the first `count` modifiers in order (each one only on the points whose timestamp is inside its range).
 * After each modifier the touched points are forced into the tag constraints (clamp / snap / nearest binary
 * value); untouched points stay as imported, even when they violate the constraints. Manual overrides are not considered here.
 * @param strict when true a non finite intermediate result throws; otherwise the point keeps its previous value
 * (rendering must never fail because of a modifier that was valid when it was added).
 * @returns the series and how many point changes were caused by the constraints in the LAST applied modifier.
 */
const runModifierChain = (raw: number[], timestamps: number[], modifiers: ISeriesModifier[], count: number, strict: boolean, tag?: ITag): { values: number[], lastClampedCount: number } => {
    const series = [...raw]
    let lastClampedCount = 0
    modifiers.slice(0, count).forEach((modifier) => {
        lastClampedCount = 0
        series.forEach((current, idx) => {
            if (!isInModifierRange(modifier, timestamps[idx])) return
            let result: number
            try {
                result = operateModifier(modifier.operation, modifier.value, current, tag)
            } catch (err) {
                if (strict) throw err
                return
            }
            if (!Number.isFinite(result)) {
                if (strict) throw new Error(`The modifier gives a non finite value at point ${idx}`)
                return
            }
            const constrained = constrainTagValue(tag, result)
            if (constrained !== result) lastClampedCount++
            series[idx] = constrained
        })
    })
    return { values: series, lastClampedCount }
}

const applyModifierChain = (raw: number[], timestamps: number[], modifiers: ISeriesModifier[], count: number, strict: boolean, tag?: ITag): number[] =>
    runModifierChain(raw, timestamps, modifiers, count, strict, tag).values

/**
 * Number of points that the LAST modifier of `modifiers` changes only because of the tag constraints (clamped to
 * min/max or snapped to the step / binary value). Call it with the existing chain plus the new modifier to
 * preview "this modifier would clamp N points".
 */
export const countClampedPoints = (raw: number[], timestamps: number[], modifiers: ISeriesModifier[], tag?: ITag): number =>
    runModifierChain(raw, timestamps, modifiers, modifiers.length, false, tag).lastClampedCount

/** Original series of a line with all its modifiers applied (no manual overrides). */
export const getModifiedSeries = (data: IData, timestamps: number[], tag?: ITag): number[] =>
    applyModifierChain(data.raw_values ?? [], timestamps, data.modifiers ?? [], (data.modifiers ?? []).length, false, tag)

/**
 * Effective series of a line: per point the manual override (`new_values`) when present, otherwise the
 * original value with all the modifiers applied. `overrides` replaces `data.new_values` (e.g. a drag in progress).
 */
export const getEffectiveSeries = (data: IData, timestamps: number[], overrides: Array<number | null | undefined> = data.new_values ?? [], tag?: ITag): number[] =>
    getModifiedSeries(data, timestamps, tag).map((value, idx) => overrides[idx] ?? value)

/**
 * Why each point differs from the original series: `manual` (override, unless it just restates the original
 * value that no modifier changes), `modifier` (changed only by modifiers) or `original`.
 */
export const getPointStates = (data: IData, timestamps: number[], overrides: Array<number | null | undefined> = data.new_values ?? [], tag?: ITag): SeriesPointState[] => {
    const raw = data.raw_values ?? []
    const modified = getModifiedSeries(data, timestamps, tag)
    return raw.map((original, idx) => {
        const override = overrides[idx] ?? null
        if (override !== null) return (override !== original || modified[idx] !== original) ? 'manual' : 'original'
        return modified[idx] !== original ? 'modifier' : 'original'
    })
}

/** Number of points of a line that differ from the original series. */
export const countModifiedPoints = (data: IData | undefined, timestamps: number[] | undefined, tag?: ITag): number =>
    data && timestamps ? getPointStates(data, timestamps, data.new_values ?? [], tag).filter((state) => state !== 'original').length : 0

/** True when the line has any manual override or modifier (what "Reset line" clears). */
export const hasLineModifications = (data?: IData): boolean =>
    !!data && ((data.modifiers?.length ?? 0) > 0 || !!data.new_values?.some((v) => v !== null && v !== undefined))

/** Sample of what a modifier does to the first point of its range, at its position in the chain. */
export interface IModifierSample {
    timestamp: number
    /** Value of the point before the modifier (previous modifiers applied, overrides ignored). */
    before: number
    /** Value of the point after the modifier. */
    after: number
    /** The point has a manual override, so the line does not show `after`. */
    hiddenByOverride: boolean
}

/**
 * Sample for the modifier at `index` of `modifiers`, over the first point of its range.
 * Returns undefined when no point of the line is inside the range.
 */
export const getModifierSample = (data: IData, timestamps: number[], modifiers: ISeriesModifier[], index: number, tag?: ITag): IModifierSample | undefined => {
    const modifier = modifiers[index]
    const raw = data.raw_values ?? []
    const idx = modifier ? timestamps.findIndex((t) => isInModifierRange(modifier, t)) : -1
    if (idx < 0 || idx >= raw.length) return undefined
    const before = applyModifierChain(raw, timestamps, modifiers, index, false, tag)[idx]
    let after = before
    try {
        after = constrainTagValue(tag, operateModifier(modifier.operation, modifier.value, before, tag))
    } catch (err) {
        log.warn('[getModifierSample] Modifier cannot be applied to the tag:', err instanceof Error ? err.message : err)
    }
    return {
        timestamp: timestamps[idx],
        before,
        after,
        hiddenByOverride: (data.new_values?.[idx] ?? null) !== null
    }
}

/**
 * Returns the modifiers of a line with `modifier` appended, after checking it is valid and gives finite values.
 * The inputs are never mutated.
 * @throws Error when the modifier is invalid (including the tag constraints) or produces a non finite value.
 */
export const appendSeriesModifier = (data: IData, timestamps: number[], modifier: ISeriesModifier, tag?: ITag): ISeriesModifier[] => {
    validateSeriesModifier(modifier, tag)
    const next = [...(data.modifiers ?? []), modifier]
    applyModifierChain(data.raw_values ?? [], timestamps, next, next.length, true, tag)
    return next
}

/* -------------------------------------------------- */
/* TIMESTAMPS */
/* -------------------------------------------------- */

/**
 * Serializes an epoch ms timestamp according to `IFormat.timeFormat`.
 * `iso` gives an ISO 8601 string, `epoch_s`/`epoch_ms` give numbers, and any other value is
 * a moment pattern rendered in UTC (e.g. `YYYY-MM-DD HH:mm:ssZ` -> `2026-01-01 00:00:00+00:00`).
 */
export const formatTimestamp = (epochMs: number, timeFormat?: string): string | number => {
    switch (timeFormat) {
        case undefined:
        case '':
        case 'iso':
            return dateTime(epochMs).toISOString()
        case 'epoch_ms':
            return epochMs
        case 'epoch_s':
            return Math.floor(epochMs / 1000)
        default:
            return dateTimeFormat(epochMs, { format: timeFormat, timeZone: 'utc' })
    }
}

/**
 * Converts a timestamp returned by the model into epoch ms. Numbers below 1e11 are considered
 * seconds (1e11 s would be year 5138, 1e11 ms is 1973).
 * @throws Error when the value cannot be interpreted as a date.
 */
const parseOutputTimestamp = (value: unknown): number => {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return Math.abs(value) < 1e11 ? value * 1000 : value
    }
    if (typeof value === 'string') {
        if (/^-?\d+(\.\d+)?$/.test(value.trim())) {
            return parseOutputTimestamp(Number(value))
        }
        const parsed = dateTime(value)
        if (parsed.isValid()) return parsed.valueOf()
    }
    throw new Error(`Model response contains an invalid timestamp: ${JSON.stringify(value)}`)
}

/* -------------------------------------------------- */
/* INPUT BODY */
/* -------------------------------------------------- */

/** Replaces every occurrence of `placeholder` (no regex, so placeholders are never interpreted). */
const replaceAllText = (text: string, placeholder: string, value: string): string => text.split(placeholder).join(value)

/**
 * Builds the request body of a time series model.
 *
 * Placeholders (all occurrences are replaced):
 * - `$input`: one row per instant, `[f1..fM],[f1..fM],...` without outer brackets (tags in `tagOrder`).
 * - `$timestamps`: JSON array of the timestamps formatted with `format.timeFormat`.
 * - `$each ... $end-each`: repeated once per instant (joined by `,`); inside it `$time` is the formatted
 *   timestamp, `$input` the row values without brackets and `$tag-each $tag : $input $tag-end-each`
 *   repeats for every tag with its value at that instant.
 *
 * Without format (or with an empty input template) `[$input, $timestamps]` is used.
 *
 * @param data tag -> values, every list having the same length as `timestamps`.
 * @param tagOrder preferred order of the tags; tags not present in `data` are ignored.
 * @throws Error when a tag has a different number of values than timestamps.
 */
export const buildTimeSeriesRequestBody = (data: IDataPred, timestamps: number[], tagOrder: string[], format?: IFormat): string => {
    const tags = [...tagOrder.filter((tag) => tag in data), ...Object.keys(data).filter((tag) => !tagOrder.includes(tag))]
    tags.forEach((tag) => {
        if (data[tag].length !== timestamps.length) {
            throw new Error(`Tag '${tag}' has ${data[tag].length} values but there are ${timestamps.length} timestamps`)
        }
    })

    const formattedTimes = timestamps.map((ts) => formatTimestamp(ts, format?.timeFormat))
    const rows = timestamps.map((_, idx) => tags.map((tag) => data[tag][idx]))
    const rowText = (idx: number) => {
        const json = JSON.stringify(rows[idx])
        return json.substring(1, json.length - 1)
    }

    const template = format?.input && format.input.trim() !== '' ? format.input : DEFAULT_INPUT_TEMPLATE

    /** Expands one `$each` body for a single instant. */
    const expandInstant = (eachBody: string, idx: number): string => {
        const expandPlain = (text: string) => replaceAllText(replaceAllText(text, varTime, JSON.stringify(formattedTimes[idx])), varInput, rowText(idx))

        const tagStart = eachBody.indexOf(varEachTag)
        const tagEnd = eachBody.indexOf(varEachTagEnd)
        if (tagStart === -1 || tagEnd === -1 || tagEnd < tagStart) {
            return expandPlain(eachBody)
        }

        const tagTemplate = eachBody.slice(tagStart + varEachTag.length, tagEnd).trim()
        const tagsText = tags.map((tag) => replaceAllText(replaceAllText(tagTemplate, varInput, JSON.stringify(data[tag][idx])), varTag, JSON.stringify(tag))).join(",")
        return expandPlain(eachBody.slice(0, tagStart)) + tagsText + expandPlain(eachBody.slice(tagEnd + varEachTagEnd.length))
    }

    // Placeholders are replaced segment by segment so that expanded values (e.g. tag names) are never re-interpreted
    const globalReplace = (text: string): string => {
        const withTimestamps = replaceAllText(text, varTimestamps, JSON.stringify(formattedTimes))
        return replaceAllText(withTimestamps, varInput, timestamps.map((_, idx) => "[" + rowText(idx) + "]").join(","))
    }

    let body = ""
    let rest = template
    while (true) {
        const start = rest.indexOf(varEachInput)
        const end = start === -1 ? -1 : rest.indexOf(varEachInputEnd, start)
        if (start === -1 || end === -1) {
            body += globalReplace(rest)
            break
        }
        const eachBody = rest.slice(start + varEachInput.length, end).trim()
        body += globalReplace(rest.slice(0, start)) + timestamps.map((_, idx) => expandInstant(eachBody, idx)).join(",")
        rest = rest.slice(end + varEachInputEnd.length)
    }

    log.debug("[buildTimeSeriesRequestBody] Body generated, length:", body.length);
    return body
}

/* -------------------------------------------------- */
/* OUTPUT PARSER */
/* -------------------------------------------------- */

const SENTINEL_OUTPUT = "__WHATIF_SENTINEL_OUTPUT__"
const SENTINEL_OUTPUT_TIME = "__WHATIF_SENTINEL_OUTPUT_TIME__"

type JsonValue = unknown

const containsSentinel = (tpl: JsonValue): boolean => {
    if (tpl === SENTINEL_OUTPUT || tpl === SENTINEL_OUTPUT_TIME) return true
    if (Array.isArray(tpl)) return tpl.some(containsSentinel)
    if (tpl !== null && typeof tpl === 'object') return Object.values(tpl as Record<string, JsonValue>).some(containsSentinel)
    return false
}

const toOutputNumber = (value: unknown): number => {
    const num = typeof value === 'string' && value.trim() === '' ? NaN : Number(value)
    if (!Number.isFinite(num)) {
        throw new Error(`Model response contains a non numeric value: ${JSON.stringify(value)}`)
    }
    return num
}

/**
 * Parses the response of a time series model with the output template of its format.
 *
 * The template is a JSON "stencil": `$output` and `$output-time` mark where the values/timestamps are.
 * Both the template and the response are parsed and walked in parallel (no regex), so any JSON layout works.
 * A template array with a single element containing placeholders is a repeated pattern applied to every
 * element of the response array (e.g. `[[$output-time, $output]]` or `[{"t": $output-time, "v": $output}]`).
 *
 * Without `$output-time` in the template the returned timestamps are undefined (see `alignPredictionTimestamps`).
 *
 * @throws Error when the response is not JSON or does not match the template.
 */
export const parseTimeSeriesOutput = (text: string, format?: IFormat): ITimeSeriesPrediction => {
    const outputTemplate = format?.output && format.output.trim() !== '' ? format.output : DEFAULT_OUTPUT_TEMPLATE

    // $output-time must be replaced first because it contains $output. Quoted placeholders are accepted too.
    const sentinelTemplate = outputTemplate
        .split(`"${variableOutputTime}"`).join(JSON.stringify(SENTINEL_OUTPUT_TIME))
        .split(`"${variableOutput}"`).join(JSON.stringify(SENTINEL_OUTPUT))
        .split(variableOutputTime).join(JSON.stringify(SENTINEL_OUTPUT_TIME))
        .split(variableOutput).join(JSON.stringify(SENTINEL_OUTPUT))

    let template: JsonValue
    try {
        template = JSON.parse(sentinelTemplate)
    } catch (err) {
        throw new Error(`The output template of the format is not valid JSON: ${outputTemplate}`)
    }

    let response: JsonValue
    try {
        response = JSON.parse(text)
    } catch (err) {
        log.error("[parseTimeSeriesOutput] Response is not JSON:", text.slice(0, ERROR_BODY_PREVIEW_LENGTH));
        throw new Error(`The model response is not valid JSON: ${text.slice(0, ERROR_BODY_PREVIEW_LENGTH)}`)
    }

    const values: number[] = []
    const rawTimes: unknown[] = []

    const collect = (target: unknown[], found: unknown) => {
        if (Array.isArray(found)) target.push(...found)
        else target.push(found)
    }

    const walk = (tpl: JsonValue, resp: JsonValue, path: string): void => {
        if (tpl === SENTINEL_OUTPUT) {
            collect(values, resp)
        } else if (tpl === SENTINEL_OUTPUT_TIME) {
            collect(rawTimes, resp)
        } else if (Array.isArray(tpl)) {
            if (!containsSentinel(tpl)) return
            if (!Array.isArray(resp)) {
                throw new Error(`The model response does not match the output template: expected an array at '${path}'`)
            }
            if (tpl.length === 1) {
                resp.forEach((element, idx) => walk(tpl[0], element, `${path}[${idx}]`))
            } else {
                tpl.forEach((element, idx) => {
                    if (!containsSentinel(element)) return
                    if (idx >= resp.length) {
                        throw new Error(`The model response does not match the output template: missing element ${idx} at '${path}'`)
                    }
                    walk(element, resp[idx], `${path}[${idx}]`)
                })
            }
        } else if (tpl !== null && typeof tpl === 'object') {
            if (resp === null || typeof resp !== 'object' || Array.isArray(resp)) {
                throw new Error(`The model response does not match the output template: expected an object at '${path}'`)
            }
            Object.entries(tpl as Record<string, JsonValue>).forEach(([key, child]) => {
                if (!containsSentinel(child)) return
                if (!(key in (resp as Record<string, JsonValue>))) {
                    throw new Error(`The model response does not match the output template: missing key '${key}' at '${path}'`)
                }
                walk(child, (resp as Record<string, JsonValue>)[key], `${path}.${key}`)
            })
        }
    }

    walk(template, response, '$')

    if (values.length === 0) {
        throw new Error("The model response does not match the output template: no values were found")
    }

    const numericValues = values.map(toOutputNumber)
    if (rawTimes.length === 0) {
        return { values: numericValues }
    }
    if (rawTimes.length !== numericValues.length) {
        throw new Error(`The model response has ${numericValues.length} values but ${rawTimes.length} timestamps`)
    }
    return { values: numericValues, timestamps: rawTimes.map(parseOutputTimestamp) }
}

/**
 * Gives timestamps to a prediction that does not carry its own: the K predicted values are assumed to
 * correspond to the last K input timestamps (typical forecast/lookback models). When there are more
 * values than input timestamps no alignment is possible and timestamps stay undefined (the UI uses the index).
 */
export const alignPredictionTimestamps = (prediction: ITimeSeriesPrediction, inputTimestamps: number[]): ITimeSeriesPrediction => {
    if (prediction.timestamps) return prediction
    const count = prediction.values.length
    if (count > inputTimestamps.length) {
        log.warn(`[alignPredictionTimestamps] ${count} predicted values for ${inputTimestamps.length} input timestamps; timestamps left undefined`);
        return prediction
    }
    return { ...prediction, timestamps: inputTimestamps.slice(inputTimestamps.length - count) }
}

/* -------------------------------------------------- */
/* SCENARIOS AND PREPROCESS / SCALER */
/* -------------------------------------------------- */

/**
 * Builds the scenarios to send: `idDefault` (original series) and, only when at least one point was
 * modified, `idNew` (effective series: `new_values` overrides over the original series with the modifiers applied).
 * The tag constraints (`tags`, matched by id) are applied to the points touched by modifiers.
 * @throws Error when timestamps are missing or any series has a different length.
 */
export const prepareTimeSeriesScenarios = (col: IDataCollection, tags: ITag[] = []): IResult[] => {
    const timestamps = col.timestamps
    if (!timestamps || timestamps.length === 0) {
        throw new Error("The collection has no timestamps")
    }

    const defaultData: IDataPred = {}
    const newData: IDataPred = {}
    let hasModifications = false

    col.data.forEach((tagData) => {
        const raw = tagData.raw_values
        if (!raw || raw.length !== timestamps.length) {
            throw new Error(`Tag '${tagData.id}' has ${raw?.length ?? 0} values but there are ${timestamps.length} timestamps`)
        }
        if (tagData.new_values && tagData.new_values.length !== timestamps.length) {
            throw new Error(`Tag '${tagData.id}' has ${tagData.new_values.length} modified values but there are ${timestamps.length} timestamps`)
        }
        defaultData[tagData.id] = [...raw]
        const effective = getEffectiveSeries(tagData, timestamps, undefined, tags.find((t) => t.id === tagData.id))
        if (effective.some((value, idx) => value !== raw[idx])) hasModifications = true
        newData[tagData.id] = effective
    })

    const scenarios: IResult[] = [{ id: idDefault, data: defaultData, timestamps, result: [] }]
    if (hasModifications) {
        scenarios.push({ id: idNew, data: newData, timestamps, result: [] })
    }
    return scenarios
}

/**
 * Applies preprocess and scaler per connection, with the same override rules as the single instant
 * `prepareToPredict` (connection-level beats model-level) and exposing `timestamps` to the preprocess code.
 */
const prepareTimeSeriesForConnections = async (model: IModel, connections: IModelConnection[], scenarios: IResult[], signal?: AbortSignal): Promise<IResult[]> => {
    const prepared: IResult[] = []

    for (const scenario of scenarios) {
        await pulse()
        checkAbort(signal)

        const extraContext = { timestamps: [...(scenario.timestamps ?? [])] }
        const baseData = scenario.data
        const needsGlobalPreprocess = connections.some((conn) => !conn.preprocess)
        let globalPreprocessed: IDataPred | null = null
        if (needsGlobalPreprocess && model.preprocess && model.preprocess !== PreprocessCodeDefault) {
            globalPreprocessed = await applyPreprocess(model.preprocess, deepCopy(baseData), signal, extraContext)
        }

        const byConnection: IResultByConnection[] = []
        for (const conn of connections) {
            let currentData: IDataPred
            if (conn.preprocess) {
                currentData = await applyPreprocess(conn.preprocess, deepCopy(baseData), signal, extraContext)
            } else {
                currentData = globalPreprocessed ? deepCopy(globalPreprocessed) : deepCopy(baseData)
            }

            if (conn.scaler) {
                currentData = await applyScaler(conn.scaler, currentData)
            } else if (model.scaler) {
                currentData = await applyScaler(model.scaler, currentData)
            }

            byConnection.push({ connectionId: conn.uid, connectionName: conn.name, processedData: currentData })
        }
        prepared.push({ ...scenario, result: byConnection })
    }

    return prepared
}

/* -------------------------------------------------- */
/* REQUEST */
/* -------------------------------------------------- */

/**
 * Sends the body to one connection and returns the raw response text.
 * @throws Error with the HTTP status and the beginning of the response body when the request is not OK.
 */
const fetchTimeSeriesResponse = async (conn: IModelConnection, body: string, index: number, signal?: AbortSignal): Promise<string> => {
    const { targetUrl, requestOptions } = buildConnectionRequest(conn, body, signal)
    log.info(`[fetchTimeSeriesResponse][Conn ${index}] Sending HTTP request to model:`, targetUrl);

    const response = await fetch(targetUrl, requestOptions)
    const text = await response.text()
    if (!response.ok) {
        log.error(`[fetchTimeSeriesResponse][Conn ${index}] Request failed with status:`, response.status, "->", text);
        const preview = text.slice(0, ERROR_BODY_PREVIEW_LENGTH)
        throw new Error(`Request failed on connection ${index + 1} (${response.status})${preview ? ": " + preview : ''}`)
    }
    return text
}

/**
 * Predicts a time series collection: one request per scenario and connection, all in parallel.
 * @returns the collection with `results` filled (`IResultByConnection.series` per connection).
 * @throws Error with a descriptive message (invalid input, HTTP error, unparseable response).
 */
export const predictTimeSeriesCollection = async (model: IModel, col: IDataCollection, signal?: AbortSignal): Promise<IDataCollection> => {
    log.info("[predictTimeSeriesCollection] Starting prediction for collection " + col.name);
    checkAbort(signal)

    const connections = getConnections(model).connections ?? []
    if (connections.length === 0) {
        throw new Error("At least one connection is required")
    }

    const scenarios = prepareTimeSeriesScenarios(col, model.tags)
    const prepared = await prepareTimeSeriesForConnections(model, connections, scenarios, signal)
    const tagOrder = model.tags.map((tag) => tag.id)

    const results: IResult[] = prepared.map((scenario) => ({ ...scenario, result: [...scenario.result] }))

    const requests = results.flatMap((scenario, scenarioIdx) =>
        connections.map(async (conn, connIdx) => {
            const connResult = scenario.result[connIdx]
            await pulse()
            checkAbort(signal)

            const body = buildTimeSeriesRequestBody(connResult.processedData as IDataPred, scenario.timestamps as number[], tagOrder, model.format)
            log.debug(`[predictTimeSeriesCollection] Body for scenario ${scenario.id}, connection ${conn.uid}:`, body);
            const text = await fetchTimeSeriesResponse(conn, body, connIdx, signal)
            checkAbort(signal)

            const series = alignPredictionTimestamps(parseTimeSeriesOutput(text, model.format), scenario.timestamps as number[])
            results[scenarioIdx].result[connIdx] = { ...connResult, series }
        })
    )

    try {
        await Promise.all(requests)
    } catch (err) {
        if (err instanceof Error && err.name !== 'AbortError') {
            log.error("[predictTimeSeriesCollection] Prediction failed:", err.message);
        }
        throw err
    }

    log.info("[predictTimeSeriesCollection] Prediction completed successfully");
    return { ...col, results }
}
