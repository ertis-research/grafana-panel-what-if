import React, { ChangeEvent, useEffect, useState } from 'react'
import { AppEvents, SelectableValue, StandardEditorContext } from "@grafana/data";
import { FormatTags, IExtraCalc, IFormat, IModel, IModelConnection, ISelect, ITag, ModelType } from 'utils/types';
import { Alert, Button, Checkbox, CodeEditor, ConfirmButton, ControlledCollapse, Form, FormAPI, HorizontalGroup, InlineField, Input, InputControl, MultiSelect, RadioButtonGroup, Select, useTheme2 } from '@grafana/ui';
import { ModelConnectionDefault, ModelDefault } from 'utils/default';
import { dataFrameToOptions, enumToSelect, extraCalcToOptions, formatsToOptions, getMessagesByLanguage, isTimeSeriesModel, migrateTags, parseDurationToMs } from 'utils/utils'
import { TagsForm } from './tagsForm';
import { Mode } from 'utils/constants';
import { css } from '@emotion/css';
import { getOptionsVariable } from 'utils/datasources/grafana';
import { getAppEvents, getTemplateSrv } from '@grafana/runtime';
import { ConnectionsForm } from './connectionsForm';
import { downloadModelAsJson } from 'utils/datasources/modelTransfer';
import log from 'utils/logger';

interface Props {
    model: IModel,
    updateFunction: any,
    deleteFunction?: any,
    mode: Mode,
    context: StandardEditorContext<any, any>,
    addElement?: (newModel: any) => void,
    /**
     * Called with the current (unsaved) form content on every change. Used by the create form so its edits survive
     * collapsing "Add new model" and so the ID collision warning of an import is re-checked live.
     */
    onDraftChange?: (draft: IModel) => void
}

export const ModelForm: React.FC<Props> = ({ model, updateFunction, deleteFunction, mode, context, addElement, onDraftChange }) => {

    const OptionsVariable: ISelect[] = getOptionsVariable(getTemplateSrv())
    const OptionsFormatTags: ISelect[] = enumToSelect(FormatTags)
    const editorMessages = getMessagesByLanguage(context.options.language)._editors
    const modelTypeOptions: Array<SelectableValue<ModelType>> = [
        { label: editorMessages.modelTypeSingleInstant, value: ModelType.SingleInstant },
        { label: editorMessages.modelTypeTimeSeries, value: ModelType.TimeSeries }
    ]

    const [rnd, setRnd] = useState<number>()
    const [currentModel, setCurrentModel] = useState<IModel>(ModelDefault)
    const [connections, setConnections] = useState<IModelConnection[]>([])
    const [currentTags, setCurrentTags] = useState<ITag[]>([])
    const [selectedQuery, setSelectedQuery] = useState<SelectableValue<string>>()
    const [selectedQueryRange, setSelectedQueryRange] = useState<SelectableValue<string>>()
    const [selectedExtraInfo, setSelectedExtraInfo] = useState<SelectableValue<string>>()
    const [selectedFormat, setSelectedFormat] = useState<SelectableValue<IFormat>>()
    const [selectedExtraCalcs, setSelectedExtraCalcs] = useState<Array<SelectableValue<IExtraCalc>>>()
    const [selectedVarTime, setSelectedVarTime] = useState<SelectableValue<string>>()
    const [selectedVarTimeStart, setSelectedVarTimeStart] = useState<SelectableValue<string>>()
    const [selectedVarTags, setSelectedVarTags] = useState<SelectableValue<string>>()
    const [selectedQuotesListItems, setSelectedQuotesListItems] = useState<SelectableValue<string>>({ label: FormatTags.None, value: FormatTags['None'] })
    const [queryOptions, setQueryOptions] = useState<ISelect[]>([])
    const [formatOptions, setFormatOptions] = useState<ISelect[]>([])
    const [extraCalcOptions, setExtraCalcOptions] = useState<ISelect[]>([])
    const [code, setCode] = useState<string>("")
    const [disabled, setDisabled] = useState(false)
    const [scaler, setScaler] = useState("")

    const updateCurrentState = () => {
        setCurrentModel(model)
        setCurrentTags(migrateTags(model.tags))
        setSelectedQuery({ label: model.queryId, value: model.queryId })
        if (model.queryRangeId !== undefined) setSelectedQueryRange({ label: model.queryRangeId, value: model.queryRangeId })
        if (model.extraInfo !== undefined) setSelectedExtraInfo({ label: model.extraInfo, value: model.extraInfo })
        if (model.format !== undefined) setSelectedFormat({ label: model.format.id, value: model.format })
        if (model.extraCalc !== undefined) {
            if (!Array.isArray(model.extraCalc)) {
                setSelectedExtraCalcs([{ label: model.extraCalc.id, value: model.extraCalc }])
            } else {
                setSelectedExtraCalcs(model.extraCalc.map((calc) => ({ label: calc.id, value: calc })))
            }
        }
        setSelectedVarTags({ label: model.varTags, value: model.varTags })
        setSelectedVarTime({ label: model.varTime, value: model.varTime })
        if (model.varTimeStart !== undefined) setSelectedVarTimeStart({ label: model.varTimeStart, value: model.varTimeStart })
        setSelectedQuotesListItems({ label: model.formatTags, value: model.formatTags })
        setCode((model.preprocess) ? model.preprocess : "")
        setScaler((model.scaler) ? JSON.stringify(model.scaler, undefined, 4) : "")
        if (model.connections !== undefined) {
            setConnections(model.connections);
        } else if (model.url && model.method) {
            setConnections([{
                uid: crypto.randomUUID(),
                url: model.url,
                method: model.method,
                credentials: model.credentials
            }]);
        } else {
            setConnections([ModelConnectionDefault]);
        }
    }


    const handleOnChangeModel = (event: ChangeEvent<HTMLInputElement>) => {
        setCurrentModel({
            ...currentModel,
            [event.currentTarget.name]: event.target.value
        })
    }

    // Fields that do not apply to the selected model type are only hidden: their values are kept in
    // currentModel so switching back to single instant does not lose any configuration.
    const handleOnChangeModelType = (modelType: ModelType) => {
        setCurrentModel({
            ...currentModel,
            modelType: modelType
        })
    }

    const handleOnChangeModelCheckBox = (key: string) => {
        let k = key as keyof IModel
        setCurrentModel({
            ...currentModel,
            [k]: !currentModel[k]
        })
    }

    /**
     * Builds the model from the form state. With `asDraft` it never throws and keeps in-progress input as is
     * (half-typed credentials, a scaler that is not valid JSON yet falls back to the last valid one), because the
     * draft is only kept to restore the form, not saved.
     */
    const prepareFinalModel = (asDraft = false) => {
        const cleanConnections = asDraft ? connections : connections.map(conn => {
            const cred = conn.credentials;
            const finalCreds = (cred && cred.password.trim() !== '' && cred.username.trim() !== '') ? cred : undefined;
            return { ...conn, credentials: finalCreds };
        });
        const extraCalcsData = selectedExtraCalcs?.map(option => option.value).filter(Boolean) as IExtraCalc[];
        const newModel = {
            ...currentModel,
            // On save, invalid constraints (e.g. an increment without Min and Max) are dropped; drafts keep the raw input
            tags: asDraft ? currentTags : migrateTags(currentTags),
            connections: cleanConnections,
            queryId: selectedQuery?.value,
            queryRangeId: selectedQueryRange?.value,
            extraInfo: selectedExtraInfo?.value,
            varTime: selectedVarTime?.value,
            varTimeStart: selectedVarTimeStart?.value,
            varTags: selectedVarTags?.value,
            formatTags: selectedQuotesListItems?.value,
            format: selectedFormat?.value,
            extraCalc: extraCalcsData,
            minImportRange: (currentModel.minImportRange ?? "").trim() !== "" ? currentModel.minImportRange?.trim() : undefined,
            maxFutureTime: (currentModel.maxFutureTime ?? "").trim() !== "" ? currentModel.maxFutureTime?.trim() : undefined,
            preprocess: code,
            method: undefined,
            url: undefined,
            credentials: undefined
        }
        if (asDraft) {
            try {
                newModel.scaler = (scaler.trim() !== "") ? JSON.parse(scaler) : undefined
            } catch {
                newModel.scaler = currentModel.scaler
            }
            return newModel
        }
        newModel.scaler = (scaler.trim() !== "") ? JSON.parse(scaler) : undefined
        return newModel
    }

    // The "Add new model" Collapse unmounts the form when closed, so the parent keeps the draft to restore the edits
    useEffect(() => {
        if (onDraftChange === undefined) {
            return
        }
        const draft = prepareFinalModel(true)
        // Empty selects are undefined in the form state but strings in IModel
        onDraftChange({
            ...draft,
            url: '',
            method: currentModel.method,
            queryId: draft.queryId ?? '',
            varTags: draft.varTags ?? '',
            varTime: draft.varTime ?? '',
            formatTags: (selectedQuotesListItems?.value as FormatTags | undefined) ?? currentModel.formatTags
        })
    }, [currentModel, connections, currentTags, selectedQuery, selectedQueryRange, selectedExtraInfo, selectedFormat,
        selectedExtraCalcs, selectedVarTime, selectedVarTimeStart, selectedVarTags, selectedQuotesListItems, code, scaler])

    const handleOnSubmitAddModel = () => {
        let newModel = prepareFinalModel()
        log.debug("[handleOnSubmitAddModel] Saving model", newModel)
        updateFunction(newModel)
        if (mode === Mode.EDIT) {
            setDisabled(true)
        } else {
            setCurrentModel(ModelDefault)
            setCode("")
            setScaler("")
        }
        //console.log("SUBMIT ADD")
    }

    const handleOnClickEdit = () => {
        setDisabled(!disabled)
    }

    const handleOnClickVisibility = () => {
        updateFunction({
            ...currentModel,
            active: (currentModel.active === undefined) ? false : !currentModel.active
        })
    }

    const handleOnClickCopy = () => {
        if (addElement !== undefined) {
            let model = prepareFinalModel()
            model.id = model.id + "_copy"
            addElement({ ...model })
            const appEvents = getAppEvents();
            appEvents.publish({
                type: AppEvents.alertSuccess.name,
                payload: ["Model has been successfully copied."]
            })
        }
    }

    // Exports the saved model (not the form state): the button is only enabled when not editing
    const handleOnClickExport = () => {
        try {
            downloadModelAsJson(model)
            getAppEvents().publish({
                type: AppEvents.alertSuccess.name,
                payload: [editorMessages.exportModelSuccess]
            })
        } catch (error) {
            log.error("[handleOnClickExport] Model export failed", error)
            getAppEvents().publish({
                type: AppEvents.alertError.name,
                payload: [String(error)]
            })
        }
    }

    const handleOnClickCancel = () => {
        updateCurrentState()
        setDisabled(true)
        //console.log("cancel")
    }

    const handleOnConfirmDeleteModel = () => {
        if (deleteFunction) deleteFunction()
    }

    useEffect(() => {
        setRnd(Math.random())
    }, [])

    useEffect(() => {
        if (mode === Mode.EDIT) setDisabled(true)
    }, [mode])

    useEffect(() => {
        updateCurrentState()
    }, [model])

    useEffect(() => {
    }, [currentModel])

    useEffect(() => {
        setQueryOptions(dataFrameToOptions(context.data))
    }, [context.data])

    useEffect(() => {
        if (context.options.extraCalcs !== undefined) {
            setExtraCalcOptions(extraCalcToOptions(context.options.extraCalcs))
        } else {
            setExtraCalcOptions([])
        }
    }, [context.options.formats])

    useEffect(() => {
        if (context.options.formats !== undefined) {
            setFormatOptions(formatsToOptions(context.options.formats))
        } else {
            setFormatOptions([])
        }
    }, [context.options.formats])

    const checkVariableIsInvalid = (var1: any, var2: any): boolean => {
        return var1 === undefined || (var1 !== undefined && var1.value !== undefined && var1.value === var2?.value)
    }

    const buttonEdit = () => {
        if (mode === Mode.CREATE) {
            return <div></div>
        } else {
            return (
                <div style={{ marginBottom: '15px', marginRight: '10px' }}>
                    <HorizontalGroup justify='flex-end'>
                        <ConfirmButton
                            closeOnConfirm
                            confirmText='Delete'
                            disabled={!disabled}
                            onConfirm={handleOnConfirmDeleteModel}
                            confirmVariant='destructive'
                        >
                            <Button variant='destructive' icon='trash-alt' disabled={!disabled} />
                        </ConfirmButton>
                        <Button variant='secondary' icon={currentModel.active || currentModel.active === undefined ? 'eye' : 'eye-slash'} disabled={!disabled} onClick={handleOnClickVisibility}></Button>
                        <Button variant='secondary' icon='copy' disabled={!disabled} onClick={handleOnClickCopy}></Button>
                        <Button variant='secondary' icon='download-alt' tooltip={editorMessages.exportModel} disabled={!disabled} onClick={handleOnClickExport}></Button>
                        <Button variant='primary' icon='edit' disabled={!disabled} onClick={handleOnClickEdit}>Edit</Button>
                    </HorizontalGroup>
                </div>)
        }
    }

    const isTimeSeries = isTimeSeriesModel(currentModel)
    const startVarClashes = selectedVarTimeStart !== undefined && (checkVariableIsInvalid(selectedVarTimeStart, selectedVarTags) || checkVariableIsInvalid(selectedVarTimeStart, selectedVarTime))
    const startVarError = startVarClashes ? "Variables have to be different" : editorMessages.requiredForTimeSeries
    const startVarInvalid = startVarClashes || (isTimeSeries && selectedVarTimeStart?.value === undefined)

    const maxFutureTimeInvalid = (currentModel.maxFutureTime ?? "").trim() !== "" && parseDurationToMs(currentModel.maxFutureTime) === undefined
    const minImportRangeInvalid = (currentModel.minImportRange ?? "").trim() !== "" && parseDurationToMs(currentModel.minImportRange) === undefined

    return <div>
        {buttonEdit()}

        <Form id={"modelForm" + rnd} onSubmit={handleOnSubmitAddModel} maxWidth="none">{({ register, errors, control }: FormAPI<any>) => {
            return (
                <div>
                    <InlineField label={editorMessages.modelType} labelWidth={10} disabled={disabled} grow>
                        <RadioButtonGroup
                            options={modelTypeOptions}
                            value={currentModel.modelType ?? ModelType.SingleInstant}
                            onChange={handleOnChangeModelType}
                            disabled={disabled}
                        />
                    </InlineField>
                    {isTimeSeries && <Alert title="Info" severity='info'>{editorMessages.timeSeriesRequiredNote}</Alert>}
                    <InlineField label="ID" labelWidth={10} required disabled={disabled} grow>
                        <Input {...register("id")} value={currentModel.id} disabled={disabled} onChange={handleOnChangeModel} required />
                    </InlineField>
                    <InlineField label="Name" labelWidth={10} disabled={disabled} grow>
                        <Input {...register("name", { required: false })} disabled={disabled} value={currentModel.name} onChange={handleOnChangeModel} />
                    </InlineField>
                    <InlineField label="Description" labelWidth={10} disabled={disabled} grow>
                        <Input {...register("description", { required: false })} disabled={disabled} value={currentModel.description} onChange={handleOnChangeModel} />
                    </InlineField>
                    <InlineField label="Format" labelWidth={10} required disabled={disabled} grow>
                        <InputControl
                            render={({ field }) =>
                                <Select
                                    value={selectedFormat}
                                    options={formatOptions}
                                    onChange={(v) => setSelectedFormat(v)}
                                    disabled={disabled}
                                    menuPosition='fixed'
                                />
                            }
                            control={control}
                            name="format"
                        />
                    </InlineField>
                    <InlineField label="Decimals" labelWidth={10} disabled={disabled} grow>
                        <Input {...register("decimals")} disabled={disabled} value={currentModel.decimals} onChange={handleOnChangeModel} type='number' />
                    </InlineField>
                    {!isTimeSeries && <InlineField label="Extra calculation" labelWidth={15} disabled={disabled} grow>
                        <InputControl
                            render={({ field }) =>
                                <MultiSelect
                                    value={selectedExtraCalcs}
                                    options={extraCalcOptions}
                                    onChange={(v) => setSelectedExtraCalcs(v)}
                                    disabled={disabled}
                                    isClearable
                                    menuPosition='fixed'
                                />
                            }
                            control={control}
                            name="extraCalcs"
                        />
                    </InlineField>}
                    {!isTimeSeries && <InlineField label="Show abs values in plot if only one value is available" labelWidth={43} disabled={disabled} grow style={{ display: 'flex', alignItems: 'center' }}>
                        <Checkbox {...register("realValueIfOne")} disabled={disabled} value={currentModel.realValueIfOne} onChange={() => handleOnChangeModelCheckBox('realValueIfOne')} />
                    </InlineField>}
                    <ControlledCollapse label="Model queries" isOpen={false} className={css({ color: useTheme2().colors.text.primary })}>
                        <p style={{ marginBottom: '5px', marginTop: '5px' }}>Variables</p>
                        <InlineField label="Time variable" labelWidth={20} required disabled={disabled} grow invalid={checkVariableIsInvalid(selectedVarTime, selectedVarTags)} error={"Variables have to be different"}>
                            <InputControl
                                render={({ field }) =>
                                    <Select
                                        value={selectedVarTime}
                                        options={OptionsVariable}
                                        onChange={(v) => setSelectedVarTime(v)}
                                        disabled={disabled}
                                        menuPosition='fixed'
                                    />
                                }
                                control={control}
                                name="varTime"
                            />
                        </InlineField>
                        <InlineField label="Tags variable" labelWidth={20} required disabled={disabled} grow invalid={checkVariableIsInvalid(selectedVarTags, selectedVarTime)} error={"Variables have to be different"}>
                            <InputControl
                                render={({ field }) =>
                                    <Select
                                        value={selectedVarTags}
                                        options={OptionsVariable}
                                        onChange={(v) => setSelectedVarTags(v)}
                                        disabled={disabled}
                                        menuPosition='fixed'
                                    />
                                }
                                control={control}
                                name="varTags"
                            />
                        </InlineField>
                        <InlineField label="Quotes for list" labelWidth={20} required disabled={disabled} grow>
                            <InputControl
                                render={({ field }) =>
                                    <Select
                                        value={selectedQuotesListItems}
                                        options={OptionsFormatTags}
                                        onChange={(v) => setSelectedQuotesListItems(v)}
                                        disabled={disabled}
                                        defaultValue={{ label: FormatTags.None, value: FormatTags.None }}
                                    />
                                }
                                control={control}
                                name="formatTags"
                            />
                        </InlineField>

                        <p style={{ marginBottom: '5px', marginTop: '15px' }}>Import data query</p>
                        <InlineField label="Query" labelWidth={20} required disabled={disabled} grow>
                            <InputControl
                                render={({ field }) =>
                                    <Select
                                        value={selectedQuery}
                                        options={queryOptions}
                                        onChange={(v) => setSelectedQuery(v)}
                                        disabled={disabled}
                                        menuPosition='fixed'
                                    />
                                }
                                control={control}
                                name="query"
                            />
                        </InlineField>
                        {isTimeSeries && <InlineField label={editorMessages.timeColumn} labelWidth={20} grow disabled={disabled} tooltip={editorMessages.timeColumnTooltip}>
                            <Input {...register("columnTime")} disabled={disabled} value={currentModel.columnTime ?? ""} onChange={handleOnChangeModel} />
                        </InlineField>}
                        {!isTimeSeries && <InlineField label="Select date only" labelWidth={20} disabled={disabled} grow style={{ display: 'flex', alignItems: 'center' }}>
                            <Checkbox {...register("onlyDate")} disabled={disabled} value={currentModel.onlyDate} onChange={() => handleOnChangeModelCheckBox('onlyDate')} />
                        </InlineField>}
                        <InlineField label={editorMessages.allowFutureDates} tooltip={editorMessages.allowFutureDatesTooltip} labelWidth={20} disabled={disabled} grow style={{ display: 'flex', alignItems: 'center' }}>
                            <Checkbox {...register("allowFutureDates")} disabled={disabled} value={currentModel.allowFutureDates ?? false} onChange={() => handleOnChangeModelCheckBox('allowFutureDates')} />
                        </InlineField>
                        {currentModel.allowFutureDates && <InlineField label={editorMessages.maxFutureTime} tooltip={editorMessages.maxFutureTimeTooltip} labelWidth={20} disabled={disabled} grow invalid={maxFutureTimeInvalid} error={editorMessages.minImportRangeInvalid}>
                            <Input {...register("maxFutureTime")} disabled={disabled} value={currentModel.maxFutureTime ?? ""} placeholder={editorMessages.maxFutureTimePlaceholder} onChange={handleOnChangeModel} />
                        </InlineField>}
                        {/* Time series: a long format needs the tags column, a wide format (one column per tag) leaves it empty */}
                        <InlineField label="Tags column" labelWidth={20} grow disabled={disabled} required={!isTimeSeries}>
                            <Input {...register("columnTag")} disabled={disabled} required={!isTimeSeries} value={currentModel.columnTag} onChange={handleOnChangeModel} />
                        </InlineField>
                        <InlineField label="Values column" labelWidth={20} grow disabled={disabled} required={!isTimeSeries}>
                            <Input {...register("columnValue")} disabled={disabled} required={!isTimeSeries} value={currentModel.columnValue} onChange={handleOnChangeModel} />
                        </InlineField>
                        {!isTimeSeries && <InlineField label="Returns a list of values" labelWidth={20} disabled={disabled} grow style={{ display: 'flex', alignItems: 'center' }}>
                            <Checkbox {...register("listValues")} disabled={disabled} value={currentModel.isListValues} onChange={() => handleOnChangeModelCheckBox('isListValues')} />
                        </InlineField>}
                        {!isTimeSeries && <InlineField label="Transpose values table" labelWidth={20} disabled={disabled || !currentModel.isListValues} grow style={{ display: 'flex', alignItems: 'center' }}>
                            <Checkbox {...register("transposeList")} disabled={disabled || !currentModel.isListValues} value={currentModel.isTransposeList} onChange={() => handleOnChangeModelCheckBox('isTransposeList')} />
                        </InlineField>}
                        {!isTimeSeries && <InlineField label="Fixed number of values" labelWidth={20} disabled={disabled || !currentModel.isListValues} grow>
                            <Input {...register("numberOfValues")} disabled={disabled || !currentModel.isListValues} value={currentModel.numberOfValues} onChange={handleOnChangeModel} type='number' />
                        </InlineField>}
                        <p style={{ marginBottom: '5px', marginTop: '15px' }}>Extra info query</p>
                        <InlineField label="Extra info" labelWidth={20} disabled={disabled} grow>
                            <InputControl
                                render={({ field }) =>
                                    <Select
                                        value={selectedExtraInfo}
                                        options={queryOptions}
                                        onChange={(v) => setSelectedExtraInfo(v)}
                                        disabled={disabled}
                                        isClearable
                                        menuPosition='fixed'
                                    />
                                }
                                control={control}
                                name="extraInfo"
                            />
                        </InlineField>
                        <InlineField label="Names column" labelWidth={20} grow disabled={disabled}>
                            <Input {...register("columnNameExtraInfo")} disabled={disabled} required={selectedExtraInfo && selectedExtraInfo.value !== undefined} value={currentModel.columnNameExtraInfo} onChange={handleOnChangeModel} />
                        </InlineField>
                        <InlineField label="Values column" labelWidth={20} grow disabled={disabled}>
                            <Input {...register("columnValueExtraInfo")} disabled={disabled} required={selectedExtraInfo && selectedExtraInfo.value !== undefined} value={currentModel.columnValueExtraInfo} onChange={handleOnChangeModel} />
                        </InlineField>

                        <p style={{ marginBottom: '5px', marginTop: '15px' }}>Range query</p>
                        <Alert title="Info" severity='info'>
                            The <b>stop</b> variable of the range corresponds to the time variable selected above. The configuration of the range query is considered to be the same as the main data import query.
                        </Alert>
                        <InlineField label="Query" labelWidth={20} disabled={disabled} grow required={isTimeSeries} invalid={isTimeSeries && selectedQueryRange?.value === undefined} error={editorMessages.requiredForTimeSeries}>
                            <InputControl
                                render={({ field }) =>
                                    <Select
                                        value={selectedQueryRange}
                                        options={queryOptions}
                                        onChange={(v) => setSelectedQueryRange(v)}
                                        disabled={disabled}
                                        menuPosition='fixed'
                                    />
                                }
                                control={control}
                                name="queryRange"
                            />
                        </InlineField>
                        <InlineField label="Start datetime variable" labelWidth={20} disabled={disabled} grow required={isTimeSeries} invalid={startVarInvalid} error={startVarError}>
                            <InputControl
                                render={({ field }) =>
                                    <Select
                                        value={selectedVarTimeStart}
                                        options={OptionsVariable}
                                        onChange={(v) => setSelectedVarTimeStart(v)}
                                        disabled={disabled}
                                        menuPosition='fixed'
                                    />
                                }
                                control={control}
                                name="varTimeRange"
                            />
                        </InlineField>
                        <InlineField label="Select date only" labelWidth={20} disabled={disabled} grow style={{ display: 'flex', alignItems: 'center' }}>
                            <Checkbox {...register("onlyDateRange")} disabled={disabled} value={currentModel.onlyDateRange} onChange={() => handleOnChangeModelCheckBox('onlyDateRange')} />
                        </InlineField>
                        <InlineField label={editorMessages.minImportRange} tooltip={editorMessages.minImportRangeTooltip} labelWidth={20} disabled={disabled} grow invalid={minImportRangeInvalid} error={editorMessages.minImportRangeInvalid}>
                            <Input {...register("minImportRange")} disabled={disabled} value={currentModel.minImportRange ?? ""} placeholder={editorMessages.minImportRangePlaceholder} onChange={handleOnChangeModel} />
                        </InlineField>
                    </ControlledCollapse>
                    <ControlledCollapse label="Connections with model" collapsible isOpen={false} className={css({ color: useTheme2().colors.text.primary })}>
                        <ConnectionsForm
                            connections={connections}
                            setConnections={setConnections}
                            disabled={disabled}
                        />
                    </ControlledCollapse>
                </div>
            )
        }}
        </Form>
        <ControlledCollapse label="Model input tags" collapsible isOpen={false} className={css({ color: useTheme2().colors.text.primary })}>
            <TagsForm currentTags={currentTags} setCurrentTags={setCurrentTags} disabled={disabled} messages={editorMessages} />
        </ControlledCollapse>
        <ControlledCollapse label="Pre-process of input data (optional)" collapsible isOpen={false} className={css({ color: useTheme2().colors.text.primary })}>
            <InlineField label='Scaler' labelWidth={12} disabled={disabled} grow>
                <div style={{ width: '100%', opacity: disabled ? 0.5 : 1 }}>
                    <CodeEditor
                        language='JSON'
                        value={scaler}
                        height={200}
                        onBlur={(c) => {
                            setScaler(c)
                        }}
                        showLineNumbers={true}
                        showMiniMap={false}
                        readOnly={disabled}
                        monacoOptions={{ formatOnPaste: true, formatOnType: true }}
                    />
                </div>
            </InlineField>
            <InlineField label={"Pre-process"} disabled={disabled} labelWidth={12} grow  >
                <div style={{ width: '100%', opacity: disabled ? 0.5 : 1 }}>
                    <CodeEditor
                        language='JavaScript'
                        value={code}
                        height={200}
                        onBlur={(c) => {
                            setCode(c)
                        }}
                        showLineNumbers={true}
                        showMiniMap={false}
                        readOnly={disabled}
                        monacoOptions={{ formatOnPaste: true, formatOnType: true }}
                    />
                </div>
            </InlineField>
        </ControlledCollapse>
        <HorizontalGroup justify='flex-end'>
            <Button type="button" hidden={(mode === Mode.EDIT) ? disabled : true} variant='primary' disabled={disabled} fill="text" onClick={handleOnClickCancel}>Cancel</Button>
            <Button type='submit' form={"modelForm" + rnd} hidden={disabled} variant='primary' disabled={disabled} icon={(mode === Mode.EDIT) ? 'save' : 'plus'}>{mode.valueOf()} model</Button>
        </HorizontalGroup>
    </div>
}
