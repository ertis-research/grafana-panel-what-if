import { PreprocessCodeDefault } from "../default";
import { ConnectionType, ITag, IData, IDataCollection, IDataPred, IFormat, IInterval, IModel, IModelConnection, IResult, IResultByConnection, IScaler, IntervalTypeEnum } from "../types"
//import * as dfd from "danfojs"
import { idDefault, idNew, varEachInput, varEachInputEnd, varEachTag, varEachTagEnd, varInput, varTag, variableOutput } from "../constants"
import vm from 'vm'
import { checkAbort, constrainTagValue, constrainTagValues, decimalCount, deepCopy, getMean, hasNumericConstraints, isBinaryTag, isTimeSeriesModel, migrateTags, round, transposeMatrix } from "../utils"
import { Buffer } from 'buffer'
import log from "utils/logger";
import { predictTimeSeriesCollection } from "./timeSeries";

const pulse = () => new Promise(resolve => setTimeout(resolve, 0));

/* -------------------------------------------------- */
/* PREDICTION WORKFLOW FUNCTIONS */
/* -------------------------------------------------- */

export const predictCollection = async (model: IModel, col: IDataCollection, signal?: AbortSignal) => {
    log.info("[predictCollection] Starting prediction for collections " + col.name);
    // Time series models use their own isolated pipeline; single instant flow below is untouched
    if (isTimeSeriesModel(model)) return predictTimeSeriesCollection(model, col, signal)
    return { ...col, results: await predictData(model, col, signal) }
}

export const predictAllCollections = async (model: IModel, allData: IDataCollection[], signal?: AbortSignal) => {
    log.info("[predictAllCollections] Starting prediction for all collections");
    for (const [i, d] of allData.entries()) {
        log.debug(`[predictAllCollections] Predicting collection index ${i}`);
        allData[i] = { ...d, results: await predictData(model, d, signal) }
    }
    log.info("[predictAllCollections] All collections predicted successfully");
    log.debug("[predictAllCollections] Final results:", allData);
    return allData
}

const predictData = async (model: IModel, dataCollection: IDataCollection, signal?: AbortSignal) => {
    log.info("[predictData] Starting data prediction for collection:", dataCollection.id);
    let results: IResult[] = prepareData(dataCollection, model.numberOfValues, migrateTags(model.tags))
    return await prepareAndPredictResults(model, results, signal)
}

export const prepareAndPredictResults = async (model: IModel, results: IResult[], signal?: AbortSignal) => {
    log.info("[prepareAndPredictResults] Starting full prepare + predict pipeline");
    const res = await prepareToPredict(model, results, signal)
    log.debug("[prepareAndPredictResults] Prepared data:", res);
    const finalResults = await predictResults(model, res, signal)
    log.info("[prepareAndPredictResults] Pipeline completed successfully");
    return finalResults
}

export const predictResults = async (model: IModel, results: IResult[], signal?: AbortSignal) => {
    log.info("[predictResults] Sending prediction request to model endpoint");
    checkAbort(signal)
    
    const predictions: Record<string, number[]> = await sendRequest(model, results, signal);
    console.log("predictions:", predictions);
    checkAbort(signal)
    log.info("[predictResults] Predictions received successfully");

    let res: IResult[] = []
    for (let idx = 0; idx < results.length; idx++) {
        const currentResult = results[idx];
        
        // Mapeamos sobre el array 'result' que ya construimos en el prepare
        // para inyectarle el valor de la predicción sin destruir processedData.
        const updatedConnections = currentResult.result.map((connResult) => {
            return {
                ...connResult, 
                // Buscamos el array de esta conexión y sacamos el valor correspondiente a esta fila (idx)
                result: predictions[connResult.connectionId]?.[idx] 
            };
        });

        res.push({ 
            ...currentResult, 
            result: updatedConnections 
        });
    }

    console.log("final results:", res);
    return res
}



export const prepareToPredict = async (model: IModel, results: IResult[], signal?: AbortSignal): Promise<IResult[]> => {
    log.info("[prepareToPredict] Preparing data for prediction");

    if (!model.connections || model.connections.length === 0) {
        // Si no hay 'connections', comprobamos si tiene los datos deprecados
        if (model.url && model.method) {
            // Transformamos los datos antiguos en la primera conexión del array
            model.connections = [{
                uid: crypto.randomUUID(),
                url: model.url,
                method: model.method,
                credentials: model.credentials // Si no tiene, será undefined, lo cual es correcto
            }];
            
            // Opcional: Un log para avisar de que este modelo necesita ser migrado en la base de datos
            log.warn(`[prepareToPredict] Model ${model.id} is using deprecated connection properties. Mapped to 'connections' array.`);
        } else {
            // Si no tiene ni 'connections' ni datos antiguos, lanzamos el error
            const errorMsg = `[prepareToPredict] Model ${model.id} is missing connections. At least one connection is required.`;
            log.error(errorMsg);
            throw new Error("At least one connection is required");
        }
    }

    for (const [i, r] of results.entries()) {
        log.debug(`[prepareToPredict] Processing result index ${i}`);
        //log.debug(`[prepareToPredict] Original data snapshot:`, deepCopy(r.data));
        await pulse();
        checkAbort(signal)

        const baseData: IDataPred = r.data;
        let newResultByConnection: IResultByConnection[] = [];

        const needsGlobalPreprocess = model.connections.some(c => !c.preprocess);
        let globalPreprocessedData: IDataPred | null = null;

        if (needsGlobalPreprocess && model.preprocess) {
            log.debug("[prepareToPredict] Calculating global preprocess");
            globalPreprocessedData = await applyPreprocess(model.preprocess, deepCopy(baseData));
        }

        for (const conn of model.connections) {
            let currentData: IDataPred;

            // --- FASE 1: PREPROCESS ---
            if (conn.preprocess) {
                log.debug(`[prepareToPredict] Applying specific preprocess for connection ${conn.uid}`);
                currentData = await applyPreprocess(conn.preprocess, deepCopy(baseData));
            } else {
                log.debug(`[prepareToPredict] Using global preprocess for connection ${conn.uid}`);
                currentData = globalPreprocessedData ? deepCopy(globalPreprocessedData) : deepCopy(baseData);
            }

            // --- FASE 2: SCALER ---
            if (conn.scaler) {
                log.debug(`[prepareToPredict] Applying specific scaler for connection ${conn.uid}`);
                currentData = await applyScaler(conn.scaler, currentData);
            } else if (model.scaler) {
                log.debug(`[prepareToPredict] Applying global scaler for connection ${conn.uid}`);
                currentData = await applyScaler(model.scaler, currentData);
            }

            // Inicializamos el objeto para esta conexión. El campo 'result' se llenará en la fase de predicción.
            newResultByConnection.push({
                connectionId: conn.uid,
                connectionName: conn.name,
                processedData: currentData
            });
        }

        results[i] = { ...r, result: newResultByConnection };
    }

    log.info("[prepareToPredict] Data preparation complete");
    return results;
}



/* -------------------------------------------------- */
/* DATA TRANSFORMATION HELPERS */
/* -------------------------------------------------- */

export const getValuesFromInterval = (interval: IInterval): number[] => {
    log.debug("[getValuesFromInterval] Calculating values from interval:", interval);
    if (interval.max === undefined || interval.min === undefined || interval.steps === undefined) {
        log.warn("[getValuesFromInterval] Incomplete interval definition, returning empty array")
        return []
    }

    const min_interval = Number(interval.min), max_interval = Number(interval.max), step_interval = Number(interval.steps)
    const dec = decimalCount(step_interval)

    const values = Array.from({ length: Math.ceil((max_interval - min_interval) / step_interval) + 1 }, (_, i: number) => { let num = round((i * step_interval) + min_interval, dec); return (num > max_interval) ? max_interval : num })
    log.debug("[getValuesFromInterval] Generated interval values:", values);
    return values;
}

const calculatePercentage = (percent: number, total: number) => {
    return (percent / 100) * total
}

export const getListValuesFromNew = (newValue: number, mean: number, rawValues: number[]): number[] => {
    if (rawValues.length === 0) return [];

    if (mean === 0) {
        // Opción A: Repartir el nuevo valor equitativamente entre todos los elementos
        const equalWeightValue = newValue / rawValues.length;
        return rawValues.map(() => equalWeightValue);
    }

    const result: number[] = [];
    for (let i = 0; i < rawValues.length; i++) {
        const weight = Math.abs(rawValues[i]) / Math.abs(mean);  // Obtener PESO
        result.push(weight * newValue);                           // Obtener nuevo valor a partir del nuevo y el peso
    }
    return result;
}

/** One point of an interval for a tag: the interval offset (percentage or units) and the tag values it produces. */
export interface IIntervalVariation {
    variation: number
    values: number[]
}

/**
 * Builds the values a tag takes at each point of an interval, from the values of the base scenario.
 * Numeric limits of the tag (min, max, step) are applied to EACH element; points that end up with the same values
 * are merged (only the first one is kept). Tags without limits are returned exactly as generated.
 * `adjustedCount` is the number of points that were clamped/snapped or merged, so the UI can warn about it.
 * Binary tags have no interval: an empty list is returned.
 */
export const getIntervalVariations = (tag: ITag | undefined, baseValues: number[], intervalValues: number[], intervalType: IntervalTypeEnum): { variations: IIntervalVariation[], adjustedCount: number } => {
    if (isBinaryTag(tag)) return { variations: [], adjustedCount: 0 }

    const mean: number = getMean(baseValues)   // Intervals are relative to the mean of the tag values
    const constrained = hasNumericConstraints(tag)
    const variations: IIntervalVariation[] = []
    const seen = new Set<string>()
    let adjustedCount = 0

    for (const p of intervalValues) {
        let newValue = -1
        if (intervalType === IntervalTypeEnum.percentage) {
            const v = calculatePercentage(Math.abs(p), Math.abs(mean))
            newValue = (p < 0) ? mean - v : mean + v
        } else {
            newValue = mean + p
        }

        const rawValues = getListValuesFromNew(newValue, mean, baseValues)
        if (!constrained) {
            variations.push({ variation: p, values: rawValues })
            continue
        }

        const values = constrainTagValues(tag, rawValues)
        const changed = values.some((v, i) => v !== rawValues[i])
        // Empty lists are not comparable (nothing to predict), so they are never merged
        const key = JSON.stringify(values)
        const duplicated = values.length > 0 && seen.has(key)
        if (changed || duplicated) adjustedCount++
        if (duplicated) continue
        seen.add(key)
        variations.push({ variation: p, values })
    }

    return { variations, adjustedCount }
}

const addResultsFromValues = (res: IResult[], rawData: IDataPred, values: number[], id: string, intervalType: IntervalTypeEnum, tag?: ITag) => {
    log.debug("[addResultsFromValues] Adding results for variable:", id);
    const { variations, adjustedCount } = getIntervalVariations(tag, rawData[id], values, intervalType)
    if (adjustedCount > 0) log.debug(`[addResultsFromValues] ${adjustedCount} interval points of '${id}' were adjusted to its limits or merged`)

    for (const { variation: p, values: newValues } of variations) {
        const newData: IDataPred = {
            ...rawData,
            [id]: newValues
        };

        res.push({
            id: id + "_" + ((p < 0) ? 'l' : 'p') + Math.abs(p),
            data: newData,
            result: [],
            correspondsWith: {
                [id]: p
            }
        })
    }
    log.debug("[addResultsFromValues] Generated", res.length, "results for variable:", id);
    return res
}

const defaultDataToObject = (data: IData[]): IDataPred => {
    log.debug("[defaultDataToObject] Converting default IData array to object");
    let res: IDataPred = {}
    for (let i = 0; i < data.length; i++) {
        const d = data[i]
        res[d.id] = (d.raw_values) ? d.raw_values : []
    }
    return res
}


/**
 * Converts the collection data into the values to predict, applying the user's new values.
 * @param tags Tag configuration of the model. When given, the value limits / binary options of each tag are applied
 * to the new value; in list tags (several raw values) the limits are applied to EACH element after the proportional
 * scaling, and a binary tag sets every element to the chosen value.
 */
export const newDataToObject = (data: IData[], hasInterval: boolean, numberOfElements = 1, tags?: ITag[]): IDataPred => {
    log.debug("[newDataToObject] Converting new IData array to object");
    let res: IDataPred = {}
    for (let i = 0; i < data.length; i++) {
        const d: IData = data[i]
        const tag = tags?.find((t) => t.id === d.id)
        const binary = isBinaryTag(tag)
        let vals = (d.raw_values) ? d.raw_values : []
        // Binary tags cannot be varied in an interval, so their typed value always applies
        if (d.new_value !== undefined && !(hasInterval && d.set_percentage && !binary)) {
            const newValue = constrainTagValue(tag, Number(d.new_value))
            const length = (vals.length > 0) ? vals.length : ((numberOfElements !== undefined && numberOfElements > 0) ? numberOfElements : 1)
            if (binary || vals.length === 0) {
                vals = Array.from({ length }, () => newValue)
            } else {
                vals = constrainTagValues(tag, getListValuesFromNew(newValue, getMean(vals), vals))
            }
        }
        res[d.id] = vals
    }
    log.debug("[newDataToObject] Conversion completed:", res);
    return res
}

const prepareData = (dataCollection: IDataCollection, numberOfValues?: number, tags?: ITag[]): IResult[] => {
    log.info("[prepareData] Preparing base data from collection:", dataCollection.id);

    let res: IResult[] = []
    let baseData: IDataPred = {}
    const hasInterval = dataCollection.interval.max !== undefined && dataCollection.interval.min !== undefined && dataCollection.interval.steps !== undefined

    // Prediccion basica con los valores nuevos
    if (!(dataCollection.data.some((d: IData) => d.default_value === undefined))) {  // Solo se predice el default si estan todos los datos
        const defaultData: IDataPred = defaultDataToObject(dataCollection.data)
        res.push({
            id: idDefault, // ESTOY METIENDO LOS DATOS DEFAULT 
            data: defaultData,
            result: []
        })
        baseData = defaultData
    }

    if (dataCollection.data.some((d: IData) => d.new_value !== undefined && d.new_value.trim() !== '')) {
        //const onlyNewData:number[] = dataCollection.data.map((d:IData) => (d.set_percentage == true || d.new_value == undefined) ? ((d.default_value) ? d.default_value : 0) : Number(d.new_value))
        const onlyNewData: IDataPred = newDataToObject(dataCollection.data, hasInterval, numberOfValues, tags)
        res.push({
            id: idNew,
            data: onlyNewData,
            result: []
        })
        baseData = onlyNewData
    }

    // Predicciones cambiando el intervalo
    const interval: IInterval = dataCollection.interval
    if (interval.max !== undefined && interval.min !== undefined && interval.steps !== undefined) {
        const values: number[] = getValuesFromInterval(interval)
        const filterCol = dataCollection.data.filter((sData: IData) => sData.set_percentage)
        for (let i = 0; i < filterCol.length; i++) {
            res = addResultsFromValues(res, baseData, values, filterCol[i].id, interval.type, tags?.find((t) => t.id === filterCol[i].id))
        }
    }

    log.info("[prepareData] Prepared", res.length, "result sets");
    return res
}

const objectWithFirstElement = (list: number[][]): number[] => {
    const result: number[] = [];
    for (let i = 0; i < list.length; i++) {
        result.push(list[i][0]);
    }
    return result
}

const transformDataPred = (d: IDataPred, isListValues: boolean, isTransposeList: boolean): any => {
    let dataPred: any = Object.values(d);
    if (!isListValues) {
        log.debug("[transformDataPred] Applying objectWithFirstElement");
        return objectWithFirstElement(dataPred);
    }
    if (isTransposeList) {
        log.debug("[transformDataPred] Applying transposeMatrix");
        return transposeMatrix(dataPred);
    }
    return dataPred;
};

const buildAuxArrays = async (data: IDataPred[], isListValues: boolean, isTransposeList: boolean): Promise<{ aux: any[]; auxWithKeys: IDataPred[] }> => {
    const aux: any[] = [];
    const auxWithKeys: IDataPred[] = [];

    for (let i = 0; i < data.length; i++) {
        if (i % 50 === 0 && i > 0) await pulse();
        const d = data[i];
        const keys = Object.keys(d);
        const dataPred = transformDataPred(d, isListValues, isTransposeList);

        aux.push(dataPred);

        const withKeys: { [key: string]: any } = {};
        for (let j = 0; j < keys.length; j++) {
            withKeys[keys[j]] = dataPred[j];
        }
        auxWithKeys.push(withKeys);
    }

    return { aux, auxWithKeys };
};

const buildEachTagData = async (auxWithKeys: IDataPred[], eachTagFormat: string): Promise<string[]> => {
    const result: string[] = [];

    for (let i = 0; i < auxWithKeys.length; i++) {
        const v = auxWithKeys[i];
        const entries = Object.entries(v);
        const tagInputs: string[] = [];

        for (let j = 0; j < entries.length; j++) {
            if (i % 50 === 0 && i > 0) await pulse();
            const [key, values] = entries[j];
            let str = JSON.stringify(values);
            str = str.substring(1, str.length - 1);
            tagInputs.push(
                eachTagFormat.replace(varInput, str).replace(varTag, '"' + key + '"')
            );
        }

        result.push(tagInputs.join(","));
    }

    return result;
};

const buildPlainData = (auxWithKeys: IDataPred[]): string[] => {
    const result: string[] = [];

    for (let i = 0; i < auxWithKeys.length; i++) {
        const str = JSON.stringify(Object.values(auxWithKeys[i]));
        result.push(str.substring(1, str.length - 1));
    }

    return result;
};

const applyEachInputBlock = async (allFormat: string, auxWithKeys: IDataPred[]): Promise<{ body: string; allFormat: string }> => {
    const startIndex = allFormat.indexOf(varEachInput);
    const endIndex = allFormat.indexOf(varEachInputEnd);

    if (startIndex === -1 || endIndex === -1) {
        log.warn("[applyEachInputBlock] No 'each' block found; skipping");
        return { body: "", allFormat };
    }

    let eachFormat = allFormat.slice(startIndex + varEachInput.length, endIndex).trim();
    log.debug("[applyEachInputBlock] Extracted 'each' format template:", eachFormat);

    const startTagIndex = eachFormat.indexOf(varEachTag);
    const endTagIndex = eachFormat.indexOf(varEachTagEnd);

    let allData: string[];

    if (startTagIndex !== -1 && endTagIndex !== -1) {
        const eachTagFormat = eachFormat.slice(startTagIndex + varEachTag.length, endTagIndex).trim();
        log.debug("[applyEachInputBlock] Extracted 'each-tag' format template:", eachTagFormat);

        allData = await buildEachTagData(auxWithKeys, eachTagFormat);
        eachFormat =
            eachFormat.slice(0, startTagIndex) +
            " $input " +
            eachFormat.slice(endTagIndex + varEachTagEnd.length);
        log.trace("[applyEachInputBlock] Reconstructed each format template:", eachFormat);
    } else {
        allData = buildPlainData(auxWithKeys);
    }

    const allInputs: string[] = [];
    for (let i = 0; i < allData.length; i++) {
        allInputs.push(eachFormat.replace(varInput, allData[i]));
    }

    const body = allInputs.join(",");
    log.trace("[applyEachInputBlock] Generated formatted body:", body);

    const updatedFormat =
        allFormat.slice(0, startIndex) +
        " $input " +
        allFormat.slice(endIndex + varEachInputEnd.length);
    log.trace("[applyEachInputBlock] Reconstructed full format template:", updatedFormat);

    return { body, allFormat: updatedFormat };
};

// ─── Función principal ────────────────────────────────────────────────────────

export const addFormatInput = async (data: IDataPred[], isListValues: boolean, isTransposeList: boolean, format?: IFormat): Promise<string> => {
    log.debug("[addFormatInput] Starting execution");
    log.debug("[addFormatInput] data:", data);
    log.debug("[addFormatInput] flags -> isListValues:", isListValues, "isTransposeList:", isTransposeList);

    const { aux, auxWithKeys } = await buildAuxArrays(data, isListValues, isTransposeList);
    log.debug("[addFormatInput] aux:", aux);
    log.debug("[addFormatInput] auxWithKeys:", auxWithKeys);

    if (format === undefined) {
        log.warn("[addFormatInput] No format provided; returning raw JSON");
        return JSON.stringify(aux);
    }

    log.debug("[addFormatInput] Format detected:", format);
    let allFormat = format.input;

    const startIndex = allFormat.indexOf(varEachInput);
    const endIndex = allFormat.indexOf(varEachInputEnd);

    let body: string;

    if (startIndex !== -1 && endIndex !== -1) {
        const result = await applyEachInputBlock(allFormat, auxWithKeys);
        body = result.body;
        allFormat = result.allFormat;
    } else {
        log.warn("[addFormatInput] No 'each' block in format; using direct serialization");
        const raw = JSON.stringify(aux);
        body = raw.substring(1, raw.length - 1);
    }

    body = allFormat.replace(varInput, body);
    log.info("[addFormatInput] Successfully generated formatted input body");
    log.debug("[addFormatInput] Final body:", body);

    return body;
};

export const removeFormatOutput = (result: string, format?: IFormat): number[] => {
    if (format !== undefined) {
        const indx = format.output.indexOf(variableOutput)

        const res: string[] = result
            .replace(format.output.slice(0, indx), "")
            .replace(format.output.slice(indx + variableOutput.length + 1, format.output.length), "")
            .split(',')
        let resNum: number[] = [];
        for (let i = 0; i < res.length; i++) {
            resNum.push(Number(res[i].replace(/[^\d.-]/g, '')))
        }
        return resNum
    }
    return [Number(result)]
}

/* -------------------------------------------------- */
/* PREPROCESS / SCALER / REQUEST */
/* -------------------------------------------------- */

export const applyScaler = async (scaler: IScaler, data_dict: IDataPred): Promise<IDataPred> => {
    log.debug("[applyScaler] Scaling data using provided scaler parameters");
    let scaled_data_dict: IDataPred = {};
    const entries = Object.entries(data_dict);

    for (let idx = 0; idx < entries.length; idx++) {
        const [key, l] = entries[idx];

        // Pausamos brevemente entre cada "tag" o columna de datos
        await pulse();

        if (l !== undefined && l != null && l.length > 0) {
            const scaled_list: number[] = [];
            const mean = scaler.mean[idx];
            const scale = scaler.scale[idx];

            for (let i = 0; i < l.length; i++) {
                // Si la lista es masiva (ej. > 5000 elementos), pausamos cada 1000 para no congelar el UI
                if (i % 100 === 0 && i > 0) {
                    await pulse();
                }
                scaled_list.push((l[i] - mean) / scale);
            }
            scaled_data_dict[key] = scaled_list;
        } else {
            scaled_data_dict[key] = l;
        }
    }

    return scaled_data_dict;
}

/**
 * Runs the user-supplied preprocess code in a sandbox exposing `data`.
 * @param extraContext Additional read-only variables exposed to the code (e.g. `timestamps` for time series models).
 */
export const applyPreprocess = async (code: string, data: IDataPred, signal?: AbortSignal, extraContext?: Record<string, unknown>) => {
    log.debug("[applyPreprocess] Applying preprocess code");
    if (code !== PreprocessCodeDefault) {
        await pulse()
        checkAbort(signal)
        try {
            const sandbox = { ...extraContext, data: data }
            let context = vm.createContext(sandbox) // https://stackoverflow.com/a/55056012/16131308 <--- te quiero
            data = vm.runInContext(code, context)
            log.info("[applyPreprocess] Preprocess executed successfully");
        } catch (error) {
            log.error("[applyPreprocess] Preprocess failed:", error);
        }
    }
    return data
}


/* -------------------------------------------------- */
/* NETWORK REQUEST */
/* -------------------------------------------------- */

/**
 * Builds the target URL (direct or through the Infinity datasource proxy), headers and fetch options
 * of a connection. Shared by the single instant and time series pipelines.
 */
export const buildConnectionRequest = (conn: IModelConnection, body: string, signal?: AbortSignal): { targetUrl: string, requestOptions: RequestInit } => {
    let myHeaders = new Headers();
    myHeaders.append("Content-Type", "application/json");

    let targetUrl = conn.url;

    if (conn.type === ConnectionType.Infinity && conn.datasourceUid) {
        const path = conn.url.startsWith('/') ? conn.url : `/${conn.url}`;
        targetUrl = `/api/datasources/proxy/uid/${conn.datasourceUid}${path}`;
    } else {
        if (conn.credentials && conn.credentials.username && conn.credentials.password) {
            myHeaders.append(
                'Authorization',
                'Basic ' + Buffer.from(conn.credentials.username + ":" + conn.credentials.password).toString('base64')
            );
        }
    }

    const requestOptions: RequestInit = {
        method: conn.method,
        headers: myHeaders,
        body: body,
        signal: signal
    };

    return { targetUrl, requestOptions }
}

const executeConnectionRequest = async (
    conn: IModelConnection,
    body: string,
    format: IFormat | undefined,
    index: number,
    signal?: AbortSignal
) => {
    const { targetUrl, requestOptions } = buildConnectionRequest(conn, body, signal)

    log.info(`[sendRequest][Conn ${index}] Sending HTTP request to model:`, targetUrl);

    try {
        const response = await fetch(targetUrl, requestOptions);

        if (response.ok) {
            log.info(`[sendRequest][Conn ${index}] Response received successfully`);
            const text: string = await response.text();
            return removeFormatOutput(text, format);
        } else {
            const errorText = await response.text();
            log.error(`[sendRequest][Conn ${index}] Request failed with status:`, response.status, "->", errorText);
            throw new Error(`Request failed on connection ${index + 1} (${response.status})${(errorText) ? ": " + errorText : ''}`);
        }
    } catch (err) {
        if (err instanceof Error) {
            if (err.name === 'AbortError') {
                throw err;
            }
            log.error(`[sendRequest][Conn ${index}] Known error:`, err.message);
            throw err;
        }

        log.error(`[sendRequest][Conn ${index}] An unknown error occurred:`, err);
        throw new Error(String(err));
    }
}

export const sendRequest = async (model: IModel, results: IResult[], signal?: AbortSignal): Promise<Record<string, number[]>> => {
    
    // Si el modelo no tiene conexiones, las extraemos de la estructura del primer result
    const connections = model.connections && model.connections.length > 0
        ? model.connections
        : (results[0]?.result || []).map(r => ({
            uid: r.connectionId,
            url: model.url,
            method: model.method,
            credentials: model.credentials,
            type: ConnectionType.Insecure
        }));

    const predictionsByConnection: Record<string, number[]> = {};

    const requestPromises = connections.map(async (conn, index) => {
        
        const dataForConn: IDataPred[] = results.map(r => {
            const connRes = r.result.find(rc => rc.connectionId === conn.uid);
            return connRes?.processedData as IDataPred;
        });
        
        const body = await addFormatInput(dataForConn, model.isListValues, model.isTransposeList, model.format);
        predictionsByConnection[conn.uid] = await executeConnectionRequest(conn, body, model.format, index, signal) as number[];
    });

    await Promise.all(requestPromises);

    return predictionsByConnection;
}

/*
const sendRequest = async (model: IModel, data: IDataPred[], signal?: AbortSignal) => {
    let myHeaders = new Headers()
    myHeaders.append("Content-Type", "application/json")

    if (model.credentials) myHeaders.append('Authorization', 'Basic ' + Buffer.from(model.credentials.username + ":" + model.credentials.password).toString('base64'))

    let body = await addFormatInput(data, model.isListValues, model.isTransposeList, model.format)

    let requestOptions: RequestInit = {
        method: model.method,
        headers: myHeaders,
        body: body,
        signal: signal
    }
    console.log(body)

    log.info("[sendRequest] Sending HTTP request to model:", model.url);
    try {
        const response = await fetch(model.url, requestOptions);
        if (response.ok) {
            log.info("[sendRequest] Response received successfully");
            const text: string = await response.text();
            return removeFormatOutput(text, model.format);
        } else {
            const errorText = await response.text();
            log.error("[sendRequest] Request failed with status:", response.status, "->", errorText);
            throw new Error(`Request failed (${response.status})${(errorText) ? ": " + errorText : ''}`)
        }
    } catch (err) {
        if (err instanceof Error) {
            // Si es un AbortError, lo relanzamos para que el catch superior lo gestione
            if (err.name === 'AbortError') {
                throw err;
            }
            log.error("[sendRequest] Known error:", err.message);
            throw err;
        }

        // 2. Si err no es un objeto Error (poco probable en fetch, pero posible en JS)
        log.error("[sendRequest] An unknown error occurred:", err);
        throw new Error(String(err));
    }

}*/
