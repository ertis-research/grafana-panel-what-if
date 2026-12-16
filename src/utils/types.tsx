import { DateTime } from "@grafana/data"
import { Steps } from "./constants"
import { ILocalization } from "./localization/scheme"

export enum Language {
  English = 'en',
  Spanish = 'es'
}

export enum LogLevelPanel {
  TRACE = "trace",
  DEBUG = "debug",
  INFO = "info",
  WARN = "warn",
  ERROR = "error",
  SILENT = "silent"
}

export enum Calc {
  sum = "+",
  sub = "-",
  mul = "*",
  div = "/"
}

/**
 * Operation a time series modifier applies to a range of points of a line: the four arithmetic
 * operations (`Calc`), a percentage change (`value` is the +/- percentage), setting a fixed value
 * (also used to "set to A/B" in binary tags) or `'invert'`.
 * `'invert'` ignores `value` and swaps the two values of a binary tag (only valid for binary tags).
 */
export type SeriesModifierOperation = Calc | 'percent' | 'set' | 'invert'

export enum ExtraCalcFormat {
  raw = "Raw",
  addDays = "Add as days to selected date"
}

export enum WhenApplyEnum {
  afterPreprocess = "After preprocessing",
  beforePreprocess = "Before preprocessing"
}

export enum FormatTags {
  None = 'None',
  dq = 'Double quotes',
  sq = 'Single quotes'
}

/**
 * Kind of input a model expects.
 * - `singleInstant`: one value (or list of values) per tag at a given instant (original behaviour).
 * - `timeSeries`: a multivariate time series (one line per tag over a shared time axis).
 */
export enum ModelType {
  SingleInstant = 'singleInstant',
  TimeSeries = 'timeSeries'
}

/** Special values of `IFormat.timeFormat`; any other value is interpreted as a moment pattern. */
export type TimeFormatPreset = 'iso' | 'epoch_s' | 'epoch_ms'

export enum Method {
  POST = "POST",
  GET = "GET",
  PUT = "PUT",
  PATCH = "PATCH"
}

export enum IntervalTypeEnum {
  percentage = 0,
  units = 1
}

export enum TypeDynamicField {
  num = "Number",
  str = "Text",
  date = "Date"
}

export interface IDataPred {
  [key: string]: number[]
}

export interface ISelect {
  label: string
  value: any
  description?: string
}

export interface IContext {
  actualStep?: Steps,
  setActualStep?: any,
  replaceVariables: any,
  height: number,
  width: number,
  messages: ILocalization,
  options: Options
}

/** Kind of values an input tag takes. */
export enum TagValueType {
  Numeric = 'numeric',
  Binary = 'binary'
}

/** One of the two values of a binary tag. */
export interface IBinaryOption {
  /** Numeric value sent to the model. */
  value: number
  /** Optional text shown to the user instead of the number (e.g. 'On'). */
  label?: string
}

/**
 * A model input tag.
 *
 * Backward compatibility: tags saved before `name` existed used `description` as the display name.
 * A tag WITHOUT `name` is therefore legacy and its `description` is read as the name (see `migrateTag`);
 * a tag WITH `name` (even `""`) is in the new format, where `description` is an optional hover text.
 * New tags always store `name`, even when empty.
 */
export interface ITag {
  id: string,
  /** Display name shown next to the id. Its absence marks a legacy tag. */
  name?: string,
  /** Optional longer text, only shown on hover. In legacy tags it holds the name instead. */
  description?: string,
  category?: string,
  priority?: string
  readOnly?: boolean
  visible?: boolean
  /**
   * Kind of values the tag takes. Absent = `Numeric` without limits (original behaviour).
   * Applies to every model type. In tags with several values per instant (list tags) it applies to each element.
   */
  valueType?: TagValueType
  /** Numeric only: minimum allowed value. Absent = no lower limit. In list tags it applies to each element. */
  min?: number
  /** Numeric only: maximum allowed value. Absent = no upper limit. In list tags it applies to each element. */
  max?: number
  /**
   * Numeric only: allowed increment. Requires both `min` and `max` (otherwise it is ignored and not saved).
   * Values are snapped to `min + k * valueStep`. Absent = any value. In list tags it applies to each element.
   */
  valueStep?: number
  /**
   * Binary only: the two (distinct) values the tag can take, e.g. `[{value: 0, label: 'Off'}, {value: 1, label: 'On'}]`.
   * In list tags every element takes the chosen value. Binary tags cannot be varied in an interval.
   */
  binaryOptions?: [IBinaryOption, IBinaryOption]
}

export interface IDataCollection {
  id: string,
  name: string,
  dateTime?: DateTime,
  dateTimeStart?: DateTime
  data: IData[],
  interval: IInterval,
  results?: IResult[]
  extraInfo?: { [key: string]: any },
  resultsExtraCalc?: IResult[],
  conclusionExtraCalc?: ConclusionRes
  /**
   * Time series models only: shared time axis (epoch ms, sorted ascending) of every
   * `IData.raw_values` / `IData.new_values` in this collection.
   */
  timestamps?: number[]
}

export interface IData {
  id: string,
  default_value?: number,
  raw_values?: number[],
  new_value?: string,
  set_percentage?: boolean
  /**
   * Time series models only: modified value per point (same length as `raw_values`).
   * `null` means the point is not modified. `raw_values` always keeps the original series.
   */
  new_values?: Array<number | null>
  /**
   * Time series models only: ordered operations applied over ranges of the original series (`raw_values`).
   * The effective series of a line is, per point, the `new_values` override when present, otherwise the
   * original value with every modifier whose range contains the point applied in order.
   */
  modifiers?: ISeriesModifier[]
}

/**
 * Operation applied by the user over a time range of one line of a time series collection.
 * It is runtime state of the collection (not saved in the panel options).
 */
export interface ISeriesModifier {
  /** Unique id, used as React key and to remove the modifier. */
  id: string
  operation: SeriesModifierOperation
  /** Operand: amount, factor, divisor, +/- percentage or the value to set, depending on `operation`. */
  value: number
  /** Start of the affected range (epoch ms, inclusive). */
  fromTime: number
  /** End of the affected range (epoch ms, inclusive). */
  toTime: number
}

/** Why a point of a line differs (or not) from the original series. */
export type SeriesPointState = 'original' | 'manual' | 'modifier'

/** Series returned by a time series model for one scenario and connection. */
export interface ITimeSeriesPrediction {
  values: number[]
  /** Epoch ms. Present when the model response provides its own timestamps. */
  timestamps?: number[]
}

export interface IResultByConnection {
  connectionId: string,
  connectionName?: string,
  result?: number | string,
  processedData?: IDataPred
  /** Time series models only: predicted series (replaces `result`). */
  series?: ITimeSeriesPrediction
}

export interface IResult {
  id: string,
  data: IDataPred,
  result: IResultByConnection[],
  correspondsWith?: Record<string, number>
  /** Time series models only: timestamps (epoch ms) of the input sent in this scenario. */
  timestamps?: number[]
}

export interface ICategory {
  [key: string]: ITag[]
}

export interface ICredentials {
  username: string,
  password: string
}

export const enum ConnectionType {
    Infinity = 'infinity',
    Insecure = 'insecure'
}

export interface IModelConnection {
  uid: string;
  type?: ConnectionType;
  datasourceUid?: string;
  name?: string,
  url: string,
  method: Method,
  credentials?: ICredentials,
  preprocess?: string,
  scaler?: IScaler
}

export interface IModel {
  id: string,
  name?: string,
  description: string,
  active: boolean,
  /** @deprecated Migrate to the “connections” property */
  url: string,
  /** @deprecated Migrate to the “connections” property */
  method: Method, 
  /** @deprecated Migrate to the “connections” property */
  credentials?: ICredentials
  connections?: IModelConnection[];
  queryId: string,
  onlyDate?: boolean,
  queryRangeId?: string,
  onlyDateRange?: boolean,
  /**
   * Optional minimum time span that a range import must cover, as a Grafana duration string
   * (e.g. "17d", "12h", "2w"). Only applies to range imports (stop - start); single instant
   * imports and CSV are not affected. Undefined or empty means no limit; invalid values are ignored.
   */
  minImportRange?: string,
  /**
   * If true, the import calendars of step 2 accept future dates (the query must return data for them).
   * Only affects the calendars: dashboard time range and CSV import are not changed.
   * Undefined means false, so panels saved before this option keep their behaviour.
   */
  allowFutureDates?: boolean,
  /**
   * Optional upper limit for the future dates selectable in the import calendars, as a Grafana duration
   * string counted from today (e.g. "11M", "30d", "1y"). Months and years are calendar based, and the whole
   * last day is included. Only used when `allowFutureDates` is true; undefined, empty or invalid means no limit.
   */
  maxFutureTime?: string,
  tags: ITag[],
  preprocess?: string,
  scaler?: IScaler,
  format?: IFormat,
  extraCalc?: IExtraCalc | IExtraCalc[], //eliminar en un futuro
  extraInfo?: string,
  varTags: string,
  formatTags: FormatTags,
  varTime: string,
  varTimeStart?: string,
  decimals?: number,
  columnTag: string,
  columnValue?: string,
  columnNameExtraInfo: string,
  columnValueExtraInfo: string,
  numberOfValues?: number,
  isListValues: boolean,
  isTransposeList: boolean,
  realValueIfOne?: boolean
  /** Kind of model. When missing it is treated as `ModelType.SingleInstant` (saved panels predate this field). */
  modelType?: ModelType
  /** Time series models only: name of the time column in the query (or the time field of the frame). */
  columnTime?: string
}

export interface IFormat {
  id: string,
  input: string,
  output: string
  /**
   * Time series models only: how input timestamps are serialized.
   * `'iso'` (default), `'epoch_s'`, `'epoch_ms'`, or any moment pattern such as `YYYY-MM-DD HH:mm:ssZ`.
   */
  timeFormat?: TimeFormatPreset | string
}

export interface IDynamicField {
  name: string,
  type: TypeDynamicField
}

export interface IECTagIter {
  tag: string,
  calc: Calc,
  calcValue: string,
  showPlot?: boolean
}

export interface IExtraCalc {
  id: string,
  name: string,
  dynamicFieldList?: IDynamicField[],
  tagsIter: IECTagIter[],
  resValue: string,
  maxIterations: number,
  resFormat: ExtraCalcFormat,
  numRequests: number,
  whenApply: WhenApplyEnum,
  resSubtitle?: string,
  until: string,
  //tag?: string, // DEPRECATED
  //calc?: Calc, // DEPRECATED
  //calcValue?: string, // DEPRECATED
  
}

export class ConclusionRes {
  title: string;
  subtitle?: string;
  
  constructor(title: string, subtitle: string) {
    this.title = title
    this.subtitle = subtitle
  }

}

export interface IScaler {
  mean: number[]
  scale: number[]
}

export interface ICSVScheme {
  ID: string,
  INTERVAL: "YES" | "NO",
  DEFAULT_VALUE: number,
  NEW_VALUE: number
}

export interface Options {
  language: Language,
  logLevel: LogLevelPanel,
  activeQuery: string,
  models: IModel[],
  formats: IFormat[],
  extraCalcs: IExtraCalc[]
}

export type IInterval = {
  min?: number,
  max?: number,
  steps?: number,
  type: IntervalTypeEnum
}

export type IntervalColors = {
  DISABLED: Colors,
  UNREADY: Colors,
  READY: Colors
}

export type Colors = {
  bg: string,
  text: string
}

/**
 * Model as written in an export file: the deprecated `url/method/credentials` fields are already
 * migrated into `connections` and no credentials are included.
 */
export type IExportedModel = Omit<IModel, 'url' | 'method' | 'credentials' | 'connections'> & {
  connections: Array<Omit<IModelConnection, 'credentials'>>
}

/**
 * File written when a model is exported from the panel editor (one model per file).
 * It is a public contract: files exported by one version must be importable by later ones,
 * so any breaking change in the structure must bump `version`.
 */
export interface IModelExportFile {
  /** Marker used to recognise the file as a What-If model export. */
  kind: 'ertis-whatif-model'
  /** Version of the file structure. */
  version: 1
  /** ISO 8601 timestamp of the export. */
  exportedAt: string
  /** The exported model. Connection credentials are never included. */
  model: IExportedModel
}

/** Reasons why a model file cannot be imported. Each one maps to a localized message. */
export enum ModelImportErrorCode {
  InvalidJson = 'invalidJson',
  InvalidStructure = 'invalidStructure',
  UnsupportedVersion = 'unsupportedVersion'
}

/** Kinds of problem or notice found when adapting an imported model to the target panel. */
export enum ModelImportIssueType {
  QueryNotFound = 'queryNotFound',
  QueryRangeNotFound = 'queryRangeNotFound',
  ExtraInfoNotFound = 'extraInfoNotFound',
  DatasourceNotFound = 'datasourceNotFound',
  VariableNotFound = 'variableNotFound',
  /** Informative: the format is not in the library and will be added to it when the model is saved. */
  FormatEmbedded = 'formatEmbedded',
  /** Informative: the extra calculation is not in the library and will be added to it when the model is saved. */
  ExtraCalcEmbedded = 'extraCalcEmbedded',
  IdAlreadyExists = 'idAlreadyExists',
  /** Informative: the imported file had connection credentials, which are never imported. */
  CredentialsRemoved = 'credentialsRemoved'
}

/** A problem or notice found while preparing an imported model. */
export interface IModelImportIssue {
  type: ModelImportIssueType
  /** Name of the model field affected (e.g. `queryId`, `varTags`, `connections[0].datasourceUid`). */
  field: string
  /** Offending value from the imported file (query refId, variable name, datasource uid, id...). */
  value: string
}

/** What exists in the panel where a model is being imported. Used to detect references that do not resolve. */
export interface IModelImportEnvironment {
  /** refIds of the queries of the panel. */
  queryIds: string[]
  /** uids of the Infinity datasources available in Grafana. */
  infinityDatasourceUids: string[]
  /** Names of the dashboard variables that models can use. */
  variables: string[]
  /** Formats of the panel library. */
  formats: IFormat[]
  /** Extra calculations of the panel library. */
  extraCalcs: IExtraCalc[]
  /** ids of the models already configured in the panel. */
  existingModelIds: string[]
}
