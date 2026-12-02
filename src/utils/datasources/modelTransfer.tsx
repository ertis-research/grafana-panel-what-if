import { saveAs } from 'file-saver'
import log from 'utils/logger'
import { migrateTags } from 'utils/utils'
import { ModelConnectionDefault, ModelDefault } from 'utils/default'
import {
    IExtraCalc,
    IFormat,
    IModel,
    IModelConnection,
    IModelExportFile,
    IModelImportEnvironment,
    IModelImportIssue,
    ModelImportErrorCode,
    ModelImportIssueType
} from 'utils/types'

const EXPORT_FILE_KIND = 'ertis-whatif-model'
const EXPORT_FILE_VERSION = 1

/** Error thrown when a file cannot be imported as a model. The UI maps `code` to a localized message. */
export class ModelImportError extends Error {
    code: ModelImportErrorCode
    /** Technical detail (e.g. the unsupported version number); empty when there is none. */
    detail: string

    constructor(code: ModelImportErrorCode, detail = '') {
        super(detail ? `${code}: ${detail}` : code)
        this.name = 'ModelImportError'
        this.code = code
        this.detail = detail
    }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value)

const toArray = <T,>(value: T | T[] | undefined): T[] => {
    if (value === undefined || value === null) {
        return []
    }
    return Array.isArray(value) ? value : [value]
}

/**
 * Returns the connections of a model. Models saved before connections existed only have the
 * deprecated `url/method/credentials`, which are migrated into a single connection (same rule
 * as the model form).
 */
const getModelConnections = (model: Partial<IModel>): IModelConnection[] => {
    if (model.connections !== undefined) {
        return model.connections
    }
    if (model.url && model.method) {
        return [{ uid: crypto.randomUUID(), url: model.url, method: model.method, credentials: model.credentials }]
    }
    return []
}

/**
 * Builds the file content for a model. Credentials are never exported so that secrets do not
 * travel inside files that may be shared; deprecated fields are migrated to `connections`.
 */
export const buildModelExportFile = (model: IModel): IModelExportFile => {
    const { url, method, credentials, connections, ...modelWithoutLegacy } = model
    const connectionsWithoutCredentials = getModelConnections(model).map((connection) => {
        const { credentials: connectionCredentials, ...rest } = connection
        return rest
    })
    return {
        kind: EXPORT_FILE_KIND,
        version: EXPORT_FILE_VERSION,
        exportedAt: new Date().toISOString(),
        model: { ...modelWithoutLegacy, tags: migrateTags(model.tags), connections: connectionsWithoutCredentials }
    }
}

/** Downloads a model as a JSON file named `<model id>.whatif-model.json`. */
export const downloadModelAsJson = (model: IModel): void => {
    log.info('[downloadModelAsJson] Exporting model', model.id)
    const fileContent = JSON.stringify(buildModelExportFile(model), null, 2)
    const fileName = `${model.id || 'model'}.whatif-model.json`.replace(/\s/g, '_')
    saveAs(new Blob([fileContent], { type: 'application/json' }), fileName)
}

const isNumberArray = (value: unknown): boolean =>
    Array.isArray(value) && value.every((item) => typeof item === 'number')

const isValidScaler = (value: unknown): boolean =>
    isRecord(value) && isNumberArray(value.mean) && isNumberArray(value.scale)

/** Minimal structural validation of an imported model: enough to avoid crashing the form, not a full schema. */
const assertValidModelStructure = (model: Record<string, unknown>): void => {
    if (typeof model.id !== 'string') {
        throw new ModelImportError(ModelImportErrorCode.InvalidStructure, 'id must be a string')
    }
    if (!Array.isArray(model.tags)) {
        throw new ModelImportError(ModelImportErrorCode.InvalidStructure, 'tags must be an array')
    }
    if (model.connections !== undefined) {
        if (!Array.isArray(model.connections) || !model.connections.every(isRecord)) {
            throw new ModelImportError(ModelImportErrorCode.InvalidStructure, 'connections must be an array of objects')
        }
        const invalidScaler = model.connections.some((connection) => connection.scaler !== undefined && !isValidScaler(connection.scaler))
        if (invalidScaler) {
            throw new ModelImportError(ModelImportErrorCode.InvalidStructure, 'connection scaler must have numeric mean and scale arrays')
        }
    }
    if (model.scaler !== undefined && !isValidScaler(model.scaler)) {
        throw new ModelImportError(ModelImportErrorCode.InvalidStructure, 'scaler must have numeric mean and scale arrays')
    }
}

/**
 * Parses the text of an imported file. Accepts the export envelope and, for convenience, a bare model object
 * (e.g. copied from the dashboard JSON).
 *
 * @throws ModelImportError when the text is not valid JSON or the model is malformed.
 */
export const parseModelImportFile = (text: string): IModel => {
    let parsed: unknown
    try {
        parsed = JSON.parse(text)
    } catch (error) {
        log.warn('[parseModelImportFile] Invalid JSON', error)
        throw new ModelImportError(ModelImportErrorCode.InvalidJson)
    }
    if (!isRecord(parsed)) {
        throw new ModelImportError(ModelImportErrorCode.InvalidStructure, 'the file does not contain an object')
    }

    let rawModel: unknown = parsed
    if (parsed.kind !== undefined) {
        if (parsed.kind !== EXPORT_FILE_KIND) {
            throw new ModelImportError(ModelImportErrorCode.InvalidStructure, `unexpected kind '${String(parsed.kind)}'`)
        }
        if (parsed.version !== EXPORT_FILE_VERSION) {
            throw new ModelImportError(ModelImportErrorCode.UnsupportedVersion, String(parsed.version))
        }
        rawModel = parsed.model
    }
    if (!isRecord(rawModel)) {
        throw new ModelImportError(ModelImportErrorCode.InvalidStructure, 'model is missing')
    }
    assertValidModelStructure(rawModel)
    return rawModel as unknown as IModel
}

/**
 * Adapts an imported model to the panel where it is being created. References that do not exist here
 * (queries, datasources, dashboard variables) are cleared so the user selects valid ones in the form,
 * and every problem is reported as an issue. Nothing is saved at this point.
 */
export const prepareImportedModel = (model: IModel, environment: IModelImportEnvironment): { model: IModel; issues: IModelImportIssue[] } => {
    const issues: IModelImportIssue[] = []
    const reportIssue = (type: ModelImportIssueType, field: string, value: string) => {
        log.info(`[prepareImportedModel] ${type} at ${field}: ${value}`)
        issues.push({ type, field, value })
    }

    // Defaults first so optional fields missing in older exports still get a sensible value (backward compatibility)
    const merged: IModel = { ...ModelDefault, ...model, tags: migrateTags(model.tags) }

    if (merged.id && environment.existingModelIds.includes(merged.id)) {
        reportIssue(ModelImportIssueType.IdAlreadyExists, 'id', merged.id)
    }

    // Fresh uids: the imported connections must not share identity with the ones of the source panel
    const connections: IModelConnection[] = getModelConnections(model).map((connection, idx) => {
        const { credentials, ...rest } = connection
        if (credentials !== undefined) {
            reportIssue(ModelImportIssueType.CredentialsRemoved, `connections[${idx}]`, connection.name ?? connection.url)
        }
        let datasourceUid = rest.datasourceUid
        if (datasourceUid && !environment.infinityDatasourceUids.includes(datasourceUid)) {
            reportIssue(ModelImportIssueType.DatasourceNotFound, `connections[${idx}].datasourceUid`, datasourceUid)
            datasourceUid = undefined
        }
        return { ...rest, uid: crypto.randomUUID(), datasourceUid }
    })

    const keepIfIn = (value: string | undefined, valid: string[], type: ModelImportIssueType, field: string): string | undefined => {
        if (!value) {
            return undefined
        }
        if (valid.includes(value)) {
            return value
        }
        reportIssue(type, field, value)
        return undefined
    }

    const queryId = keepIfIn(merged.queryId, environment.queryIds, ModelImportIssueType.QueryNotFound, 'queryId') ?? ''
    const queryRangeId = keepIfIn(merged.queryRangeId, environment.queryIds, ModelImportIssueType.QueryRangeNotFound, 'queryRangeId')
    const extraInfo = keepIfIn(merged.extraInfo, environment.queryIds, ModelImportIssueType.ExtraInfoNotFound, 'extraInfo')
    const varTags = keepIfIn(merged.varTags, environment.variables, ModelImportIssueType.VariableNotFound, 'varTags') ?? ''
    const varTime = keepIfIn(merged.varTime, environment.variables, ModelImportIssueType.VariableNotFound, 'varTime') ?? ''
    const varTimeStart = keepIfIn(merged.varTimeStart, environment.variables, ModelImportIssueType.VariableNotFound, 'varTimeStart')

    // Link to the library entry by id; otherwise keep the embedded copy, which is added to the library when the model is saved
    const importedFormat = merged.format
    let format = importedFormat
    if (importedFormat && importedFormat.id) {
        const libraryFormat = environment.formats.find((candidate) => candidate.id === importedFormat.id)
        if (libraryFormat) {
            format = libraryFormat
        } else {
            reportIssue(ModelImportIssueType.FormatEmbedded, 'format', importedFormat.id)
        }
    }

    const extraCalc = toArray(merged.extraCalc).map((calc) => {
        const libraryCalc = environment.extraCalcs.find((candidate) => candidate.id === calc.id)
        if (libraryCalc) {
            return libraryCalc
        }
        reportIssue(ModelImportIssueType.ExtraCalcEmbedded, 'extraCalc', calc.id)
        return calc
    })

    const prepared: IModel = {
        ...merged,
        connections: connections.length > 0 ? connections : [{ ...ModelConnectionDefault, uid: crypto.randomUUID() }],
        queryId,
        queryRangeId,
        extraInfo,
        varTags,
        varTime,
        varTimeStart,
        format,
        extraCalc,
        // Deprecated fields were already migrated into connections
        url: '',
        credentials: undefined
    }
    log.debug('[prepareImportedModel] Prepared model with', issues.length, 'issues')
    return { model: prepared, issues }
}

/**
 * Finds the formats and extra calculations that models embed but the panel library does not have yet.
 * Deduplicated by id; entries without id are ignored.
 */
export const collectMissingLibraryEntries = (
    models: IModel[],
    formats: IFormat[],
    extraCalcs: IExtraCalc[]
): { formats: IFormat[]; extraCalcs: IExtraCalc[] } => {
    const missingFormats = new Map<string, IFormat>()
    const missingExtraCalcs = new Map<string, IExtraCalc>()

    models.forEach((model) => {
        const format = model.format
        if (format && format.id && !formats.some((f) => f.id === format.id) && !missingFormats.has(format.id)) {
            missingFormats.set(format.id, format)
        }
        toArray(model.extraCalc).forEach((calc) => {
            if (calc && calc.id && !extraCalcs.some((c) => c.id === calc.id) && !missingExtraCalcs.has(calc.id)) {
                missingExtraCalcs.set(calc.id, calc)
            }
        })
    })

    return { formats: Array.from(missingFormats.values()), extraCalcs: Array.from(missingExtraCalcs.values()) }
}
