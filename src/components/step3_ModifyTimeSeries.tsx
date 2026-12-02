import React, { useContext, useEffect, useMemo, useRef, useState } from 'react'
import type uPlot from 'uplot'
import { AppEvents, colorManipulator, dateTimeFormat, SelectableValue } from '@grafana/data'
import { getAppEvents, locationService } from '@grafana/runtime'
import { AxisPlacement, ScaleDirection, ScaleOrientation, VisibilityMode } from '@grafana/schema'
import { Alert, Badge, Button, ConfirmModal, CustomScrollbar, Field, Icon, IconButton, Input, Modal, RadioButtonGroup, Select, Tooltip, UPlotChart, UPlotConfigBuilder, useTheme2 } from '@grafana/ui'
import { Context, collectionsToSelect, futureDate, getTagDescription, getTagLabel, round } from 'utils/utils'
import { Calc, IData, IDataCollection, IModel, ISelect, ISeriesModifier, ITag, SeriesModifierOperation, SeriesPointState } from 'utils/types'
import { Steps } from 'utils/constants'
import { saveVariableValue } from 'utils/datasources/grafana'
import { appendSeriesModifier, countModifiedPoints, getEffectiveSeries, getModifiedSeries, getModifierSample, getPointStates, hasLineModifications } from 'utils/datasources/timeSeries'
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

/** Symbol of a modifier, e.g. "×2", "−5", "+10%", "=3". */
const formatModifierSymbol = (operation: SeriesModifierOperation, value: number): string => {
    switch (operation) {
        case Calc.sum: return `+${value}`
        case Calc.sub: return `−${value}`
        case Calc.mul: return `×${value}`
        case Calc.div: return `÷${value}`
        case 'percent': return `${value >= 0 ? '+' : ''}${value}%`
        case 'set': return `=${value}`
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
    const [modifierError, setModifierError] = useState<string | undefined>()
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
    // Only for display: lines are always identified by the tag id
    const activeLineLabel = activeLine ? getTagLabel(activeLine.tag) : ''

    // Values of the active line as they are drawn (including the drag in progress)
    const activeValues: Array<number | null> = useMemo(() => {
        if (!activeLine) return []
        if (dragValues && dragValues.tagId === activeLine.tag.id) return dragValues.values
        return activeLine.data.raw_values?.map((_, i) => activeLine.data.new_values?.[i] ?? null) ?? []
    }, [activeLine, dragValues])

    const activeEffective: number[] = useMemo(
        () => (activeLine && timestamps) ? getEffectiveSeries(activeLine.data, timestamps, activeValues) : [],
        [activeLine, timestamps, activeValues])

    // Source of every point of the active line (original / manual change / modifier)
    const activeStates: SeriesPointState[] = useMemo(
        () => (activeLine && timestamps) ? getPointStates(activeLine.data, timestamps, activeValues) : [],
        [activeLine, timestamps, activeValues])

    // Active line with only its modifiers applied: a manual value equal to it is not an override
    const activeBase: number[] = useMemo(
        () => (activeLine && timestamps) ? getModifiedSeries(activeLine.data, timestamps) : [],
        [activeLine, timestamps])

    const canEdit = !disabled && !!activeLine && !activeLine.tag.readOnly

    // Latest values for the uPlot hooks (the config is not rebuilt on every change, so it reads them through a ref)
    const viewRef = useRef({
        values: [] as number[],
        modified: [] as Array<number | null>,
        states: [] as SeriesPointState[],
        base: [] as number[],
        canEdit: false,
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
        setModifierValueText('')
        setModifierFromIdx(0)
        setModifierToIdx(Math.max(0, (timestamps?.length ?? 1) - 1))
        setModifierError(undefined)
        setModifierOpen(true)
    }

    /** Appends the modifier of the form to the active line; the dialog stays open to show the updated list. */
    const applyModifier = () => {
        if (!activeLine || !timestamps || modifierFromIdx >= timestamps.length || modifierToIdx >= timestamps.length) return
        try {
            const modifier: ISeriesModifier = {
                id: newModifierId(),
                operation: modifierOperation,
                value: Number(modifierValueText),
                fromTime: timestamps[modifierFromIdx],
                toTime: timestamps[modifierToIdx]
            }
            commitLineModifiers(activeLine.tag.id, appendSeriesModifier(activeLine.data, timestamps, modifier))
            log.info('[applyModifier] Modifier added:', { line: activeLine.tag.id, operation: modifierOperation, from: modifier.fromTime, to: modifier.toTime })
            setModifierValueText('')
            setModifierError(undefined)
        } catch (err) {
            log.error('[applyModifier] Modifier failed:', err)
            setModifierError(tsMsgs.modifierFailed + (err instanceof Error ? err.message : String(err)))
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
        const values = activeValues.map((v, i) => i === idx ? (value === activeBase[idx] ? null : value) : v)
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
        const lines: number[][] = plotTags.map((p) => p.tag.id === activeLine.tag.id ? activeEffective : getEffectiveSeries(p.data, timestamps))
        // The original series of the active line is also drawn (dashed "ghost") to compare with the modified one
        return [timestamps.map((t) => t / 1000), ...lines, activeLine.data.raw_values ?? []]
    }, [timestamps, plotTags, activeLine, activeEffective])

    const activeTagKey = activeLine?.tag.id
    const plotSignature = plotTags.map((p) => p.tag.id).join('|')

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
                const pad = (max - min) * 0.1 || Math.abs(max) * 0.1 || 1
                return [min - pad, max + pad]
            }
        })
        builder.addAxis({ scaleKey: ACTIVE_SCALE, placement: AxisPlacement.Left, theme, color: activeLine.color, label: activeLineLabel })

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
                spanNulls: true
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
            spanNulls: true
        })

        // X zoom by drag selection; a mousedown on an editable point starts a point drag instead
        zoom.attach(builder, {
            shouldBlockZoom: (e, u) => viewRef.current.canEdit && findPointAt(u, e.clientX, e.clientY) !== null,
            onDoubleClick: (e, u) => resetModifiedPointAt(u, e)
        })

        // Big marker with outline over the modified points of the active line
        builder.addHook('draw', (u: uPlot) => {
            const view = viewRef.current
            const xs = u.data[0]
            const ctx = u.ctx
            ctx.save()
            ctx.beginPath()
            ctx.rect(u.bbox.left, u.bbox.top, u.bbox.width, u.bbox.height)
            ctx.clip()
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
    }, [activeTagKey, activeLineLabel, plotSignature, timestamps, theme, zoom.attach, zoom.xRange, chartTooltip.update])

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
                current = current.map((v, i) => i === hit.idx ? Number(y.toPrecision(6)) : v)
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

    const modifiedActive = countModifiedPoints(activeLine?.data, timestamps)
    const modifiedTotal = plotTags.reduce((acc, p) => acc + countModifiedPoints(p.data, timestamps), 0)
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
            ? formatNumber(original)
            : <>
                {tsMsgs.originalToNew
                    .replace('{original}', formatNumber(original))
                    .replace('{new}', formatNumber(value))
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
            <LegendEntry kind='dashed' color={colorManipulator.alpha(activeLine.color, 0.7)} text={tsMsgs.legendOriginal.replace('{line}', () => activeLineLabel)} />
            <LegendEntry kind='solid' color={activeLine.color} text={tsMsgs.legendModified.replace('{line}', () => activeLineLabel)} />
            <LegendEntry kind='marker-big' color={theme.colors.warning.main} text={tsMsgs.legendManualChange} dimmed={!activeStates.includes('manual')} />
            <LegendEntry kind='marker-small' color={theme.colors.info.main} text={tsMsgs.legendModifierChange} dimmed={!activeStates.includes('modifier')} />
        </div>
    }

    const legend = <div style={{ display: 'flex', flexWrap: 'wrap', gap: theme.spacing(0.5, 1) }}>
        {plotTags.map((p) => {
            const isActive = p.tag.id === activeLine?.tag.id
            // The Tooltip wraps a span because disabled buttons do not fire hover events
            return <Tooltip key={p.tag.id} show={getTagDescription(p.tag) === '' ? false : undefined} content={getTagDescription(p.tag)}><span><button type='button' aria-pressed={isActive} disabled={disabled} onClick={() => setActiveTagId(p.tag.id)}
                style={{
                    // Same text and swatch size as the input line chips of the results chart
                    cursor: disabled ? 'default' : 'pointer', padding: '1px 8px', borderRadius: theme.shape.radius.pill, display: 'flex', alignItems: 'center',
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
                description: isModifiedAt(i) ? `${formatNumber(activeEffective[i] as number)} · ${sourceLabel(i)}` : formatNumber(raw[i])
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
                                <span style={{ color: theme.colors.text.secondary }}>{formatNumber(original)}</span>
                                <Input type='number' step='any' disabled={!canEdit}
                                    key={`${activeLine.tag.id}:${i}:${isModified ? modified : ''}`}
                                    autoFocus={isPending}
                                    defaultValue={isModified ? (modified as number) : ''} placeholder={formatNumber(original)}
                                    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
                                    onBlur={(e) => {
                                        const text = e.currentTarget.value.trim()
                                        const next = text === '' ? null : Number(text)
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
                                    }} />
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
    const modifierOperationOptions: Array<SelectableValue<SeriesModifierOperation>> = [
        { value: Calc.sum, label: tsMsgs.modifierAdd },
        { value: Calc.sub, label: tsMsgs.modifierSubtract },
        { value: Calc.mul, label: tsMsgs.modifierMultiply },
        { value: Calc.div, label: tsMsgs.modifierDivide },
        { value: 'percent', label: tsMsgs.modifierPercent },
        { value: 'set', label: tsMsgs.modifierSet }
    ]
    const timeOptions: Array<SelectableValue<number>> = (timestamps ?? []).map((t, i) => ({ label: dateTimeFormat(t), value: i }))
    const modifierValue = Number(modifierValueText)
    const modifierValueError = modifierValueText.trim() === '' || !Number.isFinite(modifierValue)
        ? tsMsgs.modifierValueRequired
        : (modifierOperation === Calc.div && modifierValue === 0 ? tsMsgs.modifierDivisionByZero : undefined)
    const modifierRangeError = modifierFromIdx > modifierToIdx ? tsMsgs.modifierInvalidRange : undefined
    const modifierValid = !modifierValueError && !modifierRangeError
    const appliedModifiers: ISeriesModifier[] = activeLine?.data.modifiers ?? []

    /** "time: before → after" of the first point of the range of the modifier at `index` of `modifiers`. */
    const sampleText = (modifiers: ISeriesModifier[], index: number): string | undefined => {
        if (!activeLine || !timestamps) return undefined
        const sample = getModifierSample(activeLine.data, timestamps, modifiers, index)
        if (!sample) return undefined
        return tsMsgs.modifierSampleText
            .replace('{time}', dateTimeFormat(sample.timestamp))
            .replace('{before}', formatNumber(sample.before))
            .replace('{after}', formatNumber(sample.after))
            + (sample.hiddenByOverride ? ' ' + tsMsgs.modifierSampleHidden : '')
    }

    const candidateModifier: ISeriesModifier | undefined = (modifierValid && timestamps && timestamps[modifierFromIdx] !== undefined && timestamps[modifierToIdx] !== undefined)
        ? { id: 'preview', operation: modifierOperation, value: modifierValue, fromTime: timestamps[modifierFromIdx], toTime: timestamps[modifierToIdx] }
        : undefined
    const modifierPreview = candidateModifier
        ? tsMsgs.modifierPreview.replace('{operation}', formatModifierSymbol(modifierOperation, modifierValue)).replace('{count}', String(modifierToIdx - modifierFromIdx + 1)).replace('{line}', () => activeLineLabel)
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
                    <span style={{ minWidth: '56px', fontWeight: theme.typography.fontWeightBold }}>{formatModifierSymbol(modifier.operation, modifier.value)}</span>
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
                <Select options={modifierOperationOptions} value={modifierOperation} onChange={(v) => { if (v.value !== undefined) setModifierOperation(v.value) }} />
            </Field>
            <Field label={tsMsgs.modifierValue} invalid={modifierValueText !== '' && !!modifierValueError} error={modifierValueError}>
                <Input type='number' step='any' autoFocus value={modifierValueText} onChange={(e) => setModifierValueText(e.currentTarget.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && modifierValid) applyModifier() }} />
            </Field>
            <div style={{ display: 'flex', gap: '12px' }}>
                <div style={{ flex: 1 }}>
                    <Field label={tsMsgs.modifierFrom} invalid={!!modifierRangeError} error={modifierRangeError}>
                        <Select options={timeOptions} value={modifierFromIdx} onChange={(v) => { if (v.value !== undefined) setModifierFromIdx(v.value) }} />
                    </Field>
                </div>
                <div style={{ flex: 1 }}>
                    <Field label={tsMsgs.modifierTo}>
                        <Select options={timeOptions} value={modifierToIdx} onChange={(v) => { if (v.value !== undefined) setModifierToIdx(v.value) }} />
                    </Field>
                </div>
            </div>
            {modifierPreview && <p style={{ color: theme.colors.text.secondary }}>{modifierPreview}{modifierPreviewSample && <><br />{modifierPreviewSample}</>}</p>}
            {modifierError && <Alert severity='error' title={modifierError} />}
            <Modal.ButtonRow>
                <Button variant='secondary' fill='outline' onClick={() => setModifierOpen(false)}>{tsMsgs.close}</Button>
                <Button variant='primary' disabled={!modifierValid} onClick={applyModifier}>{tsMsgs.modifierApply}</Button>
            </Modal.ButtonRow>
        </Modal>
    </div>
}
