import React, { ChangeEvent, useEffect, useState } from 'react'
import { SelectableValue, StandardEditorContext } from "@grafana/data";
import { IFormat, TimeFormatPreset } from 'utils/types';
import { Button, CodeEditor, ConfirmButton, Form, FormAPI, HorizontalGroup, InlineField, Input, Select } from '@grafana/ui';
import { getMessagesByLanguage } from 'utils/utils';
import { FormatDefault } from 'utils/default';
import { Mode } from 'utils/constants';

interface Props {
    format: IFormat,
    updateFunction: any,
    deleteFunction?: any,
    mode: Mode,
    context: StandardEditorContext<any, any>
}

const TIME_FORMAT_CUSTOM = 'custom'
const TIME_FORMAT_PRESETS: TimeFormatPreset[] = ['iso', 'epoch_s', 'epoch_ms']
/** Width of the labels of this form, wide enough for the longest label in every language. */
const LABEL_WIDTH = 20

export const FormatForm: React.FC<Props> = ({ format, updateFunction, deleteFunction, mode, context }) => {

    const [currentFormat, setCurrentFormat] = useState<IFormat>(FormatDefault)
    const [codeInput, setCodeInput] = useState<string>("")
    const [codeOutput, setCodeOutput] = useState<string>("")
    const [disabled, setDisabled] = useState(false)
    // Selected time format option: undefined (default ISO 8601), a preset or 'custom' (then currentFormat.timeFormat holds the moment pattern)
    const [timeFormatMode, setTimeFormatMode] = useState<string | undefined>(undefined)

    const editorMessages = getMessagesByLanguage(context.options.language)._editors
    const timeFormatOptions: Array<SelectableValue<string>> = [
        { label: editorMessages.timeFormatIso, value: 'iso' },
        { label: editorMessages.timeFormatEpochSeconds, value: 'epoch_s' },
        { label: editorMessages.timeFormatEpochMillis, value: 'epoch_ms' },
        { label: editorMessages.timeFormatCustom, value: TIME_FORMAT_CUSTOM }
    ]

    const updateCurrentState = () => {
        const savedTimeFormat = format.timeFormat?.trim()
        if (!savedTimeFormat) setTimeFormatMode(undefined)
        else setTimeFormatMode(TIME_FORMAT_PRESETS.includes(savedTimeFormat as TimeFormatPreset) ? savedTimeFormat : TIME_FORMAT_CUSTOM)
        setCurrentFormat(format)
        setCodeInput(format.input)
        setCodeOutput(format.output)
    }

    const handleOnChangeFormat = (event: ChangeEvent<HTMLInputElement>) => {
        setCurrentFormat({
            ...currentFormat,
            [event.currentTarget.name]: event.target.value
        })
    }

    // The option is cleared (null) when the user removes the selection: back to the default ISO 8601
    const handleOnChangeTimeFormatMode = (option: SelectableValue<string> | null) => {
        const mode = option?.value
        setTimeFormatMode(mode)
        // Presets are stored as-is; a custom pattern starts empty until the user types it
        setCurrentFormat({
            ...currentFormat,
            timeFormat: mode === TIME_FORMAT_CUSTOM ? '' : mode
        })
    }

    const handleOnSubmitAddFormat = () => {
        const customPattern = currentFormat.timeFormat?.trim() ?? ''
        const newFormat: IFormat = {
            ...currentFormat,
            output: codeOutput,
            input: codeInput,
            // Optional field: nothing selected (or an empty custom pattern) is saved as undefined, which means ISO 8601
            timeFormat: timeFormatMode === TIME_FORMAT_CUSTOM ? (customPattern !== '' ? customPattern : undefined) : timeFormatMode
        }
        updateFunction(newFormat)
        if (mode === Mode.EDIT) {
            setDisabled(true)
        } else {
            setCurrentFormat(FormatDefault)
            setCodeInput("")
            setCodeOutput("")
        }
    }

    const handleOnClickEdit = () => {
        setDisabled(!disabled)
    }

    const handleOnClickCancel = () => {
        updateCurrentState()
        setDisabled(true)
    }

    const handleOnConfirmDeleteFormat = () => {
        if (deleteFunction) deleteFunction()
    }

    useEffect(() => {
        if (mode === Mode.EDIT) setDisabled(true)
    }, [mode])

    useEffect(() => {
        updateCurrentState()
    }, [format])

    useEffect(() => {
    }, [currentFormat])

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
                            onConfirm={handleOnConfirmDeleteFormat}
                            confirmVariant='destructive'
                        >
                            <Button variant='destructive' icon='trash-alt' disabled={!disabled} />
                        </ConfirmButton>
                        <Button variant='primary' icon='edit' disabled={!disabled} onClick={handleOnClickEdit}>Edit</Button>
                    </HorizontalGroup>
                </div>)
        }
    }

    // Placeholder help shown in the info tooltip of the Input and Output labels
    const helpListStyle: React.CSSProperties = { paddingLeft: '18px', margin: '4px 0 6px 0' }
    const inputPlaceholdersHelp = <div style={{ maxWidth: '420px' }}>
        <p style={{ marginBottom: '4px' }}>{editorMessages.helpInputIntro}</p>
        <ul style={helpListStyle}>
            <li><code>$input</code>: {editorMessages.helpInput}</li>
            <li><code>$each … $end-each</code>: {editorMessages.helpEach}</li>
            <li><code>$tag-each … $tag-end-each</code>, <code>$tag</code>: {editorMessages.helpTagEach}</li>
            <li><code>$timestamps</code> <em>({editorMessages.helpTimeSeriesOnly})</em>: {editorMessages.helpTimestamps}</li>
            <li><code>$time</code> <em>({editorMessages.helpTimeSeriesOnly})</em>: {editorMessages.helpTime}</li>
        </ul>
        <strong>{editorMessages.helpExamplesTitle}</strong>
        <ul style={{ ...helpListStyle, marginBottom: 0 }}>
            <li>{editorMessages.helpExampleSingleInstant}: <code>[$input]</code></li>
            <li>{editorMessages.helpExampleTimeSeries}: <code>[$input, $timestamps]</code></li>
        </ul>
    </div>
    const outputPlaceholdersHelp = <div style={{ maxWidth: '420px' }}>
        <p style={{ marginBottom: '4px' }}>{editorMessages.helpOutputIntro}</p>
        <ul style={helpListStyle}>
            <li><code>$output</code>: {editorMessages.helpOutput}</li>
            <li><code>$output-time</code> <em>({editorMessages.helpTimeSeriesOnly})</em>: {editorMessages.helpOutputTime}</li>
        </ul>
        <strong>{editorMessages.helpExamplesTitle}</strong>
        <ul style={{ ...helpListStyle, marginBottom: 0 }}>
            <li>{editorMessages.helpExampleSingleInstant}: <code>[$output]</code></li>
            <li>{editorMessages.helpExampleTimeSeries}: <code>[$output, $output-time]</code></li>
        </ul>
    </div>

    return <div>
        {buttonEdit()}

        <Form id="formatForm" onSubmit={handleOnSubmitAddFormat} maxWidth="none">{({ register, errors, control }: FormAPI<any>) => {
            return (
                <div>
                    <InlineField label="ID" labelWidth={LABEL_WIDTH} required disabled={disabled}>
                        <Input {...register("id")} value={currentFormat.id} disabled={disabled} onChange={handleOnChangeFormat} required width={30} />
                    </InlineField>
                    <InlineField label={editorMessages.timeFormat} tooltip={editorMessages.timeFormatTooltip} labelWidth={LABEL_WIDTH} disabled={disabled}>
                        <Select
                            value={timeFormatMode ?? null}
                            options={timeFormatOptions}
                            onChange={handleOnChangeTimeFormatMode}
                            placeholder={editorMessages.timeFormatDefaultPlaceholder}
                            isClearable
                            disabled={disabled}
                            menuPosition='fixed'
                            width={30}
                        />
                    </InlineField>
                    {timeFormatMode === TIME_FORMAT_CUSTOM && <InlineField label={editorMessages.timeFormatPattern} labelWidth={LABEL_WIDTH} disabled={disabled}>
                        <Input
                            {...register("timeFormat")}
                            value={currentFormat.timeFormat ?? ''}
                            disabled={disabled}
                            onChange={handleOnChangeFormat}
                            placeholder={editorMessages.timeFormatPatternPlaceholder}
                            width={30}
                        />
                    </InlineField>}
                </div>
            )
        }}
        </Form>
        <InlineField label={"Input"} labelWidth={LABEL_WIDTH} grow interactive tooltip={inputPlaceholdersHelp}>
            <div style={{ width: '100%' }}>
                <CodeEditor
                    language='JSON'
                    value={codeInput}
                    height={200}
                    onBlur={(c) => {
                        setCodeInput(c)
                    }}
                    showLineNumbers={true}
                    showMiniMap={false}
                    monacoOptions={{ formatOnPaste: true, formatOnType: true }}
                />
            </div>
        </InlineField>
        <InlineField label={"Output"} labelWidth={LABEL_WIDTH} grow interactive tooltip={outputPlaceholdersHelp}>
            <div style={{ width: '100%' }}>
                <CodeEditor
                    language='JSON'
                    value={codeOutput}
                    height={200}
                    onBlur={(c) => {
                        setCodeOutput(c)
                    }}
                    showLineNumbers={true}
                    showMiniMap={false}
                    monacoOptions={{ formatOnPaste: true, formatOnType: true }}
                />
            </div>
        </InlineField>
        <HorizontalGroup justify='flex-end'>
            <Button type="button" hidden={(mode === Mode.EDIT) ? disabled : true} variant='primary' disabled={disabled} fill="text" onClick={handleOnClickCancel}>Cancel</Button>
            <Button type='submit' form='formatForm' hidden={disabled} variant='primary' disabled={disabled} icon={(mode === Mode.EDIT) ? 'save' : 'plus'}>{mode.valueOf()} format</Button>
        </HorizontalGroup>
    </div>
}
