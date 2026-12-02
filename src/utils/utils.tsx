import { DataFrame, DateTime, dateTime, DurationUnit, rangeUtil } from '@grafana/data'
import log from 'utils/logger'
import { createContext } from 'react'
import { ContextDefault } from './default'
import { FormatTags, IContext, IDataCollection, IExtraCalc, IFormat, IModel, ISelect, ITag, Language, ModelType } from './types'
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
    return { ...tag }
  }
  const { description, ...rest } = tag
  return { ...rest, name: description ?? '' }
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
