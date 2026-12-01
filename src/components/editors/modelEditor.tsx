import React, { useRef } from 'react'
import { AppEvents, GrafanaTheme2, StandardEditorProps } from "@grafana/data";
import { getAppEvents, getTemplateSrv } from '@grafana/runtime';
import { IModel, IModelImportIssue, ModelImportErrorCode, ModelImportIssueType } from 'utils/types';
import { Alert, Button, Collapse, Icon, IconButton, useStyles2 } from '@grafana/ui';
import { ModelForm } from './modelForm';
import { ModelDefault } from 'utils/default';
import { Mode } from 'utils/constants';
import { css } from '@emotion/css';
import log from 'utils/logger';
import { dataFrameToOptions, getMessagesByLanguage } from 'utils/utils';
import { getInfinityDatasourceOptions, getOptionsVariable } from 'utils/datasources/grafana';
import { ModelImportError, parseModelImportFile, prepareImportedModel } from 'utils/datasources/modelTransfer';
import { IEditors } from 'utils/localization/scheme';


interface Props extends StandardEditorProps<IModel[]> { }

const getStyles = (theme: GrafanaTheme2) => ({
    container: css({
        marginRight: '15px',
    }),
    row: css({
        display: 'flex',
        alignItems: 'flex-start',
        gap: '4px',
    }),
    buttonContainer: css({
        display: 'flex',
        flexDirection: 'column',
        paddingTop: '4px',
        gap: '2px',
    }),
    collapseWrapper: css({
        flex: 1,
        minWidth: 0,
    }),
    inactiveRow: css({
        opacity: 0.5, // Hace que todo el bloque se vea "apagado"
        transition: 'opacity 0.2s ease-in-out',
        '&:hover': {
            opacity: 0.8, // Un pequeño detalle UX: recupera un poco de opacidad al pasar el ratón
        }
    }),
    inactiveLabel: css({
        '& > span': {
            color: theme.colors.text.disabled
        }
    }),
    labelContainer: css({
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        height: '100%',
        width: '100%'
    }),
    modelId: css({
        color: theme.colors.text.secondary,
        fontSize: theme.typography.size.sm,
        fontWeight: theme.typography.fontWeightRegular,
        marginTop: '1.5px'
    }),
    inactiveBadge: css({
        fontSize: theme.typography.size.xs,
        color: theme.colors.text.secondary,
        backgroundColor: theme.colors.background.secondary,
        padding: '1px 6px',
        borderRadius: '2px',
        textTransform: 'uppercase',
        border: `1px solid ${theme.colors.border.weak}`,
        marginLeft: 'auto',
        marginRight: '8px'
    }),
    addModel: css({
        marginTop: theme.spacing(2),
    }),
    addButtonLabel: css({
        display: 'flex',
        alignItems: 'center',
        gap: theme.spacing(1),
    }),
    importRow: css({
        display: 'flex',
        justifyContent: 'flex-end',
        marginBottom: theme.spacing(1),
    }),
    hiddenInput: css({
        display: 'none',
    })
})

/**
 * Names the references that were cleared on import (e.g. "query 'A', dashboard variable 'tags'"), so the help text
 * says exactly what has to be selected again. Returns an empty string when nothing was cleared.
 */
const getClearedReferencesText = (issues: IModelImportIssue[], messages: IEditors): string => {
    const labelByType: Partial<Record<ModelImportIssueType, string>> = {
        [ModelImportIssueType.QueryNotFound]: messages.importRefQuery,
        [ModelImportIssueType.QueryRangeNotFound]: messages.importRefQueryRange,
        [ModelImportIssueType.ExtraInfoNotFound]: messages.importRefExtraInfo,
        [ModelImportIssueType.DatasourceNotFound]: messages.importRefDatasource,
        [ModelImportIssueType.VariableNotFound]: messages.importRefVariable
    }
    return issues
        .filter((issue) => labelByType[issue.type] !== undefined)
        .map((issue) => `${labelByType[issue.type]} '${issue.value}'`)
        .join(', ')
}

/** Localized message of an import issue; the offending value is appended, as the other editor messages do. */
const getImportIssueMessage = (issue: IModelImportIssue, messages: IEditors): string => {
    const byType: Record<ModelImportIssueType, string> = {
        [ModelImportIssueType.QueryNotFound]: messages.importIssueQueryNotFound,
        [ModelImportIssueType.QueryRangeNotFound]: messages.importIssueQueryRangeNotFound,
        [ModelImportIssueType.ExtraInfoNotFound]: messages.importIssueExtraInfoNotFound,
        [ModelImportIssueType.DatasourceNotFound]: messages.importIssueDatasourceNotFound,
        [ModelImportIssueType.VariableNotFound]: messages.importIssueVariableNotFound,
        [ModelImportIssueType.FormatEmbedded]: messages.importIssueFormatEmbedded,
        [ModelImportIssueType.ExtraCalcEmbedded]: messages.importIssueExtraCalcEmbedded,
        [ModelImportIssueType.IdAlreadyExists]: messages.importIssueIdAlreadyExists,
        [ModelImportIssueType.CredentialsRemoved]: messages.importIssueCredentialsRemoved
    }
    return byType[issue.type] + issue.value
}

const getImportErrorMessage = (error: unknown, messages: IEditors): string => {
    if (error instanceof ModelImportError) {
        switch (error.code) {
            case ModelImportErrorCode.InvalidJson:
                return messages.importModelInvalidJson
            case ModelImportErrorCode.UnsupportedVersion:
                return messages.importModelUnsupportedVersion + error.detail
            default:
                return messages.importModelInvalidStructure
        }
    }
    return messages.importModelInvalidStructure
}

const publishToast = (type: string, message: string) => {
    getAppEvents().publish({ type, payload: [message] })
}

export const ModelEditor: React.FC<Props> = ({ value: elements, onChange, context }) => {

    if (!elements || !elements.length) {
        elements = [];
    }

    const styles = useStyles2(getStyles)
    const messages = getMessagesByLanguage(context.options.language)._editors
    const fileInputRef = useRef<HTMLInputElement>(null)
    const [openIndexes, setOpenIndexes] = React.useState<number[]>([]);
    const [isAddOpen, setIsAddOpen] = React.useState(false)
    // The create form is remounted (key) every time its initial model changes so no state of a previous import leaks into it
    const [modelToCreate, setModelToCreate] = React.useState<IModel>(ModelDefault)
    const [importIssues, setImportIssues] = React.useState<IModelImportIssue[]>([])
    // Unsaved content of the create form: restored when "Add new model" is reopened (Collapse unmounts its content)
    // and used to re-check the "ID already exists" issue as soon as the ID is changed
    const [createDraft, setCreateDraft] = React.useState<IModel>(ModelDefault)
    const [createFormKey, setCreateFormKey] = React.useState(0)
    const isAnyOpen = openIndexes.length > 0;

    const addElement = (newModel: IModel) => {
        const updated = [...elements, newModel]
        onChange(updated)
    }

    const updateElement = (idx: number, modelUpdated: IModel) => {
        const updated = [...elements]
        updated[idx] = modelUpdated
        onChange(updated)
    }

    const deleteElement = (idx: number) => {
        setOpenIndexes(prev =>
            prev
                .filter(i => i !== idx)
                .map(i => (i > idx ? i - 1 : i))
        );

        const updated = [...elements]
        updated.splice(idx, 1)
        onChange(updated)
    }

    const moveElement = (idx: number, direction: 'up' | 'down') => {
        const newIdx = direction === 'up' ? idx - 1 : idx + 1;
        if (newIdx < 0 || newIdx >= elements.length) {
            return;
        }

        const updated = [...elements];
        [updated[idx], updated[newIdx]] = [updated[newIdx], updated[idx]];
        onChange(updated);
    }

    const handleCreateModel = (newModel: IModel) => {
        addElement(newModel)
        setModelToCreate(ModelDefault)
        setCreateDraft(ModelDefault)
        setImportIssues([])
        setCreateFormKey(prev => prev + 1)
    }

    const handleImportFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const input = event.currentTarget
        const file = input.files?.[0]
        if (!file) {
            return
        }
        try {
            const importedModel = parseModelImportFile(await file.text())
            const { model: preparedModel, issues } = prepareImportedModel(importedModel, {
                queryIds: dataFrameToOptions(context.data).map(option => option.value),
                infinityDatasourceUids: getInfinityDatasourceOptions().map(option => option.value ?? ''),
                variables: getOptionsVariable(getTemplateSrv()).map(option => option.value),
                formats: context.options.formats ?? [],
                extraCalcs: context.options.extraCalcs ?? [],
                existingModelIds: elements.map(m => m.id)
            })
            setModelToCreate(preparedModel)
            setCreateDraft(preparedModel)
            setImportIssues(issues)
            setCreateFormKey(prev => prev + 1)
            setIsAddOpen(true)
            publishToast(AppEvents.alertSuccess.name, messages.importModelSuccess)
        } catch (error) {
            log.error('[handleImportFile] Model import failed', error)
            publishToast(AppEvents.alertError.name, getImportErrorMessage(error, messages))
        } finally {
            // Reset so selecting the same file again triggers a new change event
            input.value = ''
        }
    }


    const listModels = elements.map((element: IModel, idx: number) => {
        const isInactive = element.active === false;

        const customLabel = (
            <div className={`${styles.labelContainer} ${isInactive ? styles.inactiveLabel : ''}`}>
                {element.name && <span>{element.name}</span>}
                <span className={styles.modelId}>{element.id}</span>

                {isInactive && (
                    <span className={styles.inactiveBadge}>{messages.hidden}</span>
                )}
            </div>
        );

        return (
            <div className={`${styles.row}`}>
                <div className={styles.buttonContainer}>
                    <IconButton
                        name="arrow-up"
                        size="sm"
                        tooltip={messages.moveUp}
                        disabled={idx === 0 || isAnyOpen}
                        onClick={() => moveElement(idx, 'up')}
                    />
                    <IconButton
                        name="arrow-down"
                        size="sm"
                        tooltip={messages.moveDown}
                        disabled={idx === elements.length - 1 || isAnyOpen}
                        onClick={() => moveElement(idx, 'down')}
                    />
                </div>
                <div className={`${styles.collapseWrapper}`}>
                    <Collapse label={customLabel} 
                    isOpen={openIndexes.includes(idx)}
                    onToggle={() => {
                        setOpenIndexes(prev =>
                            prev.includes(idx)
                                ? prev.filter(i => i !== idx) // cerrar
                                : [...prev, idx] // abrir
                        );
                    }}>
                        <ModelForm model={element}
                            mode={Mode.EDIT}
                            updateFunction={(m: IModel) => updateElement(idx, m)}
                            deleteFunction={() => deleteElement(idx)}
                            context={context}
                            addElement={addElement} />
                    </Collapse>
                </div>
            </div>
        );
    })

    // The ID collision is re-evaluated live against the ID typed in the form; the other issues stay until dismissed
    const isCreateIdTaken = elements.some((model) => model.id === createDraft.id)

    const handleToggleAdd = () => {
        if (!isAddOpen) {
            // The form is mounted again on open: start it from the draft so the previous edits are not lost
            setModelToCreate(createDraft)
        }
        setIsAddOpen(!isAddOpen)
    }
    const visibleImportIssues = importIssues.filter((issue) => issue.type !== ModelImportIssueType.IdAlreadyExists || isCreateIdTaken)
    const clearedReferencesText = getClearedReferencesText(visibleImportIssues, messages)

    const addLabel = (
        <div className={styles.addButtonLabel}>
            <Icon name="plus" />
            <span>{messages.addNewModel}</span>
        </div>
    );

    return (<div className={styles.container}>
        <Collapse label={addLabel} collapsible isOpen={isAddOpen} onToggle={handleToggleAdd} className={styles.addModel}>
            <div className={styles.importRow}>
                <Button variant='secondary' icon='upload' tooltip={messages.importModelTooltip} onClick={() => fileInputRef.current?.click()}>
                    {messages.importModel}
                </Button>
                <input ref={fileInputRef} type="file" accept=".json,application/json" className={styles.hiddenInput} onChange={handleImportFile} />
            </div>
            {visibleImportIssues.length > 0 && (
                <Alert title={messages.importIssuesTitle} severity='warning' onRemove={() => setImportIssues([])}>
                    {clearedReferencesText !== '' && (
                        <p>{messages.importIssuesHelp}{clearedReferencesText}. {messages.importIssuesHelpSelect}</p>
                    )}
                    <ul>
                        {visibleImportIssues.map((issue, idx) => <li key={`${issue.type}-${issue.field}-${idx}`}>{getImportIssueMessage(issue, messages)}</li>)}
                    </ul>
                </Alert>
            )}
            <ModelForm key={createFormKey} model={modelToCreate} updateFunction={handleCreateModel} mode={Mode.CREATE} context={context} onDraftChange={setCreateDraft} />
        </Collapse>
        {listModels}
    </div>)
}
