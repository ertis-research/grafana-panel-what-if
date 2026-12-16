import { DataFrame, DateTime, dateTime, DurationUnit, rangeUtil } from '@grafana/data'
import log from 'utils/logger'
import { createContext } from 'react'
import { ContextDefault } from './default'
import { FormatTags, IContext, IDataCollection, IExtraCalc, IFormat, IBinaryOption, IModel, ISelect, ITag, Language, ModelType, TagValueType } from './types'
import { ILocalization } from './localization/scheme'
import { messages_es } from './localization/es'
import { messages_en } from './localization/en'

export const Context = createContext<IContext>(ContextDefault)

/**
 * Returns a copy of the tag in the current format. Legacy tags (no `name`) used `description` as the display
 * name, so it moves to `name` and `description` is removed. Idempotent: tags that already have `name` are
 * returned unchanged (as a copy), so new tags with an empty `name` are never reinterpreted.
 */
export const migrateTag = (tag: ITag): ITag => {
  if (tag.name !== undefined) {
    return sanitizeTagConstraints({ ...tag })
  }
  const { description, ...rest } = tag
  return sanitizeTagConstraints({ ...rest, name: description ?? '' })
}

/* -------------------------------------------------- */
/* TAG VALUE CONSTRAINTS (min / max / step / binary) */
/* -------------------------------------------------- */

/** Significant digits kept when snapping, to hide floating point noise (0.1 * 3 = 0.30000000000000004). */
const CONSTRAINT_PRECISION_DIGITS = 12

const roundNoise = (value: number): number => Number(value.toPrecision(CONSTRAINT_PRECISION_DIGITS))

const isValidBinaryOptions = (options: unknown): options is [IBinaryOption, IBinaryOption] =>
  Array.isArray(options) && options.length === 2 &&
  options.every((o) => typeof o === 'object' && o !== null && Number.isFinite((o as IBinaryOption).value)) &&
  (options[0] as IBinaryOption).value !== (options[1] as IBinaryOption).value

/** Binary options of a tag when it is a valid binary tag (`valueType` Binary and two finite, distinct values). */
export const getBinaryOptions = (tag?: ITag): [IBinaryOption, IBinaryOption] | undefined =>
  tag?.valueType === TagValueType.Binary && isValidBinaryOptions(tag.binaryOptions) ? tag.binaryOptions : undefined

/** True when the tag is binary with valid options; a binary tag with invalid options is treated as numeric. */
export const isBinaryTag = (tag?: ITag): boolean => getBinaryOptions(tag) !== undefined

/** Text of a value of a tag: the label of the binary option with that value, otherwise the number as text. */
export const getTagValueLabel = (tag: ITag | undefined, value: number): string => {
  const label = getBinaryOptions(tag)?.find((o) => o.value === value)?.label
  return label && label.trim() !== '' ? label : String(value)
}

/** Finite limits of a numeric tag; both are ignored when they are contradictory (min > max). */
const getNumericLimits = (tag: ITag): { min?: number, max?: number, step?: number } => {
  let min = Number.isFinite(tag.min) ? tag.min : undefined
  let max = Number.isFinite(tag.max) ? tag.max : undefined
  if (min !== undefined && max !== undefined && min > max) {
    min = undefined
    max = undefined
  }
  // The increment only applies over a bounded range (needs both effective limits)
  const step = min !== undefined && max !== undefined && tag.valueStep !== undefined && Number.isFinite(tag.valueStep) && tag.valueStep > 0 ? tag.valueStep : undefined
  return { min, max, step }
}

/** Increment of a numeric tag when it is effective (valid and both min and max set), otherwise undefined. */
export const getEffectiveValueStep = (tag?: ITag): number | undefined =>
  (!tag || isBinaryTag(tag)) ? undefined : getNumericLimits(tag).step

/** True when the tag is numeric and has any effective limit (min, max or valueStep). */
export const hasNumericConstraints = (tag?: ITag): boolean => {
  if (!tag || isBinaryTag(tag)) return false
  const { min, max, step } = getNumericLimits(tag)
  return min !== undefined || max !== undefined || step !== undefined
}

/**
 * Forces a value into what the tag allows: numeric tags are clamped to [min, max] and snapped to the grid
 * `min + k * valueStep` (the increment is ignored unless both min and max are set); binary tags take the nearest of their two values (tie: the first).
 * Tags without constraints and non finite values are returned unchanged.
 */
export const constrainTagValue = (tag: ITag | undefined, value: number): number => {
  if (!tag || !Number.isFinite(value)) return value

  const binary = getBinaryOptions(tag)
  if (binary) {
    return Math.abs(value - binary[1].value) < Math.abs(value - binary[0].value) ? binary[1].value : binary[0].value
  }

  const { min, max, step } = getNumericLimits(tag)
  let result = value
  if (min !== undefined) result = Math.max(result, min)
  if (max !== undefined) result = Math.min(result, max)
  if (step === undefined) return result

  const anchor = min ?? 0
  // Grid index closest to the value, moved inside [min, max] so snapping never leaves the limits
  let index = Math.round((result - anchor) / step)
  if (max !== undefined && roundNoise(anchor + index * step) > max) index = Math.floor(roundNoise((max - anchor) / step))
  if (min !== undefined && roundNoise(anchor + index * step) < min) index = Math.ceil(roundNoise((min - anchor) / step))
  const snapped = roundNoise(anchor + index * step)
  // No grid point inside the limits (range narrower than a step): keep the clamped value
  if ((max !== undefined && snapped > max) || (min !== undefined && snapped < min)) return result
  return snapped
}

/** Applies `constrainTagValue` to each element of a list (used for tags with several values per instant). */
export const constrainTagValues = (tag: ITag | undefined, values: number[]): number[] =>
  values.map((v) => constrainTagValue(tag, v))

/** Number of finite values that `constrainTagValue` would change (out of range, off step or not a binary value). */
export const findConstraintViolations = (tag: ITag | undefined, values: Array<number | null | undefined>): number =>
  values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && constrainTagValue(tag, v) !== v).length

/**
 * Returns a copy of the tag without invalid constraint fields (public config that may come from a hand edited
 * dashboard or JSON import) and without the fields of the other value type. Never throws.
 */
export const sanitizeTagConstraints = (tag: ITag): ITag => {
  const { valueType, min, max, valueStep, binaryOptions, ...rest } = tag
  const dropped: string[] = []
  const result: ITag = { ...rest }
  if (valueType !== undefined) result.valueType = valueType

  if (valueType === TagValueType.Binary) {
    if (isValidBinaryOptions(binaryOptions)) {
      result.binaryOptions = binaryOptions.map((o) => {
        const option: IBinaryOption = { value: o.value }
        if (typeof o.label === 'string') option.label = o.label
        else if (o.label !== undefined) dropped.push('binaryOptions.label')
        return option
      }) as [IBinaryOption, IBinaryOption]
    } else if (binaryOptions !== undefined) {
      dropped.push('binaryOptions')
    }
    ;(['min', 'max', 'valueStep'] as const).forEach((key) => { if (tag[key] !== undefined) dropped.push(key) })
  } else {
    const validMin = min !== undefined && Number.isFinite(min)
    const validMax = max !== undefined && Number.isFinite(max)
    if (min !== undefined && !validMin) dropped.push('min')
    if (max !== undefined && !validMax) dropped.push('max')
    if (validMin && validMax && (min as number) >= (max as number)) {
      dropped.push('min', 'max')
    } else {
      if (validMin) result.min = min
      if (validMax) result.max = max
    }
    if (valueStep !== undefined) {
      // The increment is only meaningful over a bounded range, so it needs both effective limits
      const hasRange = result.min !== undefined && result.max !== undefined
      if (Number.isFinite(valueStep) && valueStep > 0 && hasRange) result.valueStep = valueStep
      else dropped.push('valueStep')
    }
    if (binaryOptions !== undefined) dropped.push('binaryOptions')
  }

  if (dropped.length > 0) {
    log.warn(`[sanitizeTagConstraints] Invalid constraints dropped from tag '${tag.id}':`, dropped)
  }
  return result
}

/**
 * Migrates a list of tags. Tolerates `undefined` and leaves non-object entries of malformed imports
 * untouched so the caller (not this helper) decides how to report them.
 */
export const migrateTags = (tags: ITag[] | undefined): ITag[] => {
  if (!Array.isArray(tags)) {
    return []
  }
  return tags.map((tag) => (typeof tag === 'object' && tag !== null) ? migrateTag(tag) : tag)
}

/** Hover text of a tag: its description, or '' when it has none (in legacy tags `description` is the name). */
export const getTagDescription = (tag: ITag): string => migrateTag(tag).description?.trim() ?? ''

/** Visible label of a tag: its name (legacy tags included), or the id when it has no name. */
export const getTagLabel = (tag: ITag): string => migrateTag(tag).name?.trim() || tag.id

export const modelsToSelect = (models: IModel[]): ISelect[] => {
  return models.filter((m) => m.active || m.active === undefined).map((model: IModel) => {
    return {
      label: model.name ? model.name : model.id,
      value: model,
      description: model.description
    }
  })
}

export const collectionsToSelect = (collections: IDataCollection[]): ISelect[] => {
  return collections.map((col: IDataCollection, idx: number) => {
    return {
      label: col.name,
      description: col.id,
      value: idx
    }
  })
}

export const enumToSelect = (e: any) => {
  return Object.entries(e).map(([key, value]) => ({ label: value as string, value: value }))
}

export const tagsToString = (tags: ITag[], format: FormatTags) => {
  const onlyIds: string[] = tags.map((item: ITag) => item.id)
  switch (format) {
    case FormatTags.dq:
      return '"' + onlyIds.join('", "') + '"'
    case FormatTags.sq:
      return "'" + onlyIds.join("', '") + "'"
    default:
      return onlyIds.join(', ')
  }
}

export const defaultIfUndefined = (obj: any, def: any) => {
  return (obj === undefined) ? def : obj
}

export const disabledByJS = (disabled: boolean, id: string, document: any) => {
  const div = document.getElementById(id)
  if (div) {
    const children: HTMLCollectionOf<Element> = div.getElementsByTagName("*")
    if (children) {
      for (let i = 0; i < children.length; i++) {
        const child = children.item(i) as any
        if (child && (child.tagName.toLowerCase() === "input" || child.tagName.toLowerCase() === "button" || child.tagName.toLowerCase() === "textarea")) {
          child.disabled = disabled
        }
      }
    }
  }
}

export const dateTimeToString = (dt: DateTime): string => {
  return dt.toISOString()
}

export const dateTimeToTimestamp = (dt: DateTime): number => {
  return Math.floor(dt.toDate().getTime() / 1000)
}

export const dateTimeLocalToString = (dt?: DateTime): string => {
  return (dt) ? dt.local().format('YYYY-MM-DD HH:mm') : ""
}

export const dataFrameToOptions = (dataFrame: DataFrame[]): ISelect[] => {
  return dataFrame.map((f: DataFrame) => {
    const id = (f.refId) ? f.refId : ""
    return {
      value: id,
      label: id
    }
  })
}

export const extraCalcToOptions = (extraCalcs: IExtraCalc[]): ISelect[] => {
  return extraCalcs.map((f: IExtraCalc) => {
    return {
      value: f,
      label: f.id
    }
  })
}

export const formatsToOptions = (formats: IFormat[]): ISelect[] => {
  return formats.map((f: IFormat) => {
    return {
      value: f,
      label: f.id
    }
  })
}

export const groupBy = (input: any[], key: string) => {
  return input.reduce((acc, currentValue) => {
    let groupKey = getValueByKeyAnyDepth(currentValue, key) //currentValue[key];
    if (!acc[groupKey]) {
      acc[groupKey] = []
    }
    acc[groupKey].push(currentValue)
    return acc
  }, {});
}

export const deepCopy = (obj: any) => {
  return JSON.parse(JSON.stringify(obj))
}

export const decimalCount = (num: number) => {
  const c = num.toString().split('.')
  return (c.length > 1) ? c[1].length : 0
}

export const round = (num: number, numDec: number) => {
  const dec = Math.pow(10, numDec)
  return Math.round(num * dec) / dec
}

export const getMessagesByLanguage = (l: Language): ILocalization => {
  switch (l) {
    case Language.Spanish:
      return messages_es
    default:
      return messages_en
  }
}

export const getValueByKeyAnyDepth = (obj: any, search: string) => {
  let res: any = undefined
  if (obj !== undefined && obj != null) {
    const keys = Object.keys(obj)
    for (let i = 0; i < keys.length && res === undefined; i++) {
      const key = Object.keys(obj)[i]
      if (key === search) {
        res = obj[key]
      } else if (typeof obj[key] === "object") {
        res = getValueByKeyAnyDepth(obj[key], search)
      }
    }
  }
  return res
}

export const isEmpty = (obj: any) => {
  return Object.keys(obj).length === 0;
}

/** Whether the model expects a time series as input. A missing `modelType` means single instant. */
export const isTimeSeriesModel = (model?: IModel): boolean => {
  return model?.modelType === ModelType.TimeSeries
}

/**
 * Parses a Grafana duration string (e.g. "17d", "12h", "2w") into milliseconds.
 * Returns `undefined` when the value is empty or not a valid positive duration, so callers
 * can treat both cases as "no limit" (the editor reports invalid values to the user).
 */
export const parseDurationToMs = (duration?: string): number | undefined => {
  if (duration === undefined || duration.trim() === '') return undefined
  try {
    const ms = rangeUtil.intervalToMs(duration.trim())
    return (Number.isFinite(ms) && ms > 0) ? ms : undefined
  } catch (error) {
    log.warn(`[parseDurationToMs] Invalid duration "${duration}", it will be ignored.`, error)
    return undefined
  }
}

/**
 * Last day (end of day) the import calendars of step 2 let the user pick for a model.
 * - Future dates not allowed: end of today.
 * - Allowed without a valid `maxFutureTime`: `undefined` (no limit).
 * - Allowed with `maxFutureTime`: today plus that time, using calendar months/years, until the end of that day.
 * The calendars work with whole days, so the limit is rounded up to the end of the day.
 */
export const getLastImportableDate = (model?: IModel, now: DateTime = dateTime()): DateTime | undefined => {
  if (model?.allowFutureDates !== true) {
    return dateTime(now).endOf('day')
  }
  if (parseDurationToMs(model.maxFutureTime) === undefined) {
    return undefined
  }
  try {
    // describeInterval gives the number and unit apart, so "11M" can be added as calendar months
    // (parseDurationToMs only gives 30-day months). DateTime is mutable, hence the copy of `now`.
    const { count, type } = rangeUtil.describeInterval(model.maxFutureTime!.trim())
    return dateTime(now).add(count, type as DurationUnit).endOf('day')
  } catch (error) {
    log.warn(`[getLastImportableDate] Invalid maxFutureTime "${model.maxFutureTime}", no limit applied.`, error)
    return undefined
  }
}

/** Human readable duration (e.g. 90000 ms -> "1d 1h"), used in range validation messages. */
export const formatDurationMs = (ms: number): string => {
  return rangeUtil.secondsToHms(Math.floor(ms / 1000))
}

export const getMean =(list: number[]): number => {
  let newlist = list.filter((e) => e != null)
  return (newlist.length > 0) ? newlist.reduce((previous, current) => current += previous) / newlist.length : -1 //Throw error
}

export const transposeMatrix = (matrix: number[][]): number[][] => {
  return matrix[0].map((_, colIndex) => matrix.map(row => row[colIndex]));
}

export const dateToString = (date: Date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0'); // Meses empiezan desde 0
  const day = String(date.getDate()).padStart(2, '0');

  return `${year}-${month}-${day}`;
}

export const futureDate = () => {
  const dt = new Date(); // fecha actual
  dt.setFullYear(dt.getFullYear() + 100);
  return dateToString(dt)
}

export const stringToDate = (str: string) => {
  const [year, month, day] = str.split("-").map(Number); // Descomponemos y convertimos a números
  return new Date(year, month - 1, day); // Mes en JavaScript empieza en 0
}

export const checkAbort = (signal?: AbortSignal) => {
  if (signal?.aborted) {
    throw new DOMException("Calculation aborted by the user", "AbortError");
  }
};

export const getConnections = (model: IModel): IModel => {
  if (model.connections && model.connections.length > 0) {
    return model;
  }
  const normalizedModel = { ...model };
  
  if (normalizedModel.url && normalizedModel.method) {
    normalizedModel.connections = [
      {
        uid: crypto.randomUUID(),
        url: normalizedModel.url,
        method: normalizedModel.method,
        credentials: normalizedModel.credentials,
      }
    ];
  } else {
    normalizedModel.connections = [];
  }

  return normalizedModel;
};
