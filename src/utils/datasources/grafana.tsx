import { DataFrame, Field, FieldType, PanelData, SelectableValue, TypedVariableModel, dateTime } from "@grafana/data"
import { LocationService, TemplateSrv, getDataSourceSrv } from "@grafana/runtime"
import { IData, IModel, ISelect } from "../types"
import moment from "moment"
import { getMean } from "utils/utils"
import log from "utils/logger"
import { infinityDatasourceType } from "utils/constants"

export const checkIfVariableExists = (templateSrv: TemplateSrv, id?: string) => {
    const dashboard_variables: TypedVariableModel[] = templateSrv.getVariables().filter(item => item.type === 'constant' || item.type === 'textbox' || item.type === 'custom')
    if (id === undefined || !dashboard_variables.find((v: TypedVariableModel) => v.name === id)) {
        throw new Error('It is necessary to assign a constant variable')
    }
}

export const saveVariableValue = (locationService: LocationService, id: string, value: string) => {
    let queryObj: any = {}
    queryObj[("var-" + id)] = value
    locationService.partial(queryObj, true)
}

export const getVariableValue = (replaceVariables: any, id: string) => {
    return replaceVariables('$' + id)
}

export const getOptionsVariable = (templateSrv: TemplateSrv): ISelect[] => {
    return templateSrv.getVariables()
        .filter((item: TypedVariableModel) => item.type === 'constant' || item.type === 'textbox' || item.type === 'custom')
        .map((item: TypedVariableModel) => {
            return {
                label: item.name,
                value: item.name,
                description: (item.description === null) ? undefined : item.description
            }
        })
}

/** Infinity datasources available in Grafana, as select options (`value` is the datasource uid). */
export const getInfinityDatasourceOptions = (): Array<SelectableValue<string>> => {
    return getDataSourceSrv().getList()
        .filter(ds => ds.type === infinityDatasourceType || ds.meta.id === infinityDatasourceType)
        .map(ds => ({ label: ds.name, value: ds.uid }))
}

const applyType = (value: any) => {
    if (moment(value).isValid()) {
        return dateTime(Date.parse(value))
    } else if (!isNaN(value)) {
        return Number(value)
    } else {
        return String(value)
    }
}

export const getArrayOfData = (data: PanelData, idQuery: string, fieldTag: string, isListValues: boolean, hasSpecificNumberOfValues?: number) => {
    log.info("[getArrayOfData] Starting to extract array of data");
    log.debug("[getArrayOfData] idQuery:", idQuery, "fieldTag:", fieldTag, "isListValues:", isListValues, "hasSpecificNumberOfValues:", hasSpecificNumberOfValues);

    let res: IData[] = []
    const serieData: DataFrame | undefined = data.series.find((serie) => serie.refId === idQuery)
    if (!serieData) {
        log.warn(`[getArrayOfData] No series found with refId=${idQuery}`);
        return res;
    }
    log.debug("[getArrayOfData] Series found:", serieData);

    const fieldTagData = serieData.fields.find((field) => field.name === fieldTag)
    if (!fieldTagData || fieldTagData.values.length === 0) {
        log.warn(`[getArrayOfData] Field '${fieldTag}' not found or empty`);
        return res;
    }
    log.debug("[getArrayOfData] Field tag data found with", fieldTagData.values.length, "values");

    const allValues = serieData.fields.filter((field) => field.name !== fieldTag)
    const arrValues = fieldTagData.values

    log.debug("[getArrayOfData] allValues (fields excluding fieldTag):", allValues.map(f => f.name));
    log.trace("[getArrayOfData] allValues detailed content:", allValues);
    log.debug("[getArrayOfData] arrValues (fieldTag values):", arrValues);

    const aggregatedData = new Map<any, number[]>();

    if (arrValues !== null && arrValues !== undefined && arrValues.length > 0) {
        log.debug("[getArrayOfData] Starting aggregation loop...");
        for (let idx = 0; idx < arrValues.length; idx++) {
            const currentId = arrValues.get(idx);

            let values: number[] = []
            allValues.forEach((field) => {
                values.push(field.values.get(idx))
            })

            log.trace(`[getArrayOfData] Index ${idx}: tag='${currentId}', raw values:`, values);

            if (aggregatedData.has(currentId)) {
                const existingValues = aggregatedData.get(currentId)!;
                aggregatedData.set(currentId, existingValues.concat(values));
                log.trace(`[getArrayOfData] Appended values to existing tag='${currentId}'`);
            } else {
                aggregatedData.set(currentId, values);
                log.trace(`[getArrayOfData] Created new entry for tag='${currentId}'`);
            }
        }
        log.debug("[getArrayOfData] Aggregation loop finished.");
        log.trace("[getArrayOfData] Aggregated data map:", aggregatedData);
    } else {
        log.warn("[getArrayOfData] arrValues (fieldTag values) is empty or null.");
        return res;
    }

    log.debug("[getArrayOfData] Processing aggregated data to create final result...");
    aggregatedData.forEach((allRawValues, id) => {
        let mean = getMean(allRawValues);
        log.trace(`[getArrayOfData] Processing tag='${id}': total raw values:`, allRawValues, "mean:", mean);

        let finalValues: number[] = allRawValues;

        if (isListValues && hasSpecificNumberOfValues !== undefined && hasSpecificNumberOfValues > 0) {
            finalValues = finalValues.map((v) => (v === null) ? mean : v);
            if (finalValues.length < hasSpecificNumberOfValues) {
                const padding = Array(hasSpecificNumberOfValues - finalValues.length).fill(null);
                finalValues = finalValues.concat(padding);
                log.trace(`[getArrayOfData] Padded values for tag='${id}' to ${hasSpecificNumberOfValues}:`, finalValues);
            } else if (finalValues.length > hasSpecificNumberOfValues) {
                finalValues = finalValues.slice(0, hasSpecificNumberOfValues);
                log.trace(`[getArrayOfData] Trimmed values for tag='${id}' to ${hasSpecificNumberOfValues}:`, finalValues);
            }
        }
        res.push({
            id: id,
            raw_values: finalValues,
            default_value: mean
        });
        log.trace(`[getArrayOfData] Final result added for tag='${id}':`, res[res.length - 1]);
    });

    log.info(`[getArrayOfData] Completed extraction of ${res.length} unique data items`);
    log.debug("[getArrayOfData] Final data array:", res);

    return res
}

/** Reads the value at `idx` regardless of whether the Grafana version exposes the field values as an array or a Vector. */
const getFieldValue = (field: Field, idx: number): unknown => {
    const values = field.values as unknown
    return Array.isArray(values) ? values[idx] : (values as { get: (i: number) => unknown }).get(idx)
}

/**
 * Converts a time cell to epoch ms. Numbers are already epoch ms (Grafana convention);
 * strings are parsed with Grafana's `dateTime`. Returns undefined when it cannot be parsed.
 */
const parseTimeToEpochMs = (value: unknown): number | undefined => {
    if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
    if (typeof value === 'string' || value instanceof Date) {
        const parsed = dateTime(value)
        return parsed.isValid() ? parsed.valueOf() : undefined
    }
    return undefined
}

const toFiniteNumber = (value: unknown): number | undefined => {
    if (value === null || value === undefined || value === '') return undefined
    const num = Number(value)
    return Number.isFinite(num) ? num : undefined
}

/**
 * Extracts a multivariate time series from a Grafana query result.
 *
 * - Long format (`model.columnTag` set): one row per (time, tag, value).
 * - Wide format (`model.columnTag` empty): one column per tag, named as the tag id.
 *
 * All tags share a single time axis (sorted union of timestamps). Gaps are forward-filled and then
 * back-filled so every line has the same length, which is what the models expect.
 * Only the tags configured in the model are kept.
 *
 * @throws Error when the time column cannot be found in the query result.
 */
export const getTimeSeriesFromQuery = (data: PanelData, refId: string, model: IModel): { timestamps: number[]; data: IData[] } => {
    log.info("[getTimeSeriesFromQuery] Starting to extract time series", { refId, long: Boolean(model.columnTag) });

    const empty = { timestamps: [] as number[], data: [] as IData[] }
    const frames: DataFrame[] = data.series.filter((serie) => serie.refId === refId)
    if (frames.length === 0) {
        log.warn(`[getTimeSeriesFromQuery] No series found with refId=${refId}`);
        return empty
    }

    const modelTagIds = new Set(model.tags.map((tag) => tag.id))
    const valuesByTag = new Map<string, Map<number, number>>()
    const allTimestamps = new Set<number>()
    let skippedRows = 0

    const storePoint = (tagId: string, time: number, value: number) => {
        if (!modelTagIds.has(tagId)) return
        allTimestamps.add(time)
        const points = valuesByTag.get(tagId) ?? new Map<number, number>()
        points.set(time, value)
        valuesByTag.set(tagId, points)
    }

    frames.forEach((frame) => {
        // A query without results returns frames with no columns or no rows. That means "no data" (the caller shows
        // its own message), not a wrong column configuration, so the columns must not be checked.
        if (frame.fields.every((field) => field.values.length === 0)) {
            log.warn(`[getTimeSeriesFromQuery] Empty frame in query '${refId}'`);
            return
        }
        const timeField = model.columnTime
            ? frame.fields.find((field) => field.name === model.columnTime)
            : frame.fields.find((field) => field.type === FieldType.time)
        if (!timeField) {
            throw new Error(`Time column '${model.columnTime ?? '(first time field)'}' not found in query '${refId}'`)
        }

        if (model.columnTag) {
            const tagField = frame.fields.find((field) => field.name === model.columnTag)
            if (!tagField) {
                throw new Error(`Tags column '${model.columnTag}' not found in query '${refId}'`)
            }
            const valueField = model.columnValue
                ? frame.fields.find((field) => field.name === model.columnValue)
                : frame.fields.find((field) => field.type === FieldType.number && field !== timeField && field !== tagField)
            if (!valueField) {
                throw new Error(`Values column '${model.columnValue ?? '(first numeric field)'}' not found in query '${refId}'`)
            }
            for (let idx = 0; idx < timeField.values.length; idx++) {
                const time = parseTimeToEpochMs(getFieldValue(timeField, idx))
                const value = toFiniteNumber(getFieldValue(valueField, idx))
                if (time === undefined || value === undefined) {
                    skippedRows++
                    continue
                }
                storePoint(String(getFieldValue(tagField, idx)), time, value)
            }
        } else {
            const tagFields = frame.fields.filter((field) => field !== timeField && modelTagIds.has(field.name))
            for (let idx = 0; idx < timeField.values.length; idx++) {
                const time = parseTimeToEpochMs(getFieldValue(timeField, idx))
                if (time === undefined) {
                    skippedRows++
                    continue
                }
                tagFields.forEach((field) => {
                    const value = toFiniteNumber(getFieldValue(field, idx))
                    if (value !== undefined) storePoint(field.name, time, value)
                })
            }
        }
    })

    if (skippedRows > 0) {
        log.warn(`[getTimeSeriesFromQuery] ${skippedRows} rows skipped (unparseable time or value)`);
    }

    const timestamps = Array.from(allTimestamps).sort((a, b) => a - b)
    const res: IData[] = []

    model.tags.forEach((tag) => {
        const points = valuesByTag.get(tag.id)
        if (!points || points.size === 0) {
            log.warn(`[getTimeSeriesFromQuery] Tag '${tag.id}' has no data in the query result`);
            return
        }

        // Forward-fill first; leading gaps (no previous value) are then back-filled
        const filled: Array<number | undefined> = []
        let last: number | undefined = undefined
        let gaps = 0
        timestamps.forEach((time) => {
            const value = points.get(time)
            if (value === undefined) gaps++
            last = value ?? last
            filled.push(last)
        })
        const firstKnown = filled.find((value) => value !== undefined) as number
        const series = filled.map((value) => value ?? firstKnown)

        if (gaps > 0) {
            log.warn(`[getTimeSeriesFromQuery] Tag '${tag.id}' had ${gaps} gaps filled with neighbouring values`);
        }
        res.push({
            id: tag.id,
            raw_values: series,
            default_value: getMean(series)
        })
    })

    log.info(`[getTimeSeriesFromQuery] Completed: ${res.length} tags, ${timestamps.length} timestamps`);
    return { timestamps, data: res }
}

export const getExtraInfo = (data: PanelData, idQuery: string, fieldName: string, fieldValue: string) => {
    let res: { [key: string]: any } = {}
    const serieData: DataFrame | undefined = data.series.find((serie) => serie.refId === idQuery)
    if (serieData) {
        const fieldNameData = serieData.fields.find((field) => field.name === fieldName)
        const fieldValueData = serieData.fields.find((field) => field.name === fieldValue)
        if (fieldNameData && fieldValueData) {
            fieldNameData.values.toArray().forEach((name: string, idx: number) => {
                res = {
                    ...res,
                    [name]: applyType(fieldValueData.values.get(idx))
                }
            })
        }
    }
    return res
}


