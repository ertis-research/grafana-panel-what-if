import { ExtraCalcDefault, ModelDefault } from 'utils/default';
import { buildModelExportFile, collectMissingLibraryEntries, ModelImportError, parseModelImportFile, prepareImportedModel } from 'utils/datasources/modelTransfer';
import { ConnectionType, IExtraCalc, IFormat, IModel, IModelImportEnvironment, Method, ModelImportErrorCode, ModelImportIssueType } from 'utils/types';

const format: IFormat = { id: 'fmt', input: '{"x": $input}', output: '$output' };
const extraCalc: IExtraCalc = { ...ExtraCalcDefault, id: 'calc' };

const buildModel = (overrides: Partial<IModel> = {}): IModel => ({
    ...ModelDefault,
    id: 'model_1',
    queryId: 'A',
    varTags: 'tags',
    varTime: 'time',
    tags: [{ id: 'T1', category: 'default', readOnly: false, visible: true }],
    format,
    preprocess: 'data.T1 = [1]',
    scaler: { mean: [1], scale: [2] },
    connections: [{
        uid: 'old-uid',
        type: ConnectionType.Infinity,
        datasourceUid: 'ds-1',
        url: '/predict',
        method: Method.POST,
        credentials: { username: 'user', password: 'secret' }
    }],
    ...overrides
});

const environment: IModelImportEnvironment = {
    queryIds: ['A'],
    infinityDatasourceUids: ['ds-1'],
    variables: ['tags', 'time'],
    formats: [],
    extraCalcs: [],
    existingModelIds: []
};

const issueTypes = (issues: Array<{ type: ModelImportIssueType }>) => issues.map((i) => i.type);

describe('buildModelExportFile', () => {
    it('removes credentials from every connection and the deprecated fields', () => {
        const file = buildModelExportFile(buildModel({ credentials: { username: 'a', password: 'b' } }));
        expect(file.kind).toBe('ertis-whatif-model');
        expect(file.version).toBe(1);
        expect(JSON.stringify(file)).not.toContain('secret');
        expect(file.model.connections[0]).not.toHaveProperty('credentials');
        expect(file.model).not.toHaveProperty('url');
        expect(file.model).not.toHaveProperty('method');
        expect(file.model).not.toHaveProperty('credentials');
    });

    it('migrates legacy url/method into a connection without credentials', () => {
        const legacy = buildModel({ connections: undefined, url: 'http://m', method: Method.GET, credentials: { username: 'u', password: 'p' } });
        const file = buildModelExportFile(legacy);
        expect(file.model.connections).toHaveLength(1);
        expect(file.model.connections[0]).toMatchObject({ url: 'http://m', method: Method.GET });
        expect(file.model.connections[0]).not.toHaveProperty('credentials');
    });
});

describe('parseModelImportFile', () => {
    it('rejects invalid JSON', () => {
        expect.assertions(2);
        try {
            parseModelImportFile('{not json');
        } catch (error) {
            expect(error).toBeInstanceOf(ModelImportError);
            expect((error as ModelImportError).code).toBe(ModelImportErrorCode.InvalidJson);
        }
    });

    it('rejects a wrong kind, an unsupported version and a model without tags', () => {
        const wrongKind = JSON.stringify({ kind: 'other', version: 1, model: {} });
        const wrongVersion = JSON.stringify({ kind: 'ertis-whatif-model', version: 2, model: {} });
        const noTags = JSON.stringify({ kind: 'ertis-whatif-model', version: 1, model: { id: 'x' } });
        expect(() => parseModelImportFile(wrongKind)).toThrow(ModelImportError);
        expect(() => parseModelImportFile(wrongVersion)).toThrow(/unsupportedVersion/);
        expect(() => parseModelImportFile(noTags)).toThrow(/invalidStructure/);
    });

    it('rejects a malformed scaler', () => {
        const text = JSON.stringify({ id: 'x', tags: [], scaler: { mean: ['a'], scale: [1] } });
        expect(() => parseModelImportFile(text)).toThrow(ModelImportError);
    });

    it('accepts a bare model object', () => {
        const model = parseModelImportFile(JSON.stringify({ id: 'x', tags: [] }));
        expect(model.id).toBe('x');
    });
});

describe('prepareImportedModel', () => {
    it('regenerates connection uids and never keeps credentials', () => {
        const { model, issues } = prepareImportedModel(buildModel(), environment);
        expect(model.connections?.[0].uid).not.toBe('old-uid');
        expect(model.connections?.[0]).not.toHaveProperty('credentials');
        expect(issueTypes(issues)).toContain(ModelImportIssueType.CredentialsRemoved);
    });

    it('clears references that do not exist in the target panel and reports them', () => {
        const { model, issues } = prepareImportedModel(
            buildModel({ queryRangeId: 'B', extraInfo: 'C', varTimeStart: 'start' }),
            { ...environment, infinityDatasourceUids: [], variables: ['tags'], queryIds: ['A'] }
        );
        expect(model.connections?.[0].datasourceUid).toBeUndefined();
        expect(model.queryRangeId).toBeUndefined();
        expect(model.extraInfo).toBeUndefined();
        expect(model.varTime).toBe('');
        expect(model.varTimeStart).toBeUndefined();
        expect(model.queryId).toBe('A');
        expect(issueTypes(issues)).toEqual(expect.arrayContaining([
            ModelImportIssueType.DatasourceNotFound,
            ModelImportIssueType.QueryRangeNotFound,
            ModelImportIssueType.ExtraInfoNotFound,
            ModelImportIssueType.VariableNotFound
        ]));
    });

    it('links format and extra calcs to the library by id and keeps unknown ones embedded', () => {
        const libraryFormat: IFormat = { ...format, output: 'library' };
        const libraryCalc: IExtraCalc = { ...extraCalc, name: 'library' };
        const unknownCalc: IExtraCalc = { ...extraCalc, id: 'unknown' };
        const { model, issues } = prepareImportedModel(
            buildModel({ extraCalc: [extraCalc, unknownCalc] }),
            { ...environment, formats: [libraryFormat], extraCalcs: [libraryCalc] }
        );
        expect(model.format).toBe(libraryFormat);
        expect(model.extraCalc).toEqual([libraryCalc, unknownCalc]);
        expect(issueTypes(issues)).toEqual([ModelImportIssueType.CredentialsRemoved, ModelImportIssueType.ExtraCalcEmbedded]);
    });

    it('reports when the model id already exists', () => {
        const { issues } = prepareImportedModel(buildModel(), { ...environment, existingModelIds: ['model_1'] });
        expect(issueTypes(issues)).toContain(ModelImportIssueType.IdAlreadyExists);
    });

    it('round trip keeps tags, preprocess, scaler and format template', () => {
        const original = buildModel();
        const text = JSON.stringify(buildModelExportFile(original));
        const { model, issues } = prepareImportedModel(parseModelImportFile(text), environment);
        expect(model.tags).toEqual([{ ...original.tags[0], name: "" }]);
        expect(model.preprocess).toBe(original.preprocess);
        expect(model.scaler).toEqual(original.scaler);
        expect(model.format).toEqual(format);
        expect(issueTypes(issues)).toEqual([ModelImportIssueType.FormatEmbedded]);
    });
});

describe('tag migration', () => {
    const legacyTags = [{ id: 'T1', description: 'Temperature' }];

    it('export converts legacy tags and keeps new ones', () => {
        const legacy = buildModelExportFile(buildModel({ tags: legacyTags }));
        expect(legacy.model.tags).toEqual([{ id: 'T1', name: 'Temperature' }]);
        const current = [{ id: 'T1', name: '', description: 'Hover' }];
        expect(buildModelExportFile(buildModel({ tags: current })).model.tags).toEqual(current);
    });

    it('import converts legacy tags and keeps new ones', () => {
        const { model } = prepareImportedModel(buildModel({ tags: legacyTags }), environment);
        expect(model.tags).toEqual([{ id: 'T1', name: 'Temperature' }]);
        const current = [{ id: 'T1', name: 'Temp', description: 'Hover' }];
        expect(prepareImportedModel(buildModel({ tags: current }), environment).model.tags).toEqual(current);
    });
});

describe('allowFutureDates', () => {
    it('survives export and import', () => {
        const text = JSON.stringify(buildModelExportFile(buildModel({ allowFutureDates: true })));
        const { model } = prepareImportedModel(parseModelImportFile(text), environment);
        expect(model.allowFutureDates).toBe(true);
    });

    it('defaults to false when the imported model does not define it', () => {
        const { allowFutureDates: _omitted, ...withoutOption } = buildModel();
        const { model } = prepareImportedModel(withoutOption as IModel, environment);
        expect(model.allowFutureDates).toBe(false);
    });
});

describe('maxFutureTime', () => {
    it('survives export and import', () => {
        const text = JSON.stringify(buildModelExportFile(buildModel({ allowFutureDates: true, maxFutureTime: '11M' })));
        const { model } = prepareImportedModel(parseModelImportFile(text), environment);
        expect(model.maxFutureTime).toBe('11M');
    });
});

describe('collectMissingLibraryEntries', () => {
    it('returns only unknown entries, deduplicated and ignoring empty ids', () => {
        const models = [
            buildModel({ format, extraCalc: [extraCalc, { ...extraCalc, id: '' }] }),
            buildModel({ id: 'model_2', format: { ...format, input: 'dup' }, extraCalc: extraCalc }),
            buildModel({ id: 'model_3', format: { ...format, id: 'known' }, extraCalc: [] })
        ];
        const missing = collectMissingLibraryEntries(models, [{ ...format, id: 'known' }], []);
        expect(missing.formats).toEqual([format]);
        expect(missing.extraCalcs).toEqual([extraCalc]);
    });
});
