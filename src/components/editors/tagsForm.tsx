import { Button, CodeEditor, Form, HorizontalGroup, InlineSwitch, FormAPI, InlineFieldRow, InlineField, Input, DeleteButton } from '@grafana/ui'
import React, { ChangeEvent, useEffect, useState } from 'react'
import { TagDefault } from 'utils/default'
import { ITag } from 'utils/types'
import { IEditors } from 'utils/localization/scheme'
import { migrateTags } from 'utils/utils'
import log from 'utils/logger'

interface Props {
    currentTags: ITag[]
    setCurrentTags: any
    disabled: boolean
    /** Localized texts of the editors (labels of the name and description fields) */
    messages: IEditors
}

export const TagsForm = ({ currentTags, setCurrentTags, disabled = false, messages }: Props) => {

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
