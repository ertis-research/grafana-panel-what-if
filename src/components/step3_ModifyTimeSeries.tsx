import React, { useContext, useEffect, useMemo, useRef, useState } from 'react'
import type uPlot from 'uplot'
import { AppEvents, colorManipulator, DateTime, dateTime, dateTimeFormat, SelectableValue } from '@grafana/data'
import { getAppEvents, locationService } from '@grafana/runtime'
import { AxisPlacement, GraphDrawStyle, LineInterpolation, ScaleDirection, ScaleOrientation, VisibilityMode } from '@grafana/schema'
import { Alert, Badge, Button, ConfirmModal, CustomScrollbar, DateTimePicker, Field, Icon, IconButton, Input, Modal, RadioButtonGroup, Select, Tooltip, UPlotChart, UPlotConfigBuilder, useTheme2 } from '@grafana/ui'
import { Context, collectionsToSelect, constrainTagValue, findConstraintViolations, futureDate, getBinaryOptions, getEffectiveValueStep, getTagDescription, getTagLabel, getTagValueLabel, isBinaryTag, round } from 'utils/utils'
import { Calc, IData, IDataCollection, IModel, ISelect, ISeriesModifier, ITag, SeriesModifierOperation, SeriesPointState } from 'utils/types'
import { Steps } from 'utils/constants'
import { saveVariableValue } from 'utils/datasources/grafana'
import { appendSeriesModifier, countClampedPoints, countModifiedPoints, countTimestampsInRange, getEffectiveSeries, getModifiedSeries, getModifierSample, getPointStates, hasLineModifications, SeriesModifierError } from 'utils/datasources/timeSeries'
import log from 'utils/logger'
import { CHART_AREA_MIN_HEIGHT_PX, getChartAreaStyle, PANEL_SECTION_BOTTOM_GAP_PX, useElementSize, usePanelSectionSizing } from 'utils/useElementSize'
import { CHART_TIME_ZONE, ChartTooltip, formatChartTime, formatNumber, HoverEntry, LegendEntry, timeAxisConfig, useChartTooltip, useXZoom, ZoomControls } from 'components/timeSeriesChartCommon'

/** Distance (CSS px) between the mouse and a point to be able to grab it. */
const HIT_RADIUS_PX = 10
/** Radius (CSS px) of the marker drawn on modified points. */
const MODIFIED_MARKER_RADIUS_PX = 6
/** Prefix of the hidden Y scales used by the non-active lines. */
const HIDDEN_SCALE_PREFIX = 'hidden:'
const ACTIVE_SCALE = 'y'

interface Props {
    /** Selected time series model. */
    model?: IModel
    /** All the collections imported by the user. */
    collections?: IDataCollection[]
    /** Index of the collection being edited. */
    currentCollIdx?: number
    setCurrentCollIdx: React.Dispatch<React.SetStateAction<number | undefined>>
    deleteCollection: (id: string) => void
    updateCollection: (collection: IDataCollection) => void
}

/** Radius (CSS px) of the marker of points changed only by a modifier (smaller than the manual ones). */
const MODIFIER_MARKER_RADIUS_PX = 4

/** Unique id for a new modifier. */
const newModifierId = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

/** Value of a tag as shown to the user: the label of a binary option when it has one, otherwise the number. */
const formatTagValue = (tag: ITag | undefined, value: number): string =>
    getBinaryOptions(tag)?.some((o) => o.value === value) ? getTagValueLabel(tag, value) : formatNumber(value)

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** Finite min/max of a numeric tag (none when the tag is binary or the limits are contradictory). */
const getNumericLimits = (tag?: ITag): { min?: number, max?: number } => {
    if (!tag || isBinaryTag(tag)) return {}
    const min = isFiniteNumber(tag.min) ? tag.min : undefined
    const max = isFiniteNumber(tag.max) ? tag.max : undefined
    return (min !== undefined && max !== undefined && min > max) ? {} : { min, max }
}

/** Text of the allowed range of a tag: "0 – 100", "≥ 0", "≤ 100" (undefined without limits); `brackets` gives "[0, 100]". */
const formatLimitsRange = (tag: ITag | undefined, brackets = false): string | undefined => {
    const { min, max } = getNumericLimits(tag)
    if (min !== undefined && max !== undefined) return brackets ? `[${formatNumber(min)}, ${formatNumber(max)}]` : `${formatNumber(min)} – ${formatNumber(max)}`
    if (min !== undefined) return `≥ ${formatNumber(min)}`
    if (max !== undefined) return `≤ ${formatNumber(max)}`
    return undefined
}

/** Series shape of a tag: binary values are drawn as steps (the value holds until the next point). */
const getSeriesShape = (tag: ITag) => isBinaryTag(tag)
    ? { drawStyle: GraphDrawStyle.Line, lineInterpolation: LineInterpolation.StepAfter }
    : {}

/** Binary choices of the modifier dialog: set to the first value, set to the second one, or swap them. */
type BinaryModifierChoice = 'setA' | 'setB' | 'invert'

/** Symbol of a modifier, e.g. "×2", "−5", "+10%", "=3" ("=On" for a binary value with label). */
const formatModifierSymbol = (operation: SeriesModifierOperation, value: number, tag?: ITag): string => {
    switch (operation) {
        case Calc.sum: return `+${value}`
        case Calc.sub: return `−${value}`
        case Calc.mul: return `×${value}`
        case Calc.div: return `÷${value}`
        case 'percent': return `${value >= 0 ? '+' : ''}${value}%`
        case 'set': return `=${isBinaryTag(tag) ? formatTagValue(tag, value) : value}`
        case 'invert': return '⇄'
    }
}

/** What the modify area shows: the chart with draggable points or the list for precise editing. */
type ViewMode = 'chart' | 'list'

/** "+x%" / "-x%" of the new value respect to the original (empty when the original is 0). */
const formatPercentage = (original: number, value: number): string => {
    if (original === 0) return ''
    const pct = ((value - original) / Math.abs(original)) * 100
    return (pct >= 0 ? '+' : '') + round(pct, 1) + '%'
}

/**
 * Step 3 for time series models. Draws all the lines of the collection over a shared time axis; only the
 * active line can be edited, by dragging its points vertically (X never changes). The original series is kept
 * in `raw_values`; manual changes are stored in `new_values` (null = no override) and the operations applied over
 * time ranges in `modifiers`. The drawn series is the effective one (see `getEffectiveSeries`).
 */
export const ModifyTimeSeries: React.FC<Props> = ({ model, collections, currentCollIdx, setCurrentCollIdx, deleteCollection, updateCollection }) => {

    const theme = useTheme2()
    const context = useContext(Context)
    const msgs = context.messages._panel._step3
    const tsMsgs = context.messages._panel._timeSeries

    const disabled = (context.actualStep) ? context.actualStep !== Steps.step_3 : true
    const disabledCollections = (context.actualStep) ? context.actualStep < Steps.step_3 : true

    const [activeTagId, setActiveTagId] = useState<string | undefined>()
    // Values of the active line while the user is dragging (committed to the collection on mouse up)
    const [dragValues, setDragValues] = useState<{ tagId: string, idx: number, values: Array<number | null> } | null>(null)
    const chartTooltip = useChartTooltip()
    const [viewMode, setViewMode] = useState<ViewMode>('chart')
    // Reset awaiting the user confirmation
    const [pendingReset, setPendingReset] = useState<'line' | 'all' | null>(null)
    // Point chosen in "add point to modify" that has no value yet (it is not a modification until it differs from the original)
    const [pendingPointIdx, setPendingPointIdx] = useState<number | null>(null)
    // Point found with the list search that is already in the list: it is scrolled into view, focused and highlighted
    const [focusPointIdx, setFocusPointIdx] = useState<number | null>(null)
    const pointsListRef = useRef<HTMLDivElement>(null)

    useEffect(() => {
        if (focusPointIdx === null) return
        const row = pointsListRef.current?.querySelector<HTMLElement>(`[data-point-idx="${focusPointIdx}"]`)
        row?.scrollIntoView({ block: 'nearest' })
        row?.querySelector<HTMLInputElement>('input')?.focus()
        const timeout = setTimeout(() => setFocusPointIdx(null), 2000)
        return () => clearTimeout(timeout)
    }, [focusPointIdx])
    // Modifier dialog
    const [modifierOpen, setModifierOpen] = useState(false)
    const [modifierOperation, setModifierOperation] = useState<SeriesModifierOperation>(Calc.sum)
    const [modifierValueText, setModifierValueText] = useState('')
    const [modifierFromIdx, setModifierFromIdx] = useState(0)
    const [modifierToIdx, setModifierToIdx] = useState(0)
    // Range of the modifier: between two points of the series, or between two free dates (every point inside, ends included)
    const [modifierRangeMode, setModifierRangeMode] = useState<'points' | 'dates'>('dates')
    const [modifierFromDate, setModifierFromDate] = useState<DateTime>(() => dateTime())
    const [modifierToDate, setModifierToDate] = useState<DateTime>(() => dateTime())
    const [modifierError, setModifierError] = useState<string | undefined>()
    // Operation chosen in the dialog of a binary tag (numeric tags use `modifierOperation` and the value text)
    const [binaryChoice, setBinaryChoice] = useState<BinaryModifierChoice>('setA')
    // Wide layout: the card fills down to the panel bottom and the chart/list takes what is left (never below its minimum).
    // Stacked layout: natural card height with a fixed chart height. See `usePanelSectionSizing`.
    const sectionRef = useRef<HTMLDivElement>(null)
    const contentRef = useRef<HTMLDivElement>(null)
    const sizing = usePanelSectionSizing(sectionRef, PANEL_SECTION_BOTTOM_GAP_PX)
    const contentSize = useElementSize(contentRef)

    const collection = (collections && currentCollIdx !== undefined && currentCollIdx < collections.length) ? collections[currentCollIdx] : undefined
    const timestamps = collection?.timestamps
    const zoom = useXZoom(collection?.id)

    // Lines shown in the chart: visible model tags that have a series with as many points as timestamps
    const plotTags: Array<{ tag: ITag, data: IData, color: string }> = useMemo(() => {
        if (!model || !collection || !timestamps) return []
        const palette = theme.visualization.palette
        return model.tags
            .map((tag, order) => ({ tag, order }))
            .filter(({ tag }) => tag.visible !== false)
            .flatMap(({ tag, order }) => {
                const data = collection.data.find((d) => d.id === tag.id)
                if (!data || !data.raw_values || data.raw_values.length !== timestamps.length) return []
                return [{ tag, data, color: theme.visualization.getColorByName(palette[order % palette.length]) }]
            })
    }, [model, collection, timestamps, theme])

    const activeLine = plotTags.find((p) => p.tag.id === activeTagId) ?? plotTags[0]
    const activeBinaryOptions = getBinaryOptions(activeLine?.tag)

    // Only for display: lines are always identified by the tag id
    const activeLineLabel = activeLine ? getTagLabel(activeLine.tag) : ''
    // Imported values of the active line that do not fit its tag configuration: only warned, never altered
    const activeViolations = useMemo(
        () => activeLine ? findConstraintViolations(activeLine.tag, activeLine.data.raw_values ?? []) : 0,
        [activeLine])

    // Values of the active line as they are drawn (including the drag in progress)
    const activeValues: Array<number | null> = useMemo(() => {
        if (!activeLine) return []
        if (dragValues && dragValues.tagId === activeLine.tag.id) return dragValues.values
        return activeLine.data.raw_values?.map((_, i) => activeLine.data.new_values?.[i] ?? null) ?? []
    }, [activeLine, dragValues])

    const activeEffective: number[] = useMemo(
        () => (activeLine && timestamps) ? getEffectiveSeries(activeLine.data, timestamps, activeValues, activeLine.tag) : [],
        [activeLine, timestamps, activeValues])

    // Source of every point of the active line (original / manual change / modifier)
    const activeStates: SeriesPointState[] = useMemo(
        () => (activeLine && timestamps) ? getPointStates(activeLine.data, timestamps, activeValues, activeLine.tag) : [],
        [activeLine, timestamps, activeValues])

    // Active line with only its modifiers applied: a manual value equal to it is not an override
    const activeBase: number[] = useMemo(
        () => (activeLine && timestamps) ? getModifiedSeries(activeLine.data, timestamps, activeLine.tag) : [],
        [activeLine, timestamps])

    const canEdit = !disabled && !!activeLine && !activeLine.tag.readOnly

    // Latest values for the uPlot hooks (the config is not rebuilt on every change, so it reads them through a ref)
    const viewRef = useRef({
        values: [] as number[],
        modified: [] as Array<number | null>,
        states: [] as SeriesPointState[],
        base: [] as number[],
        canEdit: false,
        tag: undefined as ITag | undefined,
        limits: {} as { min?: number, max?: number },
        limitColor: '',
        markerColor: '',
        modifierMarkerColor: '',
        outlineColor: ''
    })
    viewRef.current = {
        values: activeEffective,
        modified: activeValues,
        states: activeStates,
        base: activeBase,
        canEdit,
        tag: activeLine?.tag,
        limits: getNumericLimits(activeLine?.tag),
        limitColor: theme.colors.text.secondary,
        markerColor: theme.colors.warning.main,
        modifierMarkerColor: theme.colors.info.main,
        outlineColor: theme.colors.text.primary
    }

    const latestRef = useRef({ collection, activeTagId: activeLine?.tag.id, updateCollection })
    latestRef.current = { collection, activeTagId: activeLine?.tag.id, updateCollection }

    // Y range of the active scale frozen while dragging so the axis does not move under the mouse
    const frozenRangeRef = useRef<[number, number] | null>(null)
    const dragCleanupRef = useRef<(() => void) | null>(null)

    // Collection data updates (always immutable)
    // -------------------------------------------------------------------------------------------------------------

    const commitLineValues = (tagId: string, values: Array<number | null>) => {
        const { collection: col, updateCollection: update } = latestRef.current
        if (!col) return
        const hasModifications = values.some((v) => v !== null)
        update({
            ...col,
            data: col.data.map((d) => d.id === tagId ? { ...d, new_values: hasModifications ? values : undefined } : d)
        })
        log.debug('[commitLineValues] Line updated:', { tagId, modified: values.filter((v) => v !== null).length })
    }

    /** Replaces the modifiers of a line (one immutable collection update). */
    const commitLineModifiers = (tagId: string, modifiers: ISeriesModifier[]) => {
        const { collection: col, updateCollection: update } = latestRef.current
        if (!col) return
        update({
            ...col,
            data: col.data.map((d) => d.id === tagId ? { ...d, modifiers: modifiers.length > 0 ? modifiers : undefined } : d)
        })
        log.debug('[commitLineModifiers] Modifiers updated:', { tagId, modifiers: modifiers.length })
    }

    /** Clears both the manual changes and the modifiers of the active line. */
    const resetLine = () => {
        if (!collection || !activeLine) return
        updateCollection({ ...collection, data: collection.data.map((d) => d.id === activeLine.tag.id ? { ...d, new_values: undefined, modifiers: undefined } : d) })
        log.info('[resetLine] Line reset:', activeLine.tag.id)
    }

    const resetAll = () => {
        if (!collection) return
        updateCollection({ ...collection, data: collection.data.map((d) => ({ ...d, new_values: undefined, modifiers: undefined })) })
        log.info('[resetAll] All modified points and modifiers reset.')
    }

    const confirmPendingReset = () => {
        if (pendingReset === 'line') resetLine()
        else if (pendingReset === 'all') resetAll()
        setPendingReset(null)
    }

    // Modifier (operation over a range of points of the active line)
    // -------------------------------------------------------------------------------------------------------------

    const openModifier = () => {
        setModifierOperation(Calc.sum)
        setBinaryChoice('setA')
        setModifierValueText('')
        setModifierFromIdx(0)
        setModifierToIdx(Math.max(0, (timestamps?.length ?? 1) - 1))
        setModifierRangeMode('dates')
        setModifierFromDate(dateTime(timestamps?.[0]))
        setModifierToDate(dateTime(timestamps?.[timestamps.length - 1]))
        setModifierError(undefined)
        setModifierOpen(true)
    }

    /** Operation and value of the modifier form: a binary tag maps its choice to 'set' to an option value or 'invert'. */
    const getModifierInput = (): { operation: SeriesModifierOperation, value: number } => {
        if (!activeBinaryOptions) return { operation: modifierOperation, value: Number(modifierValueText) }
        if (binaryChoice === 'invert') return { operation: 'invert', value: 0 }
        return { operation: 'set', value: activeBinaryOptions[binaryChoice === 'setA' ? 0 : 1].value }
    }

    /**
     * Range (epoch ms, both ends included) and number of series points the modifier form would affect.
     * Undefined while the form has no usable range (no timestamps, reversed range or, in dates mode, no points between the dates).
     */
    const getModifierRange = (): { fromTime: number, toTime: number, count: number } | undefined => {
        if (!timestamps || timestamps.length === 0) return undefined
        if (modifierRangeMode === 'points') {
            const fromTime = timestamps[modifierFromIdx]
            const toTime = timestamps[modifierToIdx]
            if (fromTime === undefined || toTime === undefined || modifierFromIdx > modifierToIdx) return undefined
            return { fromTime, toTime, count: modifierToIdx - modifierFromIdx + 1 }
        }
        const fromTime = modifierFromDate.valueOf()
        const toTime = modifierToDate.valueOf()
        if (!Number.isFinite(fromTime) || !Number.isFinite(toTime) || fromTime > toTime) return undefined
        const count = countTimestampsInRange(timestamps, fromTime, toTime)
        return count > 0 ? { fromTime, toTime, count } : undefined
    }

    /** Localized text of the validation errors caused by the tag constraints. */
    const getModifierErrorText = (err: SeriesModifierError): string => {
        switch (err.code) {
            case 'binaryOnlyAllowed': return tsMsgs.errorBinaryOnlyAllowed
            case 'valueOutOfRange': return tsMsgs.errorValueOutOfRange
            case 'invertRequiresBinary': return tsMsgs.errorInvertRequiresBinary
        }
    }

    /** Appends the modifier of the form to the active line; the dialog stays open to show the updated list. */
    const applyModifier = () => {
        const range = getModifierRange()
        if (!activeLine || !timestamps || !range) return
        try {
            const modifier: ISeriesModifier = {
                id: newModifierId(),
                ...getModifierInput(),
                fromTime: range.fromTime,
                toTime: range.toTime
            }
            commitLineModifiers(activeLine.tag.id, appendSeriesModifier(activeLine.data, timestamps, modifier, activeLine.tag))
            log.info('[applyModifier] Modifier added:', { line: activeLine.tag.id, operation: modifier.operation, from: modifier.fromTime, to: modifier.toTime })
            setModifierValueText('')
            setModifierError(undefined)
        } catch (err) {
            log.error('[applyModifier] Modifier failed:', err)
            setModifierError(tsMsgs.modifierFailed + (err instanceof SeriesModifierError ? getModifierErrorText(err) : err instanceof Error ? err.message : String(err)))
        }
    }

    const removeModifier = (modifierId: string) => {
        if (!activeLine) return
        commitLineModifiers(activeLine.tag.id, (activeLine.data.modifiers ?? []).filter((m) => m.id !== modifierId))
        log.info('[removeModifier] Modifier removed:', { line: activeLine.tag.id, modifierId })
    }

    const resetPoint = (idx: number) => {
        if (!activeLine) return
        const values = activeValues.map((v, i) => i === idx ? null : v)
        commitLineValues(activeLine.tag.id, values)
    }

    /** Sets the manual value of a point; null (or the value the modifiers already give) leaves no override. */
    const setPointValue = (idx: number, value: number | null) => {
        if (!activeLine || !activeLine.data.raw_values) return
        // Manual values must respect the tag (the domain does not constrain overrides)
        const constrained = value === null ? null : constrainTagValue(activeLine.tag, value)
        const values = activeValues.map((v, i) => i === idx ? (constrained === activeBase[idx] ? null : constrained) : v)
        commitLineValues(activeLine.tag.id, values)
    }

    const handleOnClickDeleteCollection = () => {
        log.info('[handleOnClickDeleteCollection] Deleting current collection...')
        if (collections === undefined || collections.length - 1 <= 0) {
            context.setActualStep(Steps.step_2)
            if (model !== undefined) saveVariableValue(locationService, model.varTime, futureDate())
        }
        if (collection) {
            deleteCollection(collection.id)
            getAppEvents().publish({ type: AppEvents.alertSuccess.name, payload: [msgs.alertCollectionDeleted] })
        }
    }

    // Chart
    // -------------------------------------------------------------------------------------------------------------

    const chartData: uPlot.AlignedData = useMemo(() => {
        if (!timestamps || !activeLine) return [[]]
        const lines: number[][] = plotTags.map((p) => p.tag.id === activeLine.tag.id ? activeEffective : getEffectiveSeries(p.data, timestamps, undefined, p.tag))
        // The original series of the active line is also drawn (dashed "ghost") to compare with the modified one
        return [timestamps.map((t) => t / 1000), ...lines, activeLine.data.raw_values ?? []]
    }, [timestamps, plotTags, activeLine, activeEffective])

    const activeTagKey = activeLine?.tag.id
    // Structure of the lines: ids and which ones are drawn as steps (binary)
    const plotSignature = plotTags.map((p) => p.tag.id + (isBinaryTag(p.tag) ? ':binary' : '')).join('|')
    // The scale and axis of the active line depend on its constraints
    const activeConstraintKey = JSON.stringify(activeLine ? [activeLine.tag.valueType, activeLine.tag.min, activeLine.tag.max, activeLine.tag.binaryOptions] : null)

    // The config is only rebuilt when the structure changes (lines, active line, theme, editability), not on every value change
    const config = useMemo(() => {
        if (!activeLine || !timestamps) return undefined
        const builder = new UPlotConfigBuilder(CHART_TIME_ZONE)

        builder.addScale({ scaleKey: 'x', isTime: true, orientation: ScaleOrientation.Horizontal, direction: ScaleDirection.Right, range: zoom.xRange })
        builder.addAxis({ scaleKey: 'x', isTime: true, placement: AxisPlacement.Bottom, theme, timeZone: CHART_TIME_ZONE, ...timeAxisConfig })

        builder.addScale({
            scaleKey: ACTIVE_SCALE,
            orientation: ScaleOrientation.Vertical,
            direction: ScaleDirection.Up,
            range: (_u, min, max) => {
                if (frozenRangeRef.current) return frozenRangeRef.current
                const binary = getBinaryOptions(viewRef.current.tag)
                if (binary) {
                    // Fixed range around the two values, with room to see (and drag to) both
                    const low = Math.min(binary[0].value, binary[1].value)
                    const high = Math.max(binary[0].value, binary[1].value)
                    const binaryPad = (high - low) * 0.25
                    return [low - binaryPad, high + binaryPad]
                }
                // The limits are part of the range, otherwise a drag (clamped to the frozen range) could never reach them
                const { min: limitMin, max: limitMax } = viewRef.current.limits
                const low = limitMin !== undefined ? Math.min(min, limitMin) : min
                const high = limitMax !== undefined ? Math.max(max, limitMax) : max
                const pad = (high - low) * 0.1 || Math.abs(high) * 0.1 || 1
                return [low - pad, high + pad]
            }
        })
        const binaryOptions = getBinaryOptions(activeLine.tag)
        builder.addAxis({
            scaleKey: ACTIVE_SCALE, placement: AxisPlacement.Left, theme, color: activeLine.color, label: activeLineLabel,
            // Binary tags only have ticks at their two values, named with their labels
            ...(binaryOptions ? {
                splits: () => binaryOptions.map((o) => o.value).sort((a, b) => a - b),
                values: (_u: uPlot, splits: number[]) => splits.map((v) => getTagValueLabel(activeLine.tag, v))
            } : {})
        })

        plotTags.forEach((p) => {
            const isActive = p.tag.id === activeLine.tag.id
            const scaleKey = isActive ? ACTIVE_SCALE : HIDDEN_SCALE_PREFIX + p.tag.id
            if (!isActive) {
                // Each dimmed line has its own (hidden) scale so it is readable whatever its magnitude
                builder.addScale({ scaleKey, orientation: ScaleOrientation.Vertical, direction: ScaleDirection.Up })
            }
            builder.addSeries({
                scaleKey,
                theme,
                lineColor: isActive ? p.color : colorManipulator.alpha(p.color, 0.25),
                lineWidth: isActive ? 2 : 1,
                showPoints: VisibilityMode.Never,
                spanNulls: true,
                ...getSeriesShape(p.tag)
            })
        })
        // Original series of the active line (ghost)
        builder.addSeries({
            scaleKey: ACTIVE_SCALE,
            theme,
            lineColor: colorManipulator.alpha(activeLine.color, 0.7),
            lineWidth: 1.5,
            lineStyle: { fill: 'dash', dash: [6, 6] },
            showPoints: VisibilityMode.Never,
            spanNulls: true,
            ...getSeriesShape(activeLine.tag)
        })

        // X zoom by drag selection; a mousedown on an editable point starts a point drag instead
        zoom.attach(builder, {
            shouldBlockZoom: (e, u) => viewRef.current.canEdit && findPointAt(u, e.clientX, e.clientY) !== null,
            onDoubleClick: (e, u) => resetModifiedPointAt(u, e)
        })

        // Dashed reference lines at the min / max of the active tag and big marker with outline over the modified points
        builder.addHook('draw', (u: uPlot) => {
            const view = viewRef.current
            const xs = u.data[0]
            const ctx = u.ctx
            ctx.save()
            ctx.beginPath()
            ctx.rect(u.bbox.left, u.bbox.top, u.bbox.width, u.bbox.height)
            ctx.clip()
            ;[view.limits.min, view.limits.max].forEach((limit) => {
                if (limit === undefined) return
                const y = u.valToPos(limit, ACTIVE_SCALE, true)
                ctx.beginPath()
                ctx.setLineDash([6 * devicePixelRatio, 4 * devicePixelRatio])
                ctx.lineWidth = devicePixelRatio
                ctx.strokeStyle = view.limitColor
                ctx.moveTo(u.bbox.left, y)
                ctx.lineTo(u.bbox.left + u.bbox.width, y)
                ctx.stroke()
            })
            ctx.setLineDash([])
            view.states.forEach((state, i) => {
                if (state === 'original') return
                // Manual changes: big warning marker; points changed only by a modifier: smaller info marker
                const radius = (state === 'manual' ? MODIFIED_MARKER_RADIUS_PX : MODIFIER_MARKER_RADIUS_PX) * devicePixelRatio
                const x = u.valToPos(xs[i] as number, 'x', true)
                const y = u.valToPos(view.values[i], ACTIVE_SCALE, true)
                ctx.beginPath()
                ctx.arc(x, y, radius, 0, 2 * Math.PI)
                ctx.fillStyle = state === 'manual' ? view.markerColor : view.modifierMarkerColor
                ctx.fill()
                ctx.lineWidth = 2 * devicePixelRatio
                ctx.strokeStyle = view.outlineColor
                ctx.stroke()
            })
            ctx.restore()
        })

        builder.addHook('setCursor', chartTooltip.update)

        builder.addHook('ready', (u: uPlot) => installPointDragging(u))

        return builder
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeTagKey, activeConstraintKey, activeLineLabel, plotSignature, timestamps, theme, zoom.attach, zoom.xRange, chartTooltip.update])

    /** Point of the active line (modified or not) within the hit radius of the mouse, with the mouse Y in px; null when none. */
    const findPointAt = (u: uPlot, clientX: number, clientY: number): { idx: number, top: number } | null => {
        const rect = u.over.getBoundingClientRect()
        const left = clientX - rect.left
        const top = clientY - rect.top
        const center = u.posToIdx(left)
        const values = viewRef.current.values
        let best: { idx: number, dist: number } | null = null
        for (let i = center - 1; i <= center + 1; i++) {
            if (i < 0 || i >= values.length) continue
            const dist = Math.hypot(u.valToPos(u.data[0][i] as number, 'x') - left, u.valToPos(values[i], ACTIVE_SCALE) - top)
            if (dist <= HIT_RADIUS_PX && (!best || dist < best.dist)) best = { idx: i, dist }
        }
        return best ? { idx: best.idx, top } : null
    }

    /** Double click on a modified point of the active line resets it. Returns false when there was none (then the zoom is reset). */
    const resetModifiedPointAt = (u: uPlot, e: MouseEvent): boolean => {
        if (!viewRef.current.canEdit) return false
        const hit = findPointAt(u, e.clientX, e.clientY)
        const tagId = latestRef.current.activeTagId
        if (!hit || !tagId) return false
        const modified = viewRef.current.modified
        if (modified[hit.idx] === null || modified[hit.idx] === undefined) return false
        commitLineValues(tagId, modified.map((v, i) => i === hit.idx ? null : v))
        return true
    }

    /** Mouse interaction: drag a point of the active line vertically (zoom selection is handled by `useXZoom`). */
    const installPointDragging = (u: uPlot) => {
        const over = u.over

        over.addEventListener('mousemove', (e: MouseEvent) => {
            if (!frozenRangeRef.current && !e.shiftKey) over.style.cursor = (viewRef.current.canEdit && findPointAt(u, e.clientX, e.clientY)) ? 'ns-resize' : ''
        })

        over.addEventListener('mousedown', (e: MouseEvent) => {
            // Shift + drag pans the zoomed window (see useXZoom), it never grabs a point
            if (e.button !== 0 || e.shiftKey || !viewRef.current.canEdit) return
            const hit = findPointAt(u, e.clientX, e.clientY)
            const tagId = latestRef.current.activeTagId
            if (!hit || !tagId) return

            const rect = over.getBoundingClientRect()
            const yScale = u.scales[ACTIVE_SCALE]
            const yMin = yScale.min as number
            const yMax = yScale.max as number
            frozenRangeRef.current = [yMin, yMax]
            chartTooltip.pinnedRef.current = true
            let current = viewRef.current.modified.slice()
            let moved = false

            const onMove = (ev: MouseEvent) => {
                const top = ev.clientY - rect.top
                const y = Math.min(yMax, Math.max(yMin, u.posToVal(top, ACTIVE_SCALE)))
                // Binary tags snap to the nearest value; numeric ones are clamped and snapped to the increment
                const constrained = constrainTagValue(viewRef.current.tag, Number(y.toPrecision(6)))
                current = current.map((v, i) => i === hit.idx ? constrained : v)
                moved = true
                setDragValues({ tagId, idx: hit.idx, values: current })
            }
            const finish = () => {
                document.removeEventListener('mousemove', onMove)
                document.removeEventListener('mouseup', finish)
                dragCleanupRef.current = null
                frozenRangeRef.current = null
                chartTooltip.pinnedRef.current = false
                if (moved) {
                    // A value equal to what the modifiers already give is not a manual override
                    const base = viewRef.current.base
                    commitLineValues(tagId, current.map((v, i) => v === base[i] ? null : v))
                }
                setDragValues(null)
            }
            document.addEventListener('mousemove', onMove)
            document.addEventListener('mouseup', finish)
            dragCleanupRef.current = finish
            e.preventDefault()
        })
    }

    // UseEffect hook
    // -------------------------------------------------------------------------------------------------------------

    useEffect(() => {
        // Default active line: first visible one; also recovers when the active one disappears (other collection/model)
        if (plotTags.length > 0 && !plotTags.some((p) => p.tag.id === activeTagId)) {
            setActiveTagId(plotTags[0].tag.id)
        }
    }, [plotTags, activeTagId])

    useEffect(() => {
        setDragValues(null)
        chartTooltip.hide()
        setPendingPointIdx(null)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeTagKey, collection?.id])

    useEffect(() => {
        return () => { dragCleanupRef.current?.() }
    }, [])

    // Escape closes the modifier dialog even when the focus is not inside it (e.g. after clicking on its plain text);
    // an Escape already consumed by an open select menu is not used to close the dialog as well.
    useEffect(() => {
        if (!modifierOpen) return
        const closeOnEscape = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && !e.defaultPrevented) setModifierOpen(false)
        }
        document.addEventListener('keydown', closeOnEscape)
        return () => document.removeEventListener('keydown', closeOnEscape)
    }, [modifierOpen])

    // HTML
    // -------------------------------------------------------------------------------------------------------------

    const collectionsOptions: ISelect[] = collectionsToSelect(collections ?? [])
    const chartWidth = Math.max(100, contentSize.width)
    const chartHeight = Math.max(CHART_AREA_MIN_HEIGHT_PX, contentSize.height)

    const modifiedActive = countModifiedPoints(activeLine?.data, timestamps, activeLine?.tag)
    const modifiedTotal = plotTags.reduce((acc, p) => acc + countModifiedPoints(p.data, timestamps, p.tag), 0)
    const anyModificationActive = hasLineModifications(activeLine?.data)
    const anyModificationTotal = collection?.data.some(hasLineModifications) ?? false

    /** Tooltip of the active line: its value, or "original → new (+x%)" and the source when modified. While dragging it follows the dragged point. */
    const hoverIdx = dragValues?.idx ?? chartTooltip.tooltip?.idx ?? null
    const hoverTime = (activeLine && timestamps && hoverIdx !== null && hoverIdx < timestamps.length) ? formatChartTime(timestamps[hoverIdx]) : undefined
    const hoverEntries = (): HoverEntry[] => {
        if (!activeLine || hoverIdx === null || hoverTime === undefined) return []
        const original = activeLine.data.raw_values?.[hoverIdx]
        if (original === undefined) return []
        const value = activeEffective[hoverIdx]
        const state = activeStates[hoverIdx]
        const content = state === 'original'
            ? formatTagValue(activeLine.tag, original)
            : <>
                {tsMsgs.originalToNew
                    // A percentage / difference makes no sense between the two values of a binary tag
                    .replace(activeBinaryOptions ? ' ({delta})' : '', '')
                    .replace('{original}', formatTagValue(activeLine.tag, original))
                    .replace('{new}', formatTagValue(activeLine.tag, value))
                    .replace('{delta}', formatPercentage(original, value) || formatNumber(value - original))}
                <span style={{ marginLeft: '6px', color: state === 'manual' ? theme.colors.warning.text : theme.colors.info.text }}>
                    ({state === 'manual' ? tsMsgs.sourceManual : tsMsgs.sourceModifier})
                </span>
            </>
        return [{ key: activeLine.tag.id, color: activeLine.color, name: activeLineLabel, content }]
    }

    /** Legend of the drawn elements of the active line; the markers are dimmed while there are no such points. */
    const activeLineLegend = () => {
        if (!activeLine) return null
        return <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', fontSize: theme.typography.bodySmall.fontSize }}>
            <LegendEntry kind='dashed' color={colorManipulator.alpha(activeLine.color, 0.7)} text={tsMsgs.legendOriginal} />
            <LegendEntry kind='solid' color={activeLine.color} text={tsMsgs.legendModified} />
            <LegendEntry kind='marker-big' color={theme.colors.warning.main} text={tsMsgs.legendManualChange} dimmed={!activeStates.includes('manual')} />
            <LegendEntry kind='marker-small' color={theme.colors.info.main} text={tsMsgs.legendModifierChange} dimmed={!activeStates.includes('modifier')} />
        </div>
    }

    const legend = <div style={{ display: 'flex', flexWrap: 'wrap', gap: theme.spacing(0.5, 1) }}>
        {plotTags.map((p) => {
            const isActive = p.tag.id === activeLine?.tag.id
            const tooltipContent = getTagDescription(p.tag)
            // Selecting a line is always allowed (also after predicting, to inspect the lines); editing is gated by canEdit
            return <Tooltip key={p.tag.id} show={tooltipContent === '' ? false : undefined} content={tooltipContent}><span><button type='button' aria-pressed={isActive} onClick={() => setActiveTagId(p.tag.id)}
                style={{
                    // Same text and swatch size as the input line chips of the results chart
                    cursor: 'pointer', padding: '1px 8px', borderRadius: theme.shape.radius.pill, display: 'flex', alignItems: 'center',
                    fontSize: theme.typography.bodySmall.fontSize,
                    background: isActive ? colorManipulator.alpha(p.color, 0.18) : 'none',
                    border: `1px solid ${isActive ? p.color : theme.colors.border.weak}`,
                    color: isActive ? theme.colors.text.primary : theme.colors.text.secondary,
                    fontWeight: isActive ? theme.typography.fontWeightBold : theme.typography.fontWeightRegular
                }}>
                <span style={{ display: 'inline-block', width: '14px', height: '2px', marginRight: '4px', backgroundColor: p.color, opacity: isActive ? 1 : 0.35 }} />
                {getTagLabel(p.tag)}
                {hasLineModifications(p.data) && <span style={{ display: 'inline-block', width: '7px', height: '7px', borderRadius: '50%', marginLeft: '4px', backgroundColor: theme.colors.warning.main }} />}
            </button></span></Tooltip>
        })}
    </div>

    const viewOptions: Array<SelectableValue<ViewMode>> = [
        { value: 'chart', icon: 'chart-line', label: tsMsgs.viewChart, description: tsMsgs.viewChartTooltip },
        { value: 'list', icon: 'list-ul', label: tsMsgs.viewList, description: tsMsgs.viewListTooltip }
    ]

    /** Modified points of the active line (plus the pending one) for precise editing, and a selector to add more points. */
    const pointsList = () => {
        if (!activeLine || !timestamps) return null
        const raw = activeLine.data.raw_values ?? []
        const columns = 'minmax(110px, 1.5fr) minmax(60px, 1fr) minmax(90px, 1.3fr) 90px 32px'
        const modifiedBackground = colorManipulator.alpha(theme.colors.warning.main, 0.15)
        const isModifiedAt = (i: number) => activeStates[i] !== undefined && activeStates[i] !== 'original'
        const rowIndexes = raw.map((_, i) => i).filter((i) => isModifiedAt(i) || i === pendingPointIdx).sort((a, b) => timestamps[a] - timestamps[b])
        // Every point can be searched: unmodified ones are added as a pending row, modified ones (e.g. by a modifier) are located in the list
        const sourceLabel = (i: number) => activeStates[i] === 'manual' ? tsMsgs.sourceManual : activeStates[i] === 'modifier' ? tsMsgs.sourceModifier : undefined
        const searchOptions: Array<SelectableValue<number>> = raw.map((_, i) => i).filter((i) => i !== pendingPointIdx)
            .map((i) => ({
                label: dateTimeFormat(timestamps[i]),
                value: i,
                description: isModifiedAt(i) ? `${formatTagValue(activeLine.tag, activeEffective[i])} · ${sourceLabel(i)}` : formatTagValue(activeLine.tag, raw[i])
            }))
        const handleOnSearchPoint = (i: number) => {
            if (isModifiedAt(i)) setFocusPointIdx(i)
            else setPendingPointIdx(i)
        }

        return <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: theme.spacing(1), marginBottom: theme.spacing(1) }}>
                <span style={{ color: theme.colors.text.secondary }}>{tsMsgs.addPoint}</span>
                <div style={{ minWidth: '180px', flex: '1 1 180px', maxWidth: '320px' }}>
                    <Select<number> options={searchOptions} value={null} disabled={!canEdit} placeholder={tsMsgs.addPointPlaceholder} isSearchable
                        noOptionsMessage={tsMsgs.noPointsToAdd} onChange={(v) => { if (v.value !== undefined) handleOnSearchPoint(v.value) }} />
                </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: columns, gap: '8px', padding: '4px 8px', color: theme.colors.text.secondary, borderBottom: `1px solid ${theme.colors.border.weak}` }}>
                <span>{tsMsgs.time}</span><span>{tsMsgs.original}</span><span>{tsMsgs.newValue}</span><span>{tsMsgs.source}</span><span />
            </div>
            <div style={{ flex: '1 1 0', minHeight: 0, position: 'relative' }}>
                <div ref={pointsListRef} style={{ position: 'absolute', inset: 0 }}>
                    <CustomScrollbar autoHeightMin='100%'>
                        {rowIndexes.length === 0 && <p style={{ color: theme.colors.text.secondary, padding: '10px' }}>{tsMsgs.noModifiedPoints}</p>}
                        {rowIndexes.map((i) => {
                            const original = raw[i]
                            const modified = activeEffective[i]
                            const state = activeStates[i]
                            const isModified = isModifiedAt(i)
                            const isPending = !isModified && i === pendingPointIdx
                            return <div key={i} data-point-idx={i} style={{
                                display: 'grid', gridTemplateColumns: columns, gap: '8px', alignItems: 'center', padding: '2px 8px', color: theme.colors.text.primary,
                                backgroundColor: isModified ? modifiedBackground : undefined,
                                borderLeft: `3px solid ${isModified ? theme.colors.warning.main : 'transparent'}`,
                                outline: i === focusPointIdx ? `2px solid ${theme.colors.primary.main}` : undefined,
                                outlineOffset: '-2px'
                            }}>
                                <span>{dateTimeFormat(timestamps[i])}</span>
                                <span style={{ color: theme.colors.text.secondary }}>{formatTagValue(activeLine.tag, original)}</span>
                                {activeBinaryOptions
                                    ? (() => {
                                        // State and action kept apart: the current value as text (labels may be long, so it is
                                        // truncated) and an icon button that switches to the other value
                                        const current = constrainTagValue(activeLine.tag, isModified ? modified : original)
                                        const other = activeBinaryOptions[0].value === current ? activeBinaryOptions[1].value : activeBinaryOptions[0].value
                                        const currentLabel = getTagValueLabel(activeLine.tag, current)
                                        const toggleText = tsMsgs.toggleBinaryValue.replace('{value}', getTagValueLabel(activeLine.tag, other))
                                        return <div style={{ display: 'flex', alignItems: 'center', gap: '4px', minWidth: 0 }}>
                                            <Tooltip content={currentLabel}>
                                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{currentLabel}</span>
                                            </Tooltip>
                                            <IconButton name='exchange-alt' aria-label={toggleText} tooltip={toggleText} disabled={!canEdit}
                                                onClick={() => {
                                                    if (isPending) setPendingPointIdx(null)
                                                    setPointValue(i, other)
                                                }} />
                                        </div>
                                    })()
                                    : <Input type='number' step={getEffectiveValueStep(activeLine.tag) ?? 'any'} min={getNumericLimits(activeLine.tag).min} max={getNumericLimits(activeLine.tag).max} disabled={!canEdit}
                                    key={`${activeLine.tag.id}:${i}:${isModified ? modified : ''}`}
                                    autoFocus={isPending}
                                    defaultValue={isModified ? (modified as number) : ''} placeholder={formatNumber(original)}
                                    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
                                    onBlur={(e) => {
                                        const text = e.currentTarget.value.trim()
                                        // Typed values are forced into the tag limits / increment before being compared and stored
                                        const typed = text === '' ? null : Number(text)
                                        const next = typed === null || isNaN(typed) ? typed : constrainTagValue(activeLine.tag, typed)
                                        if (next !== null && next !== typed) e.currentTarget.value = String(next)
                                        if (isPending) {
                                            // The pending row is committed only with a value different from the original; otherwise it is discarded
                                            setPendingPointIdx(null)
                                            if (next !== null && !isNaN(next) && next !== original) setPointValue(i, next)
                                            return
                                        }
                                        // Empty means "not modified"; an invalid or unchanged text leaves the point as it was
                                        if (next !== null && isNaN(next)) return
                                        // Clearing the field only removes a manual change; a modifier row has nothing to clear
                                        if (next === null && state !== 'manual') return
                                        if (next !== (isModified ? modified : null)) setPointValue(i, next)
                                    }} />}
                                {state === 'manual' && <Badge text={tsMsgs.sourceManual} color='orange' tooltip={tsMsgs.sourceManualTooltip} />}
                                {state === 'modifier' && <Badge text={tsMsgs.sourceModifier} color='blue' tooltip={tsMsgs.sourceModifierTooltip} />}
                                {!isModified && <span />}
                                <IconButton name='history-alt' aria-label={tsMsgs.resetPoint} tooltip={tsMsgs.resetPoint} disabled={!canEdit || state === 'modifier'}
                                    onClick={() => isPending ? setPendingPointIdx(null) : resetPoint(i)} />
                            </div>
                        })}
                    </CustomScrollbar>
                </div>
            </div>
        </div>
    }

    // Modifier dialog validation and preview
    const binaryChoiceOptions: Array<SelectableValue<BinaryModifierChoice>> = activeBinaryOptions ? [
        { value: 'setA', label: tsMsgs.modifierSetTo.replace('{value}', () => getTagValueLabel(activeLine?.tag, activeBinaryOptions[0].value)) },
        { value: 'setB', label: tsMsgs.modifierSetTo.replace('{value}', () => getTagValueLabel(activeLine?.tag, activeBinaryOptions[1].value)) },
        { value: 'invert', label: tsMsgs.modifierInvert }
    ] : []
    const modifierOperationOptions: Array<SelectableValue<SeriesModifierOperation>> = [
        { value: Calc.sum, label: tsMsgs.modifierAdd },
        { value: Calc.sub, label: tsMsgs.modifierSubtract },
        { value: Calc.mul, label: tsMsgs.modifierMultiply },
        { value: Calc.div, label: tsMsgs.modifierDivide },
        { value: 'percent', label: tsMsgs.modifierPercent },
        { value: 'set', label: tsMsgs.modifierSet }
    ]
    const timeOptions: Array<SelectableValue<number>> = (timestamps ?? []).map((t, i) => ({ label: dateTimeFormat(t), value: i }))
    const rangeModeOptions: Array<SelectableValue<'points' | 'dates'>> = [
        { value: 'dates', label: tsMsgs.modifierRangeModeDates },
        { value: 'points', label: tsMsgs.modifierRangeModePoints }
    ]
    const modifierValue = Number(modifierValueText)
    const modifierInput = getModifierInput()
    const modifierValueError = activeBinaryOptions ? undefined : modifierValueText.trim() === '' || !Number.isFinite(modifierValue)
        ? tsMsgs.modifierValueRequired
        : (modifierOperation === Calc.div && modifierValue === 0 ? tsMsgs.modifierDivisionByZero : undefined)
    const modifierRange = getModifierRange()
    const modifierReversed = modifierRangeMode === 'points' ? modifierFromIdx > modifierToIdx : modifierFromDate.valueOf() > modifierToDate.valueOf()
    const modifierRangeError = modifierReversed
        ? tsMsgs.modifierInvalidRange
        : (!modifierRange && modifierRangeMode === 'dates' ? tsMsgs.modifierNoPointsInRange : undefined)
    const modifierValid = !modifierValueError && !modifierRangeError
    const appliedModifiers: ISeriesModifier[] = activeLine?.data.modifiers ?? []

    /** "time: before → after" of the first point of the range of the modifier at `index` of `modifiers`. */
    const sampleText = (modifiers: ISeriesModifier[], index: number): string | undefined => {
        if (!activeLine || !timestamps) return undefined
        const sample = getModifierSample(activeLine.data, timestamps, modifiers, index, activeLine.tag)
        if (!sample) return undefined
        return tsMsgs.modifierSampleText
            .replace('{time}', dateTimeFormat(sample.timestamp))
            .replace('{before}', formatTagValue(activeLine.tag, sample.before))
            .replace('{after}', formatTagValue(activeLine.tag, sample.after))
            + (sample.hiddenByOverride ? ' ' + tsMsgs.modifierSampleHidden : '')
    }

    const candidateModifier: ISeriesModifier | undefined = (modifierValid && modifierRange)
        ? { id: 'preview', ...modifierInput, fromTime: modifierRange.fromTime, toTime: modifierRange.toTime }
        : undefined
    const modifierPreview = candidateModifier
        ? tsMsgs.modifierPreview.replace('{operation}', formatModifierSymbol(modifierInput.operation, modifierInput.value, activeLine?.tag)).replace('{count}', String(modifierRange?.count ?? 0)).replace('{line}', () => activeLineLabel)
        : undefined
    // Points the new modifier would push into the tag limits (clamped / snapped): shown as a warning before applying it
    const clampedCount = (candidateModifier && activeLine && timestamps)
        ? countClampedPoints(activeLine.data.raw_values ?? [], timestamps, [...appliedModifiers, candidateModifier], activeLine.tag)
        : 0
    const clampedRange = formatLimitsRange(activeLine?.tag, true)
    const clampedWarning = clampedCount > 0
        ? (clampedRange ? tsMsgs.clampedPreviewRange.replace('{range}', clampedRange) : tsMsgs.clampedPreview).replace('{count}', String(clampedCount))
        : undefined
    const modifierPreviewSample = candidateModifier ? sampleText([...appliedModifiers, candidateModifier], appliedModifiers.length) : undefined

    const modifierRangeText = (modifier: ISeriesModifier): string => {
        if (!timestamps || timestamps.length === 0 || (modifier.fromTime <= timestamps[0] && modifier.toTime >= timestamps[timestamps.length - 1])) return tsMsgs.modifierWholeLine
        return tsMsgs.modifierRangeText.replace('{from}', dateTimeFormat(modifier.fromTime)).replace('{to}', dateTimeFormat(modifier.toTime))
    }

    /** Ordered list of the modifiers applied to the active line, each one removable. */
    const appliedModifiersList = () => <>
        <h6>{tsMsgs.modifiersApplied}</h6>
        {appliedModifiers.length === 0
            ? <p style={{ color: theme.colors.text.secondary }}>{tsMsgs.noModifiers}</p>
            : <div style={{ maxHeight: '220px', overflowY: 'auto', marginBottom: '12px' }}>
                {appliedModifiers.map((modifier, idx) => <div key={modifier.id} style={{
                    display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 8px', borderBottom: `1px solid ${theme.colors.border.weak}`
                }}>
                    <span style={{ minWidth: '56px', fontWeight: theme.typography.fontWeightBold }}>{formatModifierSymbol(modifier.operation, modifier.value, activeLine?.tag)}</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                        <div>{modifierRangeText(modifier)}</div>
                        <div style={{ color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize }}>{sampleText(appliedModifiers, idx)}</div>
                    </div>
                    <IconButton name='trash-alt' aria-label={tsMsgs.modifierRemove} tooltip={tsMsgs.modifierRemove} onClick={() => removeModifier(modifier.id)} />
                </div>)}
            </div>}
        <h6>{tsMsgs.modifierNew}</h6>
    </>

    const hasData = !!collection && !!timestamps && plotTags.length > 0 && !!activeLine && !!config

    /** Groups between the collection selector and the chart: toolbar, line chips, legend + counters and usage hint. Each one is a flex child of the card. */
    const toolbar = () => {
        // Without data the toolbar is still shown, disabled, like the single instant Modify data step
        const ready = hasData && !!activeLine
        const usageHint = viewMode === 'chart' ? tsMsgs.dragHint : tsMsgs.listHint
        return <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: theme.spacing(1), flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: theme.spacing(1), flexWrap: 'wrap' }}>
                    <RadioButtonGroup<ViewMode> size='sm' options={viewOptions} value={viewMode} onChange={setViewMode} disabled={!ready} />
                    <Button size='sm' variant='primary' icon='calculator-alt' title={tsMsgs.modifierTooltip} disabled={!ready || !canEdit} onClick={openModifier}>{tsMsgs.modifier}</Button>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: theme.spacing(1), flexWrap: 'wrap', marginLeft: 'auto' }}>
                    <Button size='sm' variant='secondary' icon='history-alt' disabled={!ready || disabled || !anyModificationActive} onClick={() => setPendingReset('line')}>{tsMsgs.resetLine}</Button>
                    <Button size='sm' variant='destructive' icon='trash-alt' disabled={!ready || disabled || !anyModificationTotal} onClick={() => setPendingReset('all')}>{tsMsgs.resetAll}</Button>
                </div>
            </div>
            {ready && legend}
            {ready && activeViolations > 0 && <div style={{ display: 'flex', alignItems: 'center', gap: theme.spacing(0.5), marginTop: theme.spacing(0.5), color: theme.colors.warning.text, fontSize: theme.typography.bodySmall.fontSize }}>
                <Icon name='exclamation-triangle' size='sm' />
                <span>{tsMsgs.importedViolations.replace('{count}', String(activeViolations))}</span>
            </div>}
            {ready && <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: theme.spacing(0.5, 2), marginTop: theme.spacing(0.5) }}>
                {viewMode === 'chart' ? activeLineLegend() : <span />}
                <div style={{ display: 'flex', alignItems: 'center', gap: theme.spacing(1), marginTop: theme.spacing(1), color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize }}>
                    {activeLine?.tag.readOnly && <span style={{ color: theme.colors.warning.text }}>{tsMsgs.readOnlyLine}</span>}
                    <span>
                        <span style={{ color: theme.colors.warning.text }}>{modifiedActive}</span> {tsMsgs.modifiedPointsLine} · <span style={{ color: theme.colors.warning.text }}>{modifiedTotal}</span> {tsMsgs.modifiedPointsTotal}
                    </span>
                    {/* Usage help as Grafana's usual info icon instead of a long text taking space above the chart */}
                    <Tooltip content={<div style={{ maxWidth: '360px' }}>{usageHint}</div>} placement='bottom-end' interactive>
                        <Icon name='info-circle' aria-label={usageHint} style={{ cursor: 'help' }} />
                    </Tooltip>
                </div>
            </div>}
        </>
    }

    // Title, collection, toolbar and chart/list live in one single card, spaced with one vertical rhythm (flex gap).
    // The card is never clipped: in the wide layout it has a minimum height (fill the panel) and grows if the chart needs more.
    return <div ref={sectionRef} style={{
        display: 'flex', flexDirection: 'column', gap: theme.spacing(1.5), minHeight: sizing.wide ? sizing.cardMinHeight : undefined, boxSizing: 'border-box', minWidth: 0,
        width: '100%', backgroundColor: theme.colors.background.secondary, padding: theme.spacing(1.5)
    }}>
        <div>
            <p style={{ color: theme.colors.text.secondary, margin: 0 }}>{context.messages._panel.step} 3</p>
            <h4 style={{ margin: 0 }}>{msgs.modifyData}</h4>
        </div>
        <div style={{ minWidth: 0 }}>
            <p style={{ color: theme.colors.text.primary, marginBottom: theme.spacing(0.5) }}>{msgs.currentCollection}</p>
            <div style={{ display: 'flex', alignItems: 'center', gap: theme.spacing(0.5), width: '100%' }}>
                <div style={{ flex: '1 1 auto', minWidth: 0 }}>
                    <Select
                        options={collectionsOptions}
                        value={(currentCollIdx !== undefined && currentCollIdx < collectionsOptions.length) ? collectionsOptions[currentCollIdx] : undefined}
                        onChange={(v) => setCurrentCollIdx(v.value)}
                        prefix={<Icon name="file-alt" />}
                        disabled={disabledCollections}
                        allowCustomValue={false}
                        placeholder=''
                    />
                </div>
                <Button icon='trash-alt' variant='destructive' size='sm' disabled={disabled} title={msgs.tooltipDeleteCurrentCollection} onClick={handleOnClickDeleteCollection} />
            </div>
        </div>
        {toolbar()}
        <div ref={contentRef} style={getChartAreaStyle(sizing)}>
            {(!hasData || !config)
                ? null
                : <div style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' }}>
                    {viewMode === 'list'
                        ? pointsList()
                        : <>
                            <UPlotChart data={chartData} config={config} width={chartWidth} height={chartHeight} />
                            <ZoomControls visible={zoom.zoomed} zoomOutLabel={tsMsgs.zoomOut} resetLabel={tsMsgs.resetZoom} onZoomOut={zoom.zoomOut} onReset={zoom.resetZoom}
                                panLeftLabel={tsMsgs.panLeft} panRightLabel={tsMsgs.panRight} onPan={zoom.panBy} />
                        </>}
                </div>}
        </div>
        {hasData && viewMode === 'chart' && <ChartTooltip tooltip={chartTooltip.tooltip} time={hoverTime} entries={hoverEntries()} />}
        <ConfirmModal
            isOpen={pendingReset !== null}
            title={pendingReset === 'all' ? tsMsgs.confirmResetAllTitle : tsMsgs.confirmResetLineTitle}
            body={pendingReset === 'all'
                ? tsMsgs.confirmResetAllBody.replace('{count}', String(modifiedTotal))
                : tsMsgs.confirmResetLineBody.replace('{count}', String(modifiedActive)).replace('{line}', () => activeLineLabel)}
            confirmText={tsMsgs.confirm}
            dismissText={tsMsgs.cancel}
            icon='exclamation-triangle'
            onConfirm={confirmPendingReset}
            onDismiss={() => setPendingReset(null)}
        />
        <Modal isOpen={modifierOpen} closeOnEscape closeOnBackdropClick title={tsMsgs.modifierTitle.replace('{line}', () => activeLineLabel)} onDismiss={() => setModifierOpen(false)}>
            {appliedModifiersList()}
            <Field label={tsMsgs.modifierOperation}>
                {activeBinaryOptions
                    ? <Select options={binaryChoiceOptions} value={binaryChoice} onChange={(v) => { if (v.value !== undefined) setBinaryChoice(v.value) }} />
                    : <Select options={modifierOperationOptions} value={modifierOperation} onChange={(v) => { if (v.value !== undefined) setModifierOperation(v.value) }} />}
            </Field>
            {!activeBinaryOptions && <Field label={tsMsgs.modifierValue} invalid={modifierValueText !== '' && !!modifierValueError} error={modifierValueError}>
                <Input type='number' step={modifierOperation === 'set' ? (getEffectiveValueStep(activeLine?.tag) ?? 'any') : 'any'} autoFocus value={modifierValueText} onChange={(e) => setModifierValueText(e.currentTarget.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && modifierValid) applyModifier() }} />
            </Field>}
            <div style={{ marginBottom: '8px' }}>
                <RadioButtonGroup size='sm' options={rangeModeOptions} value={modifierRangeMode} onChange={setModifierRangeMode} />
            </div>
            <div style={{ display: 'flex', gap: '12px' }}>
                <div style={{ flex: 1 }}>
                    <Field label={tsMsgs.modifierFrom} invalid={!!modifierRangeError} error={modifierRangeError}>
                        {modifierRangeMode === 'points'
                            ? <Select options={timeOptions} value={modifierFromIdx} onChange={(v) => { if (v.value !== undefined) setModifierFromIdx(v.value) }} />
                            : <DateTimePicker date={modifierFromDate} showSeconds onChange={(d) => { if (d) setModifierFromDate(d) }} />}
                    </Field>
                </div>
                <div style={{ flex: 1 }}>
                    <Field label={tsMsgs.modifierTo}>
                        {modifierRangeMode === 'points'
                            ? <Select options={timeOptions} value={modifierToIdx} onChange={(v) => { if (v.value !== undefined) setModifierToIdx(v.value) }} />
                            : <DateTimePicker date={modifierToDate} showSeconds onChange={(d) => { if (d) setModifierToDate(d) }} />}
                    </Field>
                </div>
            </div>
            {modifierPreview && <p style={{ color: theme.colors.text.secondary }}>{modifierPreview}{modifierPreviewSample && <><br />{modifierPreviewSample}</>}</p>}
            {clampedWarning && <Alert severity='warning' title={clampedWarning} />}
            {modifierError && <Alert severity='error' title={modifierError} />}
            <Modal.ButtonRow>
                <Button variant='secondary' fill='outline' onClick={() => setModifierOpen(false)}>{tsMsgs.close}</Button>
                <Button variant='primary' disabled={!modifierValid} onClick={applyModifier}>{tsMsgs.modifierApply}</Button>
            </Modal.ButtonRow>
        </Modal>
    </div>
}
