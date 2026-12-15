import { Button, CodeEditor, RadioButtonGroup, Alert, Form, HorizontalGroup, InlineSwitch, FormAPI, InlineFieldRow, InlineField, Input, DeleteButton } from '@grafana/ui'
import React, { ChangeEvent, useEffect, useState } from 'react'
import { TagDefault } from 'utils/default'
import { IBinaryOption, ITag, TagValueType } from 'utils/types'
import { IEditors } from 'utils/localization/scheme'
import { migrateTags } from 'utils/utils'
import log from 'utils/logger'

interface Props {
    currentTags: ITag[]
    setCurrentTags: any
    disabled: boolean
    /** Localized texts of the editors (labels of the name and description fields) */
    messages: IEditors
    /** True for time series models: the only ones where the value constraints (limits, binary) apply for now */
    isTimeSeries?: boolean
}

/** Binary options a tag gets when it is switched to binary without options. */
const DEFAULT_BINARY_OPTIONS: [IBinaryOption, IBinaryOption] = [{ value: 0 }, { value: 1 }]

/** Text of a numeric constraint input; an unset (or NaN) value shows an empty input. */
const numberToInputText = (value: number | undefined): string | number => (value === undefined || Number.isNaN(value)) ? '' : value

/** Empty text removes the field (undefined); otherwise the parsed number (not finite stays visible as an error). */
const inputTextToNumber = (text: string): number | undefined => text.trim() === '' ? undefined : Number(text)

export const TagsForm = ({ currentTags, setCurrentTags, disabled = false, messages, isTimeSeries = false }: Props) => {

    const [isTagsForm, setIsTagsForm] = useState<boolean>(true) // true = Form, false = JSON

    const handleOnConfirmDeleteTag = (idx: number) => {
        const updatedTags = [...currentTags]
        updatedTags.splice(idx, 1)
        setCurrentTags(updatedTags)
    }

    const handleOnChangeTag = (event: ChangeEvent<HTMLInputElement>, idx: number) => {
        const { name, value } = event.currentTarget
        setCurrentTags(currentTags.map((tag, tagIdx) => tagIdx === idx ? { ...tag, [name]: value } : tag))
    }

    const handleOnChangeReadOnly = (idx: number) => {
        setCurrentTags(currentTags.map((tag, tagIdx) => tagIdx === idx ? { ...tag, readOnly: (tag.readOnly === undefined) ? true : !tag.readOnly } : tag))
    }

    const handleOnChangeVisible = (idx: number) => {
        setCurrentTags(currentTags.map((tag, tagIdx) => tagIdx === idx ? { ...tag, visible: (tag.visible === undefined) ? false : !tag.visible } : tag))
    }

    /** Immutable update of one tag through a pure function (used by the constraint fields). */
    const updateTag = (idx: number, update: (tag: ITag) => ITag) => {
        setCurrentTags(currentTags.map((tag, tagIdx) => tagIdx === idx ? update(tag) : tag))
    }

    /** Switching the value type drops the fields of the other type, so no stale constraints are persisted. */
    const handleOnChangeValueType = (idx: number, valueType: TagValueType) => {
        updateTag(idx, (tag) => {
            const { min, max, valueStep, binaryOptions, ...rest } = tag
            return valueType === TagValueType.Binary
                ? { ...rest, valueType, binaryOptions: binaryOptions ?? [{ ...DEFAULT_BINARY_OPTIONS[0] }, { ...DEFAULT_BINARY_OPTIONS[1] }] }
                : { ...rest, valueType }
        })
    }

    const handleOnChangeNumericConstraint = (idx: number, field: 'min' | 'max' | 'valueStep', text: string) => {
        updateTag(idx, (tag) => {
            const { [field]: _removed, ...rest } = tag
            const value = inputTextToNumber(text)
            return value === undefined ? rest : { ...rest, [field]: value }
        })
    }

    const handleOnChangeBinaryOption = (idx: number, optionIdx: 0 | 1, field: 'value' | 'label', text: string) => {
        updateTag(idx, (tag) => {
            const current = tag.binaryOptions ?? DEFAULT_BINARY_OPTIONS
            const updatedOption: IBinaryOption = field === 'value'
                ? { ...current[optionIdx], value: text.trim() === '' ? NaN : Number(text) }
                : { value: current[optionIdx].value, ...(text === '' ? {} : { label: text }) }
            const options: [IBinaryOption, IBinaryOption] = optionIdx === 0 ? [updatedOption, current[1]] : [current[0], updatedOption]
            return { ...tag, binaryOptions: options }
        })
    }

    const valueTypeOptions = [
        { label: messages.valueTypeNumeric, value: TagValueType.Numeric },
        { label: messages.valueTypeBinary, value: TagValueType.Binary }
    ]

    /** Value type and constraints of a tag (time series models only). Invalid input stays visible with its error. */
    const constraintsRows = (tag: ITag, idx: number) => {
        const isBinary = tag.valueType === TagValueType.Binary
        const isMissingNumber = (v: number | undefined) => v !== undefined && !Number.isFinite(v)
        const minMaxInvalid = !isBinary && Number.isFinite(tag.min) && Number.isFinite(tag.max) && (tag.min as number) >= (tag.max as number)
        const stepInvalid = !isBinary && tag.valueStep !== undefined && (!Number.isFinite(tag.valueStep) || tag.valueStep <= 0)
        const options = tag.binaryOptions ?? DEFAULT_BINARY_OPTIONS
        const valuesEqual = isBinary && Number.isFinite(options[0].value) && options[0].value === options[1].value
        const numberError = (v: number | undefined) => isMissingNumber(v) ? messages.mustBeNumber : undefined

        return <>
            <InlineFieldRow style={{ width: '100%' }}>
                <InlineField label={messages.valueType} labelWidth={10} disabled={disabled}>
                    <RadioButtonGroup size='sm' options={valueTypeOptions} value={isBinary ? TagValueType.Binary : TagValueType.Numeric} disabled={disabled}
                        onChange={(v) => handleOnChangeValueType(idx, v)} />
                </InlineField>
            </InlineFieldRow>
            {!isBinary && <InlineFieldRow style={{ width: '100%' }}>
                <InlineField label={messages.tagMin} labelWidth={10} disabled={disabled} invalid={minMaxInvalid || isMissingNumber(tag.min)} error={minMaxInvalid ? messages.minGreaterOrEqualMax : numberError(tag.min)}>
                    <Input name='min' type='number' step='any' width={14} value={numberToInputText(tag.min)} disabled={disabled} onChange={(e: ChangeEvent<HTMLInputElement>) => handleOnChangeNumericConstraint(idx, 'min', e.currentTarget.value)} />
                </InlineField>
                <InlineField label={messages.tagMax} labelWidth={10} disabled={disabled} invalid={minMaxInvalid || isMissingNumber(tag.max)} error={numberError(tag.max)}>
                    <Input name='max' type='number' step='any' width={14} value={numberToInputText(tag.max)} disabled={disabled} onChange={(e: ChangeEvent<HTMLInputElement>) => handleOnChangeNumericConstraint(idx, 'max', e.currentTarget.value)} />
                </InlineField>
                <InlineField label={messages.tagValueStep} labelWidth={10} disabled={disabled} invalid={stepInvalid} error={isMissingNumber(tag.valueStep) ? messages.mustBeNumber : messages.valueStepMustBePositive}>
                    <Input name='valueStep' type='number' step='any' width={14} value={numberToInputText(tag.valueStep)} disabled={disabled} onChange={(e: ChangeEvent<HTMLInputElement>) => handleOnChangeNumericConstraint(idx, 'valueStep', e.currentTarget.value)} />
                </InlineField>
            </InlineFieldRow>}
            {isBinary && ([0, 1] as const).map((optionIdx) => {
                const option = options[optionIdx]
                const valueInvalid = !Number.isFinite(option.value) || valuesEqual
                return <InlineFieldRow key={optionIdx} style={{ width: '100%' }}>
                    <InlineField label={optionIdx === 0 ? messages.binaryValueA : messages.binaryValueB} labelWidth={10} disabled={disabled} invalid={valueInvalid}
                        error={!Number.isFinite(option.value) ? messages.mustBeNumber : messages.binaryValuesMustDiffer}>
                        <Input type='number' step='any' width={14} value={numberToInputText(option.value)} disabled={disabled} onChange={(e: ChangeEvent<HTMLInputElement>) => handleOnChangeBinaryOption(idx, optionIdx, 'value', e.currentTarget.value)} />
                    </InlineField>
                    <InlineField label={optionIdx === 0 ? messages.binaryLabelA : messages.binaryLabelB} labelWidth={10} grow disabled={disabled}>
                        <Input value={option.label ?? ''} disabled={disabled} onChange={(e: ChangeEvent<HTMLInputElement>) => handleOnChangeBinaryOption(idx, optionIdx, 'label', e.currentTarget.value)} />
                    </InlineField>
                </InlineFieldRow>
            })}
        </>
    }

    const handleOnClickAddTag = () => {
        const updated = [...currentTags, Object.assign({}, TagDefault)]
        setCurrentTags(updated)
    }

    useEffect(() => {
        //console.log("AAA")
        //console.log(currentTags)
    }, [currentTags])

    const tagsForm = <div>
        <Form id="tagsForm" onSubmit={handleOnClickAddTag} maxWidth="none">{({ register, errors, control }: FormAPI<any>) => {
            return (<div>
                {isTimeSeries && <Alert severity='info' title={messages.constraintsTimeSeriesOnly} />}
                {currentTags.map((tag: ITag, idx: number) => {
                    return <div style={{ width: '100%', display: 'flex' }}>
                        <b style={{ width: '20px', height: '30px', display: 'flex', alignItems: 'center' }}>{idx + 1}</b>
                        <div className='verticalDiv' style={{ width: '100%' }}>
                            <InlineFieldRow style={{ width: '100%' }}>
                                <InlineField label="ID" labelWidth={10} grow required disabled={disabled}>
                                    <Input name='id' value={tag.id} required disabled={disabled} onChange={(e: ChangeEvent<HTMLInputElement>) => handleOnChangeTag(e, idx)} />
                                </InlineField>
                                <InlineField label="Category" labelWidth={10} disabled={disabled}>
                                    <Input name='category' value={tag.category} disabled={disabled} width={20} onChange={(e: ChangeEvent<HTMLInputElement>) => handleOnChangeTag(e, idx)} />
                                </InlineField>
                            </InlineFieldRow>
                            <InlineFieldRow style={{ width: '100%' }}>
                                <InlineField label={messages.tagName} labelWidth={10} grow disabled={disabled}>
                                    <Input name='name' value={tag.name} disabled={disabled} onChange={(e: ChangeEvent<HTMLInputElement>) => handleOnChangeTag(e, idx)} />
                                </InlineField>
                                <InlineField label="Priority" labelWidth={10} disabled={disabled}>
                                    <Input name='priority' value={tag.priority} type='number' width={20} disabled={disabled} onChange={(e: ChangeEvent<HTMLInputElement>) => handleOnChangeTag(e, idx)} />
                                </InlineField>
                            </InlineFieldRow>
                            <InlineFieldRow style={{ width: '100%' }}>
                                <InlineField label={messages.tagDescription} labelWidth={10} grow disabled={disabled}>
                                    <Input name='description' value={tag.description} disabled={disabled} onChange={(e: ChangeEvent<HTMLInputElement>) => handleOnChangeTag(e, idx)} />
                                </InlineField>
                            </InlineFieldRow>
                            {isTimeSeries && constraintsRows(tag, idx)}
                            <InlineFieldRow style={{ width: '100%', marginBottom: '10px' }}>
                            <InlineField label="Read only" labelWidth={10} disabled={disabled}>
                                    <InlineSwitch disabled={disabled} value={tag.readOnly} onChange={() => handleOnChangeReadOnly(idx)} />
                                </InlineField>
                                <InlineField label="Visible" labelWidth={10} disabled={disabled}>
                                    <InlineSwitch disabled={disabled} value={tag.visible === undefined ? true : tag.visible} onChange={() => handleOnChangeVisible(idx)} />
                                </InlineField>
                            </InlineFieldRow>
                        </div>
                        <div style={{ height: '30px', display: 'flex', alignItems: 'center', zIndex: 1 }}>
                            <DeleteButton
                                disabled={disabled}
                                onConfirm={() => {
                                    handleOnConfirmDeleteTag(idx)
                                }}
                            />
                        </div>
                    </div>
                })}
            </div>)
        }}
        </Form>
        <Button type="submit" icon='plus' form="tagsForm" variant='secondary' disabled={disabled}>Add tag</Button>
    </div>

    const tagsJson = <CodeEditor
        language='JSON'
        value={JSON.stringify(currentTags, undefined, 4)}
        height={200}
        onBlur={(c) => {
            // Legacy lists (description used as name) can be pasted; they are converted to the current format
            try {
                const parsed = JSON.parse(c)
                if (!Array.isArray(parsed)) {
                    throw new Error('The tags JSON must be a list')
                }
                setCurrentTags(migrateTags(parsed))
            } catch (error) {
                log.warn('[TagsForm] Invalid tags JSON, keeping the previous tags', error)
            }
        }}
        showLineNumbers={true}
        showMiniMap={false}
        readOnly={disabled}
        monacoOptions={{ formatOnPaste: true, formatOnType: true }}
    />

    return (
        <div>
            <HorizontalGroup justify='flex-end'>
                <InlineSwitch
                    label={((isTagsForm) ? "Form" : "JSON") + " mode"}
                    showLabel
                    value={isTagsForm}
                    onChange={() => setIsTagsForm(!isTagsForm)}
                    transparent
                    style={{ marginBottom: '10px' }}
                />
            </HorizontalGroup>
            {(isTagsForm) ? tagsForm : tagsJson}
        </div>
    )
} 
