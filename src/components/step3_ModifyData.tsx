import { AppEvents, SelectableValue } from '@grafana/data';
import { Alert, Checkbox, Field, HorizontalGroup, Icon, Input, Select, CustomScrollbar, useTheme2, ToolbarButton, ButtonGroup, InlineField, InlineSwitch, Button, Tooltip } from '@grafana/ui';
import React, { useContext, useState, useEffect, useMemo, ChangeEvent } from 'react';
import { Context, defaultIfUndefined, collectionsToSelect, groupBy, deepCopy, futureDate, migrateTags, constrainTagValue, findConstraintViolations, getBinaryOptions, getTagLabel, getTagValueLabel, hasNumericConstraints, isBinaryTag, getEffectiveValueStep } from '../utils/utils'
import { getIntervalVariations, getValuesFromInterval, newDataToObject } from 'utils/datasources/predictions';
import { ICategory, IModel, ISelect, ITag, IInterval, IDataCollection, IData, Colors, IntervalColors, IntervalTypeEnum } from '../utils/types'
import { Steps } from 'utils/constants';
import { TagHeader } from './tagHeader';
import { CollectionDefault, IntervalDefault } from 'utils/default';
import { getAppEvents, locationService } from '@grafana/runtime';
import { saveVariableValue } from 'utils/datasources/grafana';
import log from 'utils/logger';
//import { Scrollbars } from 'react-custom-scrollbars-2'

interface Props {
    model?: IModel,
    collections?: IDataCollection[],
    currentCollIdx?: number,
    setCurrentCollIdx: React.Dispatch<React.SetStateAction<number | undefined>>,
    deleteCollection: any,
    updateCollection: any
}

/** Width (grid units) of the new value field, the same for numeric inputs and binary selects. */
const NEW_VALUE_FIELD_WIDTH = 14

export const ModifyData: React.FC<Props> = ({ model, collections, deleteCollection, updateCollection, currentCollIdx, setCurrentCollIdx }) => {

    const theme = useTheme2()
    const context = useContext(Context)
    const msgs = context.messages._panel._step3

    const idSelectors = "idSelectors"


    // UseState hook
    // -------------------------------------------------------------------------------------------------------------

    const [selectCollection, setSelectCollection] = useState<SelectableValue<number>>()
    const [collectionsOptions, setcollectionsOptions] = useState<ISelect[]>([])

    //    const [searchValue, setSearchValue] = useState<SelectableValue<string>>()
    const [searchInputValue, setSearchInputValue] = useState<string>("")

    const [tags, setTags] = useState<ITag[]>([])
    const [filteredTags, setFilteredTags] = useState<ITag[]>([])
    //    const [tagsSearch, setTagsSearch] = useState<ISelect[]>([])

    const [interval, setInterval] = useState<IInterval>(IntervalDefault)
    const [hasInterval, setHasInterval] = useState<boolean>(false)

    const [showCategories, setShowCategories] = useState(true)
    const [divHeight, setDivHeight] = useState(context.height - 190)

    // Auxiliar
    // -------------------------------------------------------------------------------------------------------------

    const disabled = (context.actualStep) ? context.actualStep !== Steps.step_3 : true
    const disabled_collections = (context.actualStep) ? context.actualStep < Steps.step_3 : true

    //const NUMERIC_REGEXP = /[-]{0,1}[\d]*[.]{0,1}[\d]+/g;

    const intervalColors: IntervalColors = {
        DISABLED: {
            bg: theme.colors.secondary.main,
            text: theme.colors.secondary.contrastText
        },
        UNREADY: {
            bg: theme.colors.error.main,
            text: theme.colors.error.contrastText
        },
        READY: {
            bg: theme.colors.success.main,
            text: theme.colors.success.contrastText
        }
    }

    const getColor = (attr: String) => {
        const key = attr as keyof Colors
        return (disabled) ? intervalColors.DISABLED[key] : (hasInterval) ? intervalColors.READY[key] : intervalColors.UNREADY[key]
    }

    const compareTagsByPriority = (a: ITag, b: ITag): number => { //Descending
        const ap = (a.priority) ? Number(a.priority) : undefined
        const bp = (b.priority) ? Number(b.priority) : undefined

        let res = 1
        if (ap === bp) {
            res = 0 //Importante igual debil
        } else if (ap !== undefined && bp === undefined) {
            res = -1
        } else if (ap !== undefined && bp !== undefined) {
            res = (ap < bp) ? 1 : -1
        }

        return res
    }

    const updateFilteredTags = () => {
        const visibleTags = tags.filter(t => t.visible !== false)
        
        if (searchInputValue) {
            setFilteredTags(visibleTags.filter(t => !searchInputValue
                || t.id.toLowerCase().includes(searchInputValue.toLowerCase())
                || t.name && t.name.toLowerCase().includes(searchInputValue.toLowerCase())))
        } else {
            setFilteredTags(visibleTags)
        }
    }

    // OnChange event
    // -------------------------------------------------------------------------------------------------------------

    const handleOnChangeInterval = (event: ChangeEvent<HTMLInputElement>) => {
        const name = event.currentTarget.name
        let value: any = event.target.value
        value = (value === '') ? undefined : Number(value)

        log.debug("[Modify data] Interval change:", { name, value });

        setInterval({
            ...interval,
            [name]: (value !== undefined && name === 'steps') ? Math.abs(value) : value
        })
    }

    const handleOnChangeSearch = (event: ChangeEvent<HTMLInputElement>) => {
        setSearchInputValue(event.target.value)
    }

    /** Immutable update of the data of one tag in the current collection (the entry is created when it does not exist). */
    const updateTagData = (tagId: string, update: (d: IData) => IData, warnMessage: string) => {
        if (currentCollIdx !== undefined && collections && currentCollIdx < collections.length) {
            const currentData = collections[currentCollIdx].data
            const dataIndex = currentData.findIndex((d: IData) => d.id === tagId)
            const updatedCollectionData = (dataIndex >= 0)
                ? currentData.map((d: IData, i: number) => (i === dataIndex) ? update(d) : d)
                : [...currentData, update({ id: tagId })]
            updateCollection({
                ...collections[currentCollIdx],
                data: updatedCollectionData
            })
        } else {
            log.warn(warnMessage);
        }
    }

    /** Sets the new value of a tag; `undefined` or an empty text removes it (no change for that tag). */
    const setTagNewValue = (tagId: string, value: string | undefined) => {
        updateTagData(tagId, (d: IData) => {
            const { new_value, ...rest } = d
            return (value === undefined || value === '') ? rest : { ...rest, new_value: value }
        }, "[Modify data] Skipped tag value change — invalid collection index.")
    }

    const handleOnChangeTagValue = (event: ChangeEvent<HTMLInputElement>) => {
        setTagNewValue(event.currentTarget.name, event.target.value)
    }

    /** Typed values are forced into the limits of the tag when leaving the field. */
    const handleOnBlurTagValue = (tag: ITag, event: React.FocusEvent<HTMLInputElement>) => {
        const text = event.currentTarget.value
        if (text === '') return
        const value = Number(text)
        if (!Number.isFinite(value)) return
        const constrained = constrainTagValue(tag, value)
        if (constrained !== value) setTagNewValue(tag.id, String(constrained))
    }

    const handleOnChangePercentage = (event: ChangeEvent<HTMLInputElement>) => {
        updateTagData(event.currentTarget.name, (d: IData) => ({ ...d, set_percentage: !d.set_percentage }),
            "[Modify data] Skipped percentage toggle — invalid collection index.")
    }

    const handleOnClickDeleteCollection = () => {
        log.info("[Modify data] Deleting current collection...");

        if (collections === undefined || collections.length - 1 <= 0) {
            log.debug("[Modify data] No more collections left after deletion, resetting to step 2.");
            context.setActualStep(Steps.step_2)
            setSelectCollection(undefined)
            setcollectionsOptions([])
            if (model !== undefined) saveVariableValue(locationService, model.varTime, futureDate())
        }
        if (currentCollIdx !== undefined && collections && currentCollIdx < collections.length) {
            deleteCollection(collections[currentCollIdx].id)
            const appEvents = getAppEvents();
            appEvents.publish({
                type: AppEvents.alertSuccess.name,
                payload: [context.messages._panel._step3.alertCollectionDeleted]
            })
        } else {
            log.warn("[Modify data] Skipped delete — invalid collection index or missing data.");
        }
    }


    const handleOnChangeIntervalType = () => {
        const newType = (interval.type === IntervalTypeEnum.percentage) ? IntervalTypeEnum.units : IntervalTypeEnum.percentage
        setInterval({
            ...interval,
            type: newType
        })
    }

    // UseEffect hook
    // -------------------------------------------------------------------------------------------------------------

    useEffect(() => {
        if (model && model.tags) {
            log.debug("[Modify data] Model changed. Updating tags...");
            setTags(migrateTags(deepCopy(model.tags)))
        }
    }, [model])

    useEffect(() => {
        if (currentCollIdx !== undefined && collections && currentCollIdx < collections.length) {
            updateCollection({
                ...collections[currentCollIdx],
                interval: interval
            })
            const valid = interval.max !== undefined && interval.min !== undefined && interval.steps !== undefined && interval.min < interval.max
            setHasInterval(valid)
            
            log.debug("[Modify data] Interval updated:", { valid, interval });
        } else {
            setHasInterval(false)
        }
    }, [interval])

    useEffect(() => {
        updateFilteredTags()
    }, [tags, searchInputValue])

    useEffect(() => {
        const options: ISelect[] = collectionsToSelect((collections !== undefined) ? collections : [])
        setcollectionsOptions(options)
        log.trace("[Modify data] Collections list refreshed:", options.length);
    }, [collections])

    useEffect(() => {
        if (collectionsOptions.length > 0 && collections && currentCollIdx !== undefined && currentCollIdx < collections.length) {
            setSelectCollection(collectionsOptions[currentCollIdx])
            log.trace("[Modify data] selectCollection synced with currentCollIdx:", currentCollIdx);
        }
    }, [collectionsOptions])


    useEffect(() => {
    }, [currentCollIdx])

    useEffect(() => {
    }, [selectCollection?.value])

    useEffect(() => {
        if (selectCollection && selectCollection.value !== undefined && collections) {
            const currentCol = collections[selectCollection.value]
            if (selectCollection.value !== currentCollIdx) {
                setCurrentCollIdx(selectCollection.value)
                log.info("[Modify data] Selected collection changed");
            }
            if (interval.max !== currentCol.interval.max || interval.min !== currentCol.interval.min || interval.steps !== currentCol.interval.steps) {
                setInterval(collections[selectCollection.value].interval)
                log.debug("[Modify data] Interval synced from selected collection.");
            }
        } else {
            setCurrentCollIdx(undefined)
            setInterval(IntervalDefault)
            log.debug("[Modify data] No collection selected, reset interval.");
        }
    }, [selectCollection])

    useEffect(() => {
        const div = document.getElementById(idSelectors)
        if (div) setDivHeight(context.height - div.offsetHeight - 21)
    }, [context.height, context.width])


    /** Text of the allowed values of a numeric tag ("0 – 100"); empty when it has no min nor max. */
    const getAllowedRange = (tag: ITag): string => {
        const hasMin = Number.isFinite(tag.min), hasMax = Number.isFinite(tag.max)
        if (!hasMin && !hasMax) return ''
        return `${hasMin ? tag.min : '-∞'} – ${hasMax ? tag.max : '∞'}`
    }

    // Tags whose interval points would be clamped, snapped or merged by their limits (same base values as the prediction)
    const intervalAdjustments = useMemo(() => {
        const col = (currentCollIdx !== undefined && collections && currentCollIdx < collections.length) ? collections[currentCollIdx] : undefined
        if (!col || !hasInterval) return []
        const hasNewValues = col.data.some((d: IData) => d.new_value !== undefined && d.new_value.trim() !== '')
        const newData = hasNewValues ? newDataToObject(col.data, hasInterval, model?.numberOfValues, tags) : undefined
        const points = getValuesFromInterval(col.interval)
        const adjustments: Array<{ tag: ITag, count: number }> = []
        for (const d of col.data.filter((x: IData) => x.set_percentage)) {
            const tag = tags.find((t) => t.id === d.id)
            if (!tag || !hasNumericConstraints(tag)) continue
            const baseValues = (newData) ? (newData[d.id] ?? []) : (d.raw_values ?? [])
            const { adjustedCount } = getIntervalVariations(tag, baseValues, points, col.interval.type)
            if (adjustedCount > 0) adjustments.push({ tag, count: adjustedCount })
        }
        return adjustments
    }, [collections, currentCollIdx, hasInterval, tags, model?.numberOfValues])

    // HTML
    // -------------------------------------------------------------------------------------------------------------

    const tagField = (tag: ITag) => {
        const currentCol = (currentCollIdx !== undefined && collections && currentCollIdx < collections.length) ? collections[currentCollIdx] : CollectionDefault
        const findRes = currentCol.data.find((d) => d.id === tag.id)
        const data: IData = (findRes) ? findRes : { id: tag.id, set_percentage: false }
        const binaryOptions = getBinaryOptions(tag)
        const range = getAllowedRange(tag)
        // Imported values that do not fit the tag are kept, only warned
        const hasViolations = findConstraintViolations(tag, data.raw_values ?? []) > 0
        const defaultText = (data.default_value !== undefined && isBinaryTag(tag)) ? getTagValueLabel(tag, data.default_value) : defaultIfUndefined(data.default_value, "")
        const newValueDisabled = disabled || tag.readOnly || (hasInterval && data.set_percentage)

        const newValueField = (binaryOptions)
            ? <Select
                width={NEW_VALUE_FIELD_WIDTH}
                isClearable
                placeholder=''
                options={binaryOptions.map((o) => ({ value: o.value, label: getTagValueLabel(tag, o.value) }))}
                value={(data.new_value !== undefined && data.new_value !== '') ? Number(data.new_value) : null}
                disabled={newValueDisabled}
                onChange={(v) => setTagNewValue(tag.id, (v && v.value !== undefined) ? String(v.value) : undefined)} />
            : <Input name={tag.id} width={NEW_VALUE_FIELD_WIDTH} required={data.default_value === undefined} value={defaultIfUndefined(data.new_value, "")} disabled={newValueDisabled} type='number' lang='en'
                min={tag.min} max={tag.max} step={hasNumericConstraints(tag) ? (getEffectiveValueStep(tag) ?? 'any') : undefined}
                title={range ? msgs.allowedRange.replace('{range}', range) : undefined} placeholder={range}
                onChange={handleOnChangeTagValue} onBlur={(e) => handleOnBlurTagValue(tag, e)} />

        const intervalCheckbox = <Checkbox name={tag.id} value={!!data.set_percentage && !binaryOptions} disabled={!hasInterval || disabled || tag.readOnly || !!binaryOptions} onChange={handleOnChangePercentage} />

        return <div className='col-6 col-md-6 col-lg-6 col-xl-4'>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: theme.spacing(0.5) }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                    <TagHeader tag={tag} isMissingData={data.default_value === undefined && data.new_value === undefined && currentCollIdx !== undefined} />
                </div>
                {hasViolations && <Tooltip content={msgs.importedViolations} placement='top'>
                    <span><Icon name='exclamation-triangle' size='sm' color={theme.colors.warning.text} /></span>
                </Tooltip>}
            </div>
            <Field>
                <HorizontalGroup>
                    <Input width={8} value={defaultText} disabled type='text' />
                    {newValueField}
                    {binaryOptions
                        ? <Tooltip content={msgs.intervalNotForBinary} placement='top'><span>{intervalCheckbox}</span></Tooltip>
                        : intervalCheckbox}
                </HorizontalGroup>
            </Field>
        </div>
    }

    const getListTagsOnlyByPriority = () => {
        return <div style={{ marginRight: '15px', marginBottom: '20px' }}>
            <div className="row">
                {filteredTags.sort(compareTagsByPriority).map((item: ITag) => tagField(item))}
            </div>
        </div>
    }

    const getListTagsByCategory = () => {
        const categories: ICategory = groupBy(filteredTags, "category")
        return <div>
            {Object.entries(categories).map(([category, tagsCategory]) => {
                return <div style={{ marginRight: '15px', marginBottom: '20px' }}>
                    <p className='wrap category noSpaceBottom' title={category}>{category}</p>
                    <hr className='noSpaceTop' />
                    <div className="row">
                        {tagsCategory.sort(compareTagsByPriority).map((item: ITag) => tagField(item))}
                    </div>
                </div>
            })}
        </div>
    }

    return <div>
        <div id={idSelectors}>
            <div style={{ width: '100%', backgroundColor: theme.colors.background.secondary, padding: '10px', marginBottom: '10px' }}>
                <p style={{ color: theme.colors.text.primary, paddingBottom: '0px', marginBottom: '2px' }}>{msgs.currentCollection}</p>
                <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', width: '100%' }}>
                    <Select
                        options={collectionsOptions}
                        value={selectCollection}
                        onChange={(v) => setSelectCollection(v)}
                        prefix={<Icon name="file-alt" />}
                        disabled={disabled_collections}
                        allowCustomValue={false}
                        placeholder=''
                    />
                    <Button icon='trash-alt' variant='destructive' size='sm' style={{ marginLeft: '5px' }} disabled={disabled} title={msgs.tooltipDeleteCurrentCollection} onClick={handleOnClickDeleteCollection} />
                </div>
            </div>
            <div style={{ backgroundColor: theme.colors.background.secondary, padding: '10px', paddingBottom: '0px' }}>
                <div className="containerType" style={{ margin: '0px', padding: '0px', overflow: 'hidden' }}>
                    <div className='row'>
                        <div className='col-12 col-sm-4'>
                            <p style={{ color: theme.colors.text.secondary, paddingBottom: '0px', marginBottom: '2px' }}>{context.messages._panel.step} 3</p>
                            <h4>{msgs.modifyData}</h4>
                        </div>
                        <div className='col-12 col-sm-8'>
                            <div className='horizontalDiv' style={{ marginBottom: '15px', marginTop: '10px' }} title={msgs.tooltipInterval}>
                                <span style={{ marginRight: '10px', marginBottom: '3px', padding: '3px 5px', backgroundColor: getColor('bg'), color: getColor('text') }}>{msgs.interval}</span>
                                <Field label={msgs.min} className='textCenter noSpace' disabled={disabled}>
                                    <Input name="min" width={9} suffix={interval.type === IntervalTypeEnum.percentage ? "%" : ""}
                                        className='noSpace inputWithoutArrows' value={defaultIfUndefined(interval.min, "")} onChange={handleOnChangeInterval} type='number' disabled={disabled} />
                                </Field>
                                <span style={{ marginRight: '10px' }}></span>
                                <Field label={msgs.max} className='textCenter noSpace' disabled={disabled}>
                                    <Input name="max" width={9} suffix={interval.type === IntervalTypeEnum.percentage ? "%" : ""}
                                        className='noSpace inputWithoutArrows' value={defaultIfUndefined(interval.max, "")} onChange={handleOnChangeInterval} type='number' disabled={disabled} />
                                </Field>
                                <span style={{ marginRight: '10px' }}></span>
                                <Field label={msgs.steps} className='textCenter noSpace' disabled={disabled}>
                                    <Input name="steps" width={7} className='noSpace inputWithoutArrows' value={defaultIfUndefined(interval.steps, "")} onChange={handleOnChangeInterval} type='number' disabled={disabled} min={0} />
                                </Field>
                                <span style={{ marginRight: '10px' }}></span>
                                <Field label={msgs.type} className='textCenter noSpace' disabled={disabled}>
                                    <ButtonGroup>
                                        <ToolbarButton icon="percentage" iconOnly={true} tooltip={msgs.intervalTypeTooltipPercentage} disabled={disabled} onClick={handleOnChangeIntervalType}
                                            variant={interval.type === IntervalTypeEnum.percentage ? 'primary' : 'default'} />
                                        <ToolbarButton tooltip={msgs.intervalTypeTooltipUnits} disabled={disabled} onClick={handleOnChangeIntervalType}
                                            variant={interval.type === IntervalTypeEnum.units ? 'primary' : 'default'}>Abs.</ToolbarButton>
                                    </ButtonGroup>
                                </Field>
                            </div>
                            {intervalAdjustments.map(({ tag, count }) => <Alert key={tag.id} severity='warning' topSpacing={0}
                                title={msgs.intervalAdjusted.replace('{count}', String(count)).replace('{tag}', () => getTagLabel(tag)).replace('{range}', getAllowedRange(tag))} />)}
                        </div>
                    </div>
                </div>
                <Input
                    value={searchInputValue}
                    prefix={<Icon name="search" />}
                    placeholder={msgs.searchPlaceholder}
                    disabled={disabled}
                    onChange={handleOnChangeSearch}
                />
                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <InlineField label={msgs.showCategories} disabled={disabled} title={msgs.tooltipShowCategory} transparent={true}>
                        <InlineSwitch disabled={disabled} value={showCategories} onChange={() => setShowCategories(!showCategories)} transparent={true} />
                    </InlineField>
                </div>
            </div>
        </div>
        <div className='scroll' style={{ backgroundColor: theme.colors.background.secondary, padding: '10px', width: '100%', paddingTop: '0px', paddingBottom: '10px', height: divHeight, minHeight: '200px' }}>
            <div className='scroll' style={{ width: '100%', height: '100%' }}>
                <CustomScrollbar>
                    <form id='form_tags'>
                        {(showCategories) ? getListTagsByCategory() : getListTagsOnlyByPriority()}
                    </form>
                </CustomScrollbar>
            </div>
        </div>
    </div>
}
