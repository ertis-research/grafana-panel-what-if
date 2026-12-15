import { messages_en } from "./localization/en";
import { FormatTags, IContext, IDataCollection, IFormat, IModel, IInterval, ITag, Language, Method, IntervalTypeEnum, IExtraCalc, Calc, ExtraCalcFormat, WhenApplyEnum, IDynamicField, TypeDynamicField, LogLevelPanel, IECTagIter, ModelType, TagValueType } from "./types";

export const PreprocessCodeDefault = "console.log('Preprocess')"

export const FormatDefault: IFormat = {
    id: "",
    input: "",
    output: ""
    // timeFormat is optional: when undefined, time series models send ISO 8601 timestamps
}

export const DynamicFieldDefault: IDynamicField = {
    name: "",
    type: TypeDynamicField.num
}

export const ECTagIterDefault: IECTagIter = {
    tag: "",
    calc: Calc.sum,
    calcValue: "",
    showPlot: true
}

export const ExtraCalcDefault: IExtraCalc = {
    id: "",
    name: "",
    tagsIter: [ECTagIterDefault],
    resValue: "$res",
    maxIterations: 1000,
    resFormat: ExtraCalcFormat.raw,
    numRequests: 10,
    whenApply: WhenApplyEnum.afterPreprocess,
    resSubtitle: '',
    until: ""
}

export const ModelConnectionDefault = {
    uid: crypto.randomUUID(),
    url: "",
    method: Method.POST
}

export const ModelDefault: IModel = {
    id: "",
    url: "",
    active: true,
    description: "",
    queryId: "",
    onlyDate: false,
    connections: [ModelConnectionDefault],
    method: Method.POST,
    onlyDateRange: false,
    allowFutureDates: false,
    tags: [],
    format: FormatDefault,
    preprocess: PreprocessCodeDefault,
    extraCalc: [],
    varTags: '',
    varTime: '',
    formatTags: FormatTags.None,
    columnTag: "",
    columnValue: "",
    columnNameExtraInfo: "",
    columnValueExtraInfo: "",
    isListValues: false,
    isTransposeList: false,
    realValueIfOne: false,
    modelType: ModelType.SingleInstant
}

export const TagDefault: ITag = {
    id: "",
    name: "",
    category: "default",
    readOnly: false,
    visible: true,
    valueType: TagValueType.Numeric
}

export const ContextDefault: IContext = {
    height: 0,
    width: 0,
    replaceVariables: undefined,
    messages: messages_en,
    options: {
        language: Language.English,
        logLevel: LogLevelPanel.INFO,
        activeQuery: "",
        models: [],
        formats: [],
        extraCalcs: []
    }
}

export const IntervalDefault: IInterval = {
    min: undefined,
    max: undefined,
    steps: undefined,
    type: IntervalTypeEnum.percentage
}

export const CollectionDefault: IDataCollection = {
    id: "",
    name: "",
    data: [],
    interval: IntervalDefault
}
