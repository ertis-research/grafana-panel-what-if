import React, { useCallback, useEffect, useRef, useState } from 'react'
import type uPlot from 'uplot'
import { dateTimeFormat } from '@grafana/data'
import { IconButton, Portal, SeriesTable, UPlotConfigBuilder, useTheme2, VizTooltipContainer } from '@grafana/ui'
import log from 'utils/logger'

/*
 * Pieces shared by the two time series charts (Modify data and Results): time axis, X zoom, hover details,
 * legend entries and the "Reset zoom" control. They live together because both charts must look and behave alike.
 */

/** Time zone used by the charts. It is the one `dateTimeFormat` uses by default, so axis, hover and lists agree. */
export const CHART_TIME_ZONE = 'browser'

/** Visible range multiplier per mouse wheel notch (zoom in divides by it, zoom out multiplies). */
const WHEEL_ZOOM_FACTOR = 1.25
/** Fraction of the visible width moved by the pan buttons. */
const BUTTON_PAN_FRACTION = 0.5
/** Visible range multiplier of the "Zoom out" button. */
const BUTTON_ZOOM_OUT_FACTOR = 2
/** Smallest visible range as a fraction of the full data range, so the wheel cannot zoom in endlessly. */
const MIN_VISIBLE_FRACTION = 0.002

/** Minimum width (CSS px) of a drag selection to be considered a zoom (smaller ones are plain clicks). */
const MIN_ZOOM_SELECTION_PX = 5

/** Visible ranges longer than this (seconds) get one tick per day, never intermediate hours. */
const MULTI_DAY_RANGE_S = 2 * 86400
const DAY_S = 86400

/** Number with up to 6 significant digits. */
export const formatNumber = (v: number): string => String(Number(v.toPrecision(6)))

/** Date and time (epoch ms) as shown in hover details: "YYYY-MM-DD HH:mm", with seconds only when they are not zero. */
export const formatChartTime = (timestampMs: number): string =>
    dateTimeFormat(timestampMs, { format: new Date(timestampMs).getSeconds() === 0 ? 'YYYY-MM-DD HH:mm' : 'YYYY-MM-DD HH:mm:ss', timeZone: CHART_TIME_ZONE })

// Time axis
// -----------------------------------------------------------------------------------------------------------------

/** Ticks at the first point of every `stepDays`-th day found in the data of the visible range. */
const getDataDayTicks = (xs: ArrayLike<number>, min: number, max: number, stepDays: number): number[] => {
    const firstOfEachDay: number[] = []
    let lastDayKey = ''
    for (let i = 0; i < xs.length; i++) {
        const x = xs[i]
        if (x < min || x > max) continue
        const date = new Date(x * 1000)
        const dayKey = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
        if (dayKey !== lastDayKey) {
            firstOfEachDay.push(x)
            lastDayKey = dayKey
        }
    }
    return firstOfEachDay.filter((_, i) => i % stepDays === 0)
}

/** Ticks every `incr` seconds counted from the local midnight, so hours fall on round times (10:00, 12:00...). */
const getAlignedTicks = (min: number, max: number, incr: number): number[] => {
    if (!(incr > 0)) return []
    const midnight = new Date(min * 1000)
    midnight.setHours(0, 0, 0, 0)
    const origin = midnight.getTime() / 1000
    const ticks: number[] = []
    for (let t = origin + Math.ceil((min - origin) / incr) * incr; t <= max && ticks.length < 1000; t += incr) ticks.push(t)
    return ticks
}

/**
 * `splits` and `values` of a time X axis (scale in epoch seconds) to spread in `UPlotConfigBuilder.addAxis`.
 * - Visible range above ~2 days: one tick per day (or every N days when space is short) placed on the days of the
 *   data (its first point of the day) and labelled with the date. Never hours.
 * - Shorter ranges: ticks aligned to round local times, labelled with the time (with the date when it spans days).
 */
export const timeAxisConfig: { splits: uPlot.Axis.Splits, values: uPlot.Axis.Values } = {
    splits: (u, _axisIdx, min, max, foundIncr) => {
        if (max - min > MULTI_DAY_RANGE_S) {
            const stepDays = Math.max(1, Math.ceil(foundIncr / DAY_S - 1e-9))
            const ticks = getDataDayTicks(u.data[0] as ArrayLike<number>, min, max, stepDays)
            // Without data in view fall back to the local midnights
            return ticks.length > 0 ? ticks : getAlignedTicks(min, max, stepDays * DAY_S)
        }
        return getAlignedTicks(min, max, foundIncr)
    },
    values: (u, splits, axisIdx, foundSpace, foundIncr) => {
        const scale = u.scales[u.axes[axisIdx].scale ?? 'x']
        const range = (scale.max ?? 0) - (scale.min ?? 0)
        let format: string
        if (range > MULTI_DAY_RANGE_S) format = foundSpace >= 90 ? 'YYYY-MM-DD' : 'MM/DD'
        else if (foundIncr < 60) format = 'HH:mm:ss'
        else format = range <= DAY_S ? 'HH:mm' : 'MM/DD HH:mm'
        return splits.map((v) => dateTimeFormat(v * 1000, { format, timeZone: CHART_TIME_ZONE }))
    }
}

// X zoom
// -----------------------------------------------------------------------------------------------------------------

/** Full extent of the data on X (the widest range the chart can show), or null while there is no data. */
const getDataBounds = (u: uPlot): [number, number] | null => {
    const xs = u.data[0]
    return xs && xs.length > 1 ? [xs[0] as number, xs[xs.length - 1] as number] : null
}

/** Hooks to adapt the zoom of a specific chart. */
export interface XZoomOptions {
    /** Return true to prevent a mousedown from starting a zoom selection (e.g. it starts dragging a point). */
    shouldBlockZoom?: (e: MouseEvent, u: uPlot) => boolean
    /** Called on double click; return true when it was handled so the zoom is not reset. */
    onDoubleClick?: (e: MouseEvent, u: uPlot) => boolean
}

/**
 * X zoom by drag selection shared by the charts. The zoomed range lives in a ref read by the X scale `range`
 * function, so it survives `setData` (which recomputes the scales) and rebuilds of the chart config. The Y scales
 * keep auto-fitting the visible window. Double click on an empty area (or the reset button) restores the full range.
 *
 * @param resetKey When it changes (e.g. another collection) the zoom is reset.
 */
export const useXZoom = (resetKey: string | undefined) => {
    const zoomRef = useRef<[number, number] | null>(null)
    const plotRef = useRef<uPlot | null>(null)
    // Removes the document listeners of a pan drag in progress (e.g. when the component unmounts mid drag)
    const panCleanupRef = useRef<(() => void) | null>(null)
    const [zoomed, setZoomed] = useState(false)

    /** `range` of the X scale: the zoomed window when there is one, otherwise the data extent. */
    const xRange = useCallback((_u: uPlot, min: number, max: number): [number, number] => zoomRef.current ?? [min, max], [])

    const resetZoom = useCallback(() => {
        zoomRef.current = null
        setZoomed(false)
        const u = plotRef.current
        const xs = u?.data[0]
        if (u && xs && xs.length > 0) u.setScale('x', { min: xs[0] as number, max: xs[xs.length - 1] as number })
        log.debug('[resetZoom] Zoom reset.')
    }, [])

    /**
     * Shows the window [min, max], keeping its width but sliding it back inside the data. A window as wide as the
     * data (or wider) is not a zoom, so it restores the full range.
     */
    const zoomToWindow = useCallback((u: uPlot, min: number, max: number) => {
        const bounds = getDataBounds(u)
        if (!bounds) return
        const [dataMin, dataMax] = bounds
        const fullWidth = dataMax - dataMin
        const width = Math.max(max - min, fullWidth * MIN_VISIBLE_FRACTION)
        if (width >= fullWidth) {
            resetZoom()
            return
        }
        const start = Math.min(Math.max(min, dataMin), dataMax - width)
        zoomRef.current = [start, start + width]
        setZoomed(true)
        u.setScale('x', { min: start, max: start + width })
        log.debug('[zoomToWindow] Zoom applied:', { min: start, max: start + width })
    }, [resetZoom])

    /** Widens the visible range around its center (used by the "Zoom out" button), clamped to the data. */
    const zoomOut = useCallback(() => {
        const u = plotRef.current
        const current = u?.scales.x
        if (!u || current?.min == null || current.max == null) return
        const center = (current.min + current.max) / 2
        const halfWidth = ((current.max - current.min) * BUTTON_ZOOM_OUT_FACTOR) / 2
        zoomToWindow(u, center - halfWidth, center + halfWidth)
    }, [zoomToWindow])

    /** Moves the visible window by `fraction` of its width (negative = towards the past). Only meaningful when zoomed. */
    const panBy = useCallback((fraction: number) => {
        const u = plotRef.current
        const current = u?.scales.x
        if (!u || !zoomRef.current || current?.min == null || current.max == null) return
        const shift = (current.max - current.min) * fraction
        zoomToWindow(u, current.min + shift, current.max + shift)
    }, [zoomToWindow])

    /** Configures the cursor drag selection and the double click on the chart being built. */
    const attach = useCallback((builder: UPlotConfigBuilder, options: XZoomOptions = {}) => {
        const applySelection = (u: uPlot) => {
            const { left, width } = u.select
            u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false)
            if (width < MIN_ZOOM_SELECTION_PX) return
            const min = u.posToVal(left, 'x')
            const max = u.posToVal(left + width, 'x')
            zoomRef.current = [min, max]
            setZoomed(true)
            u.setScale('x', { min, max })
            log.debug('[applySelection] Zoom applied:', { min, max })
        }

        builder.setCursor({
            drag: { x: true, y: false, setScale: false },
            bind: {
                // Shift + drag is reserved to pan the window, so it never starts a zoom selection
                mousedown: (u, _targ, handler) => (e) => (e.button === 0 && !e.shiftKey && !options.shouldBlockZoom?.(e, u)) ? handler(e) : null,
                // The selection is applied by hand on mouse up: uPlot's own zoom would also fight with the Y freeze
                mouseup: (u, _targ, handler) => (e) => {
                    if (e.button !== 0) return null
                    const result = handler(e)
                    applySelection(u)
                    return result
                },
                // uPlot's default double click resets the scale itself, ignoring the zoom kept in the ref
                dblclick: () => () => null
            }
        })

        builder.addHook('ready', (u: uPlot) => {
            plotRef.current = u
            // Wheel: Shift + wheel or horizontal wheel (trackpads) pans; the plain wheel zooms around the mouse position
            u.over.addEventListener('wheel', (e: WheelEvent) => {
                const current = u.scales.x
                if (current.min == null || current.max == null) return
                if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
                    // Some browsers already turn Shift + wheel into deltaX, others keep it in deltaY
                    const delta = Math.abs(e.deltaX) >= Math.abs(e.deltaY) ? e.deltaX : e.deltaY
                    if (delta === 0 || !zoomRef.current) return
                    e.preventDefault()
                    panBy(delta / Math.max(1, u.over.clientWidth))
                    return
                }
                if (e.deltaY === 0) return
                e.preventDefault()
                const cursorX = u.posToVal(e.clientX - u.over.getBoundingClientRect().left, 'x')
                const ratio = e.deltaY < 0 ? 1 / WHEEL_ZOOM_FACTOR : WHEEL_ZOOM_FACTOR
                zoomToWindow(u, cursorX - (cursorX - current.min) * ratio, cursorX + (current.max - cursorX) * ratio)
            }, { passive: false })
            // Shift + drag pans the visible window keeping its width
            u.over.addEventListener('mousemove', (e: MouseEvent) => {
                if (!panCleanupRef.current) u.over.style.cursor = (e.shiftKey && zoomRef.current) ? 'grab' : ''
            })
            u.over.addEventListener('mousedown', (e: MouseEvent) => {
                const start = zoomRef.current
                if (e.button !== 0 || !e.shiftKey || !start) return
                e.preventDefault()
                const startX = e.clientX
                const unitsPerPx = (start[1] - start[0]) / Math.max(1, u.over.clientWidth)
                const onMove = (ev: MouseEvent) => {
                    u.over.style.cursor = 'grabbing'
                    const shift = -(ev.clientX - startX) * unitsPerPx
                    zoomToWindow(u, start[0] + shift, start[1] + shift)
                }
                const finish = () => {
                    document.removeEventListener('mousemove', onMove)
                    document.removeEventListener('mouseup', finish)
                    panCleanupRef.current = null
                    u.over.style.cursor = ''
                }
                panCleanupRef.current = finish
                u.over.style.cursor = 'grabbing'
                document.addEventListener('mousemove', onMove)
                document.addEventListener('mouseup', finish)
            })
            u.over.addEventListener('dblclick', (e: MouseEvent) => {
                if (options.onDoubleClick?.(e, u)) return
                if (zoomRef.current) resetZoom()
            })
        })
    }, [resetZoom, zoomToWindow, panBy])

    useEffect(() => {
        resetZoom()
    }, [resetKey, resetZoom])

    useEffect(() => () => { panCleanupRef.current?.() }, [])

    return { zoomed, xRange, attach, resetZoom, zoomOut, panBy }
}

/** Props of the controls floating over the chart while it is zoomed. */
interface ZoomControlsProps {
    visible: boolean
    zoomOutLabel: string
    resetLabel: string
    panLeftLabel: string
    panRightLabel: string
    onZoomOut: () => void
    onReset: () => void
    /** Pan by a fraction of the visible width (negative = left). */
    onPan: (fraction: number) => void
}

/** Pan, "Zoom out" and "Reset zoom" controls floating over the top right corner of the chart (needs a positioned parent). */
export const ZoomControls: React.FC<ZoomControlsProps> = ({ visible, zoomOutLabel, resetLabel, panLeftLabel, panRightLabel, onZoomOut, onReset, onPan }) => {
    if (!visible) return null
    return <div style={{ position: 'absolute', top: 2, right: 8, zIndex: 1, display: 'flex', gap: '4px' }}>
        <IconButton name='angle-left' size='lg' tooltip={panLeftLabel} aria-label={panLeftLabel} onClick={() => onPan(-BUTTON_PAN_FRACTION)} />
        <IconButton name='angle-right' size='lg' tooltip={panRightLabel} aria-label={panRightLabel} onClick={() => onPan(BUTTON_PAN_FRACTION)} />
        <IconButton name='search-minus' size='lg' tooltip={zoomOutLabel} aria-label={zoomOutLabel} onClick={onZoomOut} />
        <IconButton name='expand-arrows' size='lg' tooltip={resetLabel} aria-label={resetLabel} onClick={onReset} />
    </div>
}

// Hover tooltip
// -----------------------------------------------------------------------------------------------------------------

/** One "● name: value" entry of the hover details. */
export interface HoverEntry {
    key: string
    /** Color of the series swatch. */
    color: string
    name: string
    /** Text after the name (value, "original → new", ...). */
    content: React.ReactNode
}

/** Position of the hover tooltip: client coordinates (px) of the cursor and the data index under it. */
export interface ChartTooltipState {
    idx: number
    x: number
    y: number
}

/**
 * State of the floating tooltip of a chart. `update` is meant for the uPlot `setCursor` hook and is stable, so it does
 * not rebuild the chart config. Updates are coalesced per animation frame to avoid re-rendering on every mouse move.
 * While `pinnedRef.current` is true (e.g. a point is being dragged) the tooltip stays where it was when the cursor
 * leaves the plot.
 */
export const useChartTooltip = () => {
    const [tooltip, setTooltip] = useState<ChartTooltipState | null>(null)
    const pinnedRef = useRef(false)
    const frameRef = useRef<number | null>(null)
    const pendingRef = useRef<ChartTooltipState | null>(null)

    const schedule = useCallback((next: ChartTooltipState | null) => {
        pendingRef.current = next
        if (frameRef.current !== null) return
        frameRef.current = requestAnimationFrame(() => {
            frameRef.current = null
            const pending = pendingRef.current
            setTooltip((prev) => (prev === pending || (prev && pending && prev.idx === pending.idx && prev.x === pending.x && prev.y === pending.y)) ? prev : pending)
        })
    }, [])

    const update = useCallback((u: uPlot) => {
        const { idx, left, top } = u.cursor
        if (idx == null || left == null || top == null || left < 0 || top < 0) {
            if (!pinnedRef.current) schedule(null)
            return
        }
        const rect = u.over.getBoundingClientRect()
        schedule({ idx, x: rect.left + left, y: rect.top + top })
    }, [schedule])

    const hide = useCallback(() => schedule(null), [schedule])

    useEffect(() => () => { if (frameRef.current !== null) cancelAnimationFrame(frameRef.current) }, [])

    return { tooltip, update, hide, pinnedRef }
}

/**
 * Floating details of the hovered X position, next to the cursor: the date and time followed by one entry per series.
 * Built with Grafana's `VizTooltipContainer` (it flips near the viewport edges) rendered in a `Portal`, so the panel
 * overflow or transforms never clip it.
 */
export const ChartTooltip: React.FC<{ tooltip: ChartTooltipState | null, time?: string, entries: HoverEntry[] }> = ({ tooltip, time, entries }) => {
    if (!tooltip || (time === undefined && entries.length === 0)) return null
    return <Portal>
        <VizTooltipContainer position={{ x: tooltip.x, y: tooltip.y }} offset={{ x: 12, y: 12 }}>
            <SeriesTable timestamp={time} series={entries.map((e) => ({ color: e.color, label: <span style={{ whiteSpace: 'nowrap' }}>{e.name}: {e.content}</span> }))} />
        </VizTooltipContainer>
    </Portal>
}

// Legend
// -----------------------------------------------------------------------------------------------------------------

/** Legend entry: a solid or dashed line sample, or a round marker (big or small), followed by its text. */
export const LegendEntry: React.FC<{ kind: 'solid' | 'dashed' | 'marker-big' | 'marker-small', color: string, text: string, dimmed?: boolean }> = ({ kind, color, text, dimmed }) => {
    const theme = useTheme2()
    const isMarker = kind === 'marker-big' || kind === 'marker-small'
    const markerSize = kind === 'marker-big' ? 12 : 8
    return <span style={{ display: 'inline-flex', alignItems: 'center', marginRight: '14px', color: theme.colors.text.primary, opacity: dimmed ? 0.4 : 1 }}>
        {isMarker
            ? <span style={{ display: 'inline-block', boxSizing: 'border-box', width: markerSize, height: markerSize, marginLeft: (22 - markerSize) / 2, marginRight: 5 + (22 - markerSize) / 2, borderRadius: '50%', backgroundColor: color, border: `2px solid ${theme.colors.text.primary}` }} />
            : <span style={{ display: 'inline-block', width: '22px', height: 0, marginRight: '5px', borderTop: `3px ${kind === 'dashed' ? 'dashed' : 'solid'} ${color}` }} />}
        {text}
    </span>
}
