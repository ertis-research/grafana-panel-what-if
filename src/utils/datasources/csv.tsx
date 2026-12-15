import Papa from "papaparse";
import { IData, IDataCollection, IInterval, IModel, IResult, ITag, IntervalTypeEnum } from "../types";
import { idDefault, idNew } from "../constants";
import { IntervalDefault } from "../default";
import { DateTime, dateTime } from "@grafana/data";
import { getMean } from "utils/utils";
import log from "utils/logger";
import { getEffectiveSeries, getPointStates } from "./timeSeries";

const compare = (a: IData, b: IData) => {
    if ((a.new_value !== undefined && b.new_value === undefined)
        || (a.set_percentage === true && b.set_percentage !== true && b.new_value === undefined && a.new_value === undefined)) {
        return -1
    } else if (a.set_percentage === b.set_percentage && (a.new_value === undefined) === (b.new_value === undefined)) {
        return 0
    } else {
        return 1
    }
}

export const dataToCSV = (collection: IDataCollection, isMultiModel: boolean) => {
    const has_interval = Boolean(collection.interval?.max && collection.interval?.min && collection.interval?.steps);
    
    // 1. Construcción eficiente de diccionarios (mutación directa = O(N))
    const _int: Record<string, string> = {};
    const _def: Record<string, any> = {};
    const _new: Record<string, any> = {};

    collection.data.sort(compare).forEach((d: IData) => {
        if (has_interval) _int[d.id] = d.set_percentage ? "YES" : "NO";
        _def[d.id] = d.raw_values;
        _new[d.id] = (has_interval && d.set_percentage) ? "" : d.new_value;
    });

    // 2. Helper para generar filas, manteniendo el orden estricto de columnas
    // La columna MODEL_ID se omite por completo si isMultiModel es false
    const createRow = (id: string, modelId: string, resultVal: any, dataRow: any) => ({
        ID: id,
        ...(isMultiModel ? { MODEL_ID: modelId } : {}),
        _RESULT: resultVal !== undefined ? resultVal : "",
        ...dataRow
    });

    let res: any[] = [];

    // Fila de intervalos (siempre la primera para definir cabeceras si existe)
    if (has_interval) {
        res.push(createRow("_INTERVAL", "", "", _int));
    }

    // 3. Procesar resultados
    if (collection.results !== undefined && collection.results.length > 0) {
        const def = collection.results.find((r: IResult) => r.id === idDefault);
        const ne = collection.results.find((r: IResult) => r.id === idNew);

        // Función auxiliar para procesar DEFAULT_VALUE y NEW_VALUE
        const processBaseResult = (resultObj: IResult | undefined, idLabel: string, baseData: any) => {
            if (resultObj?.result && resultObj.result.length > 0) {
                return resultObj.result.map(m => createRow(idLabel, m.connectionName || m.connectionId, m.result, baseData));
            }
            return [createRow(idLabel, "", "", baseData)]; // Fallback
        };

        // Añadir defaults y news al resultado global
        res = res.concat(
            processBaseResult(def, "DEFAULT_VALUE", _def),
            processBaseResult(ne, "NEW_VALUE", _new)
        );

        // Procesar las filas dinámicas generadas por los intervalos
        const others: any[] = [];
        const intervalTypeStr = collection.interval?.type === IntervalTypeEnum.percentage ? "%" : "";

        collection.results.forEach((r: IResult) => {
            if (!r.correspondsWith) return;

            Object.entries(r.correspondsWith).forEach(([tag, intervalValue]) => {
                if (intervalValue === 0) return;

                const id = `${tag} ${intervalValue < 0 ? "-" : "+"} ${Math.abs(intervalValue)}${intervalTypeStr}`;
                
                // OPTIMIZACIÓN: Pre-calcular rowData una sola vez por intervalo, no por modelo
                const rowData: any = {};
                Object.entries(r.data).forEach(([key, value]) => {
                    rowData[key] = (tag === key || value !== _def[key]) ? value : "";
                });

                if (r.result && r.result.length > 0) {
                    r.result.forEach(m => {
                        others.push(createRow(id, m.connectionName || m.connectionId, m.result, rowData));
                    });
                } else {
                    others.push(createRow(id, "", "", rowData));
                }
            });
        });

        res = res.concat(others);
    } else {
        // Fallback global por si collection.results está vacío
        res = res.concat([
            createRow("DEFAULT_VALUE", "", "", _def),
            createRow("NEW_VALUE", "", "", _new)
        ]);
    }

    // 4. Metadata y conversión final
    let meta = "";
    if (collection.dateTime) {
        meta += `# DateTime: ${collection.dateTime.toISOString()}\n`;
    }
    if (has_interval) {
        meta += `# Interval: ${collection.interval.min} ${collection.interval.max} ${collection.interval.steps} ${intervalModeToString(collection.interval.type)}\n`;
    }

    const blob = new Blob([meta + Papa.unparse(res)], { type: 'text/csv;charset=utf-8,' });
    return URL.createObjectURL(blob);
};

export const stringToIntervalMode = (str: string) => {
    return str.toLowerCase().trim() === "units" ? IntervalTypeEnum.units : IntervalTypeEnum.percentage
}

export const intervalModeToString = (intMode: IntervalTypeEnum) => {
    return intMode === IntervalTypeEnum.units ? "units" : "percentage"
}

export const getIntervalCSV = (csv: string[][]): IInterval => {
    const comment: string[] | undefined = csv.find((v: string[]) => v.length > 0 && v.join("").replace(/ /g, '').toUpperCase().startsWith('#INTERVAL:'))
    if (comment !== undefined && comment.length > 0) {
        const interval: string[] = comment.join("").toUpperCase().replace("#", "").replace("INTERVAL", "").replace(":", "").trim().split(" ")
        if (interval.length >= 3) {
            return {
                min: Number(interval[0]),
                max: Number(interval[1]),
                steps: Number(interval[2]),
                type: (interval.length >= 4) ? stringToIntervalMode(interval[3]) : IntervalTypeEnum.percentage
            }
        }
    }
    return IntervalDefault
}

export const getDateTimeCSV = (csv: string[][]): DateTime | undefined => {
    const comment: string[] | undefined = csv.find((v: string[]) => v.length > 0 && v.join("").replace(/ /g, '').toUpperCase().startsWith('#DATETIME:'))
    if (comment !== undefined && comment.length > 0) {
        const dt: string = comment.join("").toUpperCase().replace(/ /g, '').replace("#DATETIME:", "").trim()
        //console.log("getDateTime", dt)
        const timestamp = Date.parse(dt)
        if (!isNaN(timestamp)) return dateTime(timestamp)
    }
    return undefined
}

const fixEnd = (list: string[] | undefined) => {
    if (list && list.length > 0) {
        if (list[list.length - 1].endsWith("\n")) list[list.length - 1] = list[list.length - 1].slice(0, -1)
        if (list[list.length - 1].endsWith("\r")) list[list.length - 1] = list[list.length - 1].slice(0, -1)
    }
    return list
}

export const CSVtoData = (csv: string[][], model: IModel): IData[] => {
    const fileData: IData[] = []

    //const noComments:string[][] = csv.filter((v:string[]) => v.length > 0 && !v.join("").replace(/ /g,'').toUpperCase().startsWith('#'))
    const ids: string[] | undefined = fixEnd(csv.find((v: string[]) => v.length > 0 && v[0].toUpperCase().trim() === "ID"))
    const def: string[] | undefined = fixEnd(csv.find((v: string[]) => v.length > 0 && v[0].toUpperCase().trim() === "DEFAULT_VALUE"))
    let nw: string[] | undefined = fixEnd(csv.find((v: string[]) => v.length > 0 && v[0].toUpperCase().trim() === "NEW_VALUE"))
    let interval: string[] | undefined = fixEnd(csv.find((v: string[]) => v.length > 0 && v[0].toUpperCase().trim() === "_INTERVAL"))

    if (ids && def && ids.length === def.length) {
        if (nw && nw.length !== ids.length) nw = undefined
        if (interval && interval.length !== ids.length) interval = undefined

        ids.forEach((d: string, idx: number) => {
            if (model.tags.some((t: ITag) => t.id === d)) {
                let raw_values: number[] = []
                if (def[idx].trim() !== "") {
                    raw_values = def[idx].split(",").map((v: string) => Number(v))
                }
                fileData.push({
                    id: d,
                    default_value: getMean(raw_values),
                    raw_values: raw_values,
                    new_value: (nw && nw[idx].trim() !== "") ? nw[idx] : undefined,
                    set_percentage: (interval) ? interval[idx] === "YES" : undefined
                })
            }
        })
    }
    return fileData
}


// ---------------------------------------------------------------------------------------------------------------------
// Time series models
// ---------------------------------------------------------------------------------------------------------------------

const TIME_COLUMN = "TIME"
const NEW_SUFFIX = "_NEW"
const DEFAULT_SUFFIX = "_DEFAULT"

/**
 * Parses a CSV time cell: ISO text or an epoch number. Numbers below 1e11 are taken as seconds
 * (1e11 s is year 5138, while 1e11 ms is 1973), any bigger number as milliseconds.
 */
const parseCSVTime = (cell: string): number | undefined => {
    const text = cell.trim()
    if (text === "") return undefined
    if (!isNaN(Number(text))) {
        const num = Number(text)
        return Math.abs(num) < 1e11 ? num * 1000 : num
    }
    const parsed = dateTime(text)
    return parsed.isValid() ? parsed.valueOf() : undefined
}

/** Replaces missing points with the previous value and, for leading gaps, with the first known one. */
const fillMissingPoints = (values: Array<number | undefined>): number[] | undefined => {
    const firstKnown = values.find((v) => v !== undefined)
    if (firstKnown === undefined) return undefined
    let last = firstKnown
    return values.map((v) => {
        last = v ?? last
        return last
    })
}

/**
 * Converts a wide time series CSV (header `TIME,<tag1>,<tag2>,...`, optional `<tag>_NEW` columns)
 * into the shared timestamps and one IData per model tag found in the file.
 *
 * Only the first block of the file is read: the results block written by `timeSeriesDataToCSV`
 * starts with another `TIME` header and is ignored on import.
 */
export const csvTimeSeriesToData = (csv: string[][], model: IModel): { timestamps: number[]; data: IData[] } => {
    const headerIdx = csv.findIndex((row) => row.length > 0 && row[0].trim().toUpperCase() === TIME_COLUMN)
    if (headerIdx < 0) {
        log.warn("[csvTimeSeriesToData] No TIME header found");
        return { timestamps: [], data: [] }
    }
    const header = csv[headerIdx].map((h) => h.trim())

    type Row = { time: number; cells: string[] }
    const rows: Row[] = []
    for (let i = headerIdx + 1; i < csv.length; i++) {
        const row = csv[i]
        if (row.length === 0 || row[0].trim().startsWith("#")) continue
        if (row[0].trim().toUpperCase() === TIME_COLUMN) break // results block
        const time = parseCSVTime(row[0])
        if (time === undefined) {
            log.warn(`[csvTimeSeriesToData] Row ${i} skipped: unparseable time '${row[0]}'`);
            continue
        }
        rows.push({ time, cells: row })
    }
    rows.sort((a, b) => a.time - b.time)

    const data: IData[] = []
    model.tags.forEach((tag) => {
        const colIdx = header.indexOf(tag.id)
        if (colIdx < 0) return
        const raw = fillMissingPoints(rows.map((r) => toNumberOrUndefined(r.cells[colIdx])))
        if (raw === undefined) return

        const newIdx = header.indexOf(tag.id + NEW_SUFFIX)
        const newValues = newIdx >= 0 ? rows.map((r) => toNumberOrUndefined(r.cells[newIdx]) ?? null) : undefined
        data.push({
            id: tag.id,
            raw_values: raw,
            default_value: getMean(raw),
            ...(newValues && newValues.some((v) => v !== null) ? { new_values: newValues } : {})
        })
    })

    return { timestamps: rows.map((r) => r.time), data }
}

const toNumberOrUndefined = (cell: string | undefined): number | undefined => {
    if (cell === undefined || cell.trim() === "") return undefined
    const num = Number(cell)
    return Number.isFinite(num) ? num : undefined
}

/**
 * Exports a time series collection: first block with the input (`TIME`, original tags and, only when
 * some point was modified, `<tag>_NEW`), then a blank line and a results block
 * (`TIME,<connection>_DEFAULT,<connection>_NEW`). Model outputs carry their own timestamps, so the
 * results block uses the sorted union of the timestamps of all returned series.
 */
export const timeSeriesDataToCSV = (collection: IDataCollection, isMultiModel: boolean, tags: ITag[] = []) => {
    const timestamps = collection.timestamps ?? []
    const toIso = (ts: number) => dateTime(ts).toISOString()
    // Effective series (overrides + modifiers) and which points differ from the original; modifiers are exported through their result
    const effective = new Map(collection.data.map((d) => [d.id, { values: getEffectiveSeries(d, timestamps, undefined, tags.find((t) => t.id === d.id)), states: getPointStates(d, timestamps, undefined, tags.find((t) => t.id === d.id)) }]))
    const hasNewValues = collection.data.some((d) => effective.get(d.id)?.states.some((state) => state !== 'original'))

    const inputRows = timestamps.map((ts, idx) => {
        const row: Record<string, string | number> = { [TIME_COLUMN]: toIso(ts) }
        collection.data.forEach((d) => { row[d.id] = d.raw_values?.[idx] ?? "" })
        if (hasNewValues) {
            collection.data.forEach((d) => { const point = effective.get(d.id); row[d.id + NEW_SUFFIX] = point && point.states[idx] !== 'original' ? point.values[idx] : "" })
        }
        return row
    })
    const inputFields = [TIME_COLUMN, ...collection.data.map((d) => d.id), ...(hasNewValues ? collection.data.map((d) => d.id + NEW_SUFFIX) : [])]
    let content = Papa.unparse({ fields: inputFields, data: inputRows })

    const defaultResult = collection.results?.find((r: IResult) => r.id === idDefault)
    const newResult = collection.results?.find((r: IResult) => r.id === idNew)
    const connections = (defaultResult?.result ?? []).filter((c) => c.series !== undefined)

    if (connections.length > 0) {
        // series name -> (epoch ms -> value)
        const columns: Array<{ name: string, points: Map<number, number> }> = []
        const pointsOf = (res: IResult | undefined, connectionId: string) => {
            const series = res?.result.find((c) => c.connectionId === connectionId)?.series
            const points = new Map<number, number>()
            if (series && res) {
                // Without own timestamps the prediction is aligned with the last K input timestamps
                const ts = series.timestamps ?? (res.timestamps ?? []).slice(-series.values.length)
                series.values.forEach((v, idx) => { if (ts[idx] !== undefined) points.set(ts[idx], v) })
            }
            return points
        }
        connections.forEach((conn) => {
            const prefix = isMultiModel ? (conn.connectionName || conn.connectionId) + "_" : ""
            columns.push({ name: prefix + DEFAULT_SUFFIX.slice(1), points: pointsOf(defaultResult, conn.connectionId) })
            columns.push({ name: prefix + NEW_SUFFIX.slice(1), points: pointsOf(newResult, conn.connectionId) })
        })

        const allTimes = Array.from(new Set(columns.flatMap((c) => Array.from(c.points.keys())))).sort((a, b) => a - b)
        const resultRows = allTimes.map((ts) => {
            const row: Record<string, string | number> = { [TIME_COLUMN]: toIso(ts) }
            columns.forEach((c) => { row[c.name] = c.points.get(ts) ?? "" })
            return row
        })
        // Same newline Papa.unparse uses (\r\n): mixing newlines makes Papa.parse glue the blank line and the next header to the last row
        content += "\r\n\r\n" + Papa.unparse({ fields: [TIME_COLUMN, ...columns.map((c) => c.name)], data: resultRows })
    }

    const blob = new Blob([content], { type: 'text/csv;charset=utf-8,' })
    return URL.createObjectURL(blob)
}
