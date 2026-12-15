import React, { useContext, useMemo, useRef, useState } from 'react'
import type uPlot from 'uplot'
import { colorManipulator } from '@grafana/data'
import { AxisPlacement, ScaleDirection, ScaleOrientation, VisibilityMode } from '@grafana/schema'
import { Tooltip, UPlotChart, UPlotConfigBuilder, useTheme2 } from '@grafana/ui'
import { Context, getTagDescription, getTagLabel } from 'utils/utils'
import { CHART_TIME_ZONE, ChartTooltip, formatChartTime, formatNumber, HoverEntry, LegendEntry, timeAxisConfig, useChartTooltip, useXZoom, ZoomControls } from 'components/timeSeriesChartCommon'
import { getEffectiveSeries } from 'utils/datasources/timeSeries'
import { CHART_AREA_MIN_HEIGHT_PX, getChartAreaStyle, PANEL_SECTION_BOTTOM_GAP_PX, useElementSize, usePanelSectionSizing } from 'utils/useElementSize'
import { idDefault, idNew } from 'utils/constants'
import { IDataCollection, IModel, IResult, IResultByConnection } from 'utils/types'

interface Props {
    /** Time series model (used to pick the input lines shown as context). */
    model?: IModel
    /** Collection with the predicted `results` (scenarios `idDefault` and `idNew`). */
    collection: IDataCollection
    /** Ids of the connections to draw. An empty list draws every connection. */
    activeConnectionIds: string[]
}

/** Input line drawn as context, on its own hidden scale. */
interface ContextLine {
    tagId: string
    color: string
    values: Array<number | null>
}

/** One line of the result chart. */
interface ResultLine {
    key: string
    connectionName: string
    scenario: 'default' | 'new'
    color: string
    /** Value per X position of the chart (null where the line has no point). */
    values: Array<number | null>
}

/**
 * Timestamps (epoch ms) of a predicted series. When the model does not return its own timestamps the prediction is
 * aligned with the last K input timestamps (K <= N). Returns undefined when it cannot be aligned (K > N).
 */
const alignSeriesTimestamps = (series: { values: number[], timestamps?: number[] }, inputTimestamps: number[]): number[] | undefined => {
    if (series.timestamps && series.timestamps.length === series.values.length) return series.timestamps
    if (series.values.length <= inputTimestamps.length) return inputTimestamps.slice(inputTimestamps.length - series.values.length)
    return undefined
}

/**
 * Chart of the predictions of a time series model: for every active connection the prediction with the original data
 * (dashed) and with the modified data (solid), both with the same color. Every visible input line can be drawn as
 * context (thin, same color per tag as the Modify data chart, each on its own hidden scale); all start hidden and the
 * user enables them from their chips. The X axis can be zoomed by dragging over it.
 */
export const TimeSeriesResultPlot: React.FC<Props> = ({ model, collection, activeConnectionIds }) => {

    const theme = useTheme2()
    const context = useContext(Context)
    const msgs = context.messages._panel._timeSeries

    // Input lines the user enabled through their legend chip (tag ids); none at the beginning
    const [shownInputs, setShownInputs] = useState<string[]>([])
    const chartTooltip = useChartTooltip()
    const hoverIdx = chartTooltip.tooltip?.idx ?? null
    // Same sizing policy as Modify data (see `usePanelSectionSizing`): wide = fill to the panel bottom, stacked = natural height
    const sectionRef = useRef<HTMLDivElement>(null)
    const chartAreaRef = useRef<HTMLDivElement>(null)
    const sizing = usePanelSectionSizing(sectionRef, PANEL_SECTION_BOTTOM_GAP_PX)
    const chartSize = useElementSize(chartAreaRef)
    const zoom = useXZoom(collection.id)

    const plot = useMemo(() => {
        const inputTimestamps = collection.timestamps ?? []
        const defaultResult = collection.results?.find((r: IResult) => r.id === idDefault)
        const newResult = collection.results?.find((r: IResult) => r.id === idNew)
        const palette = theme.visualization.palette

        const connections: IResultByConnection[] = (defaultResult?.result ?? newResult?.result ?? [])
            .filter((c) => activeConnectionIds.length === 0 || activeConnectionIds.includes(c.connectionId))

        // Every drawn series with the X positions it covers (epoch ms, or point indexes when it cannot be aligned)
        const raw: Array<{ key: string, connectionName: string, scenario: 'default' | 'new', color: string, xs: number[], values: number[] }> = []
        let byIndex = false
        connections.forEach((conn, connIdx) => {
            // Offset by the number of tags so predictions never share a color with the input context lines
            const color = theme.visualization.getColorByName(palette[((model?.tags.length ?? 0) + connIdx) % palette.length])
            const scenarios: Array<['default' | 'new', IResult | undefined]> = [['default', defaultResult], ['new', newResult]]
            scenarios.forEach(([scenario, res]) => {
                const item = res?.result.find((c) => c.connectionId === conn.connectionId)
                if (!item?.series) return
                const scenarioTimestamps = res?.timestamps ?? inputTimestamps
                const xs = alignSeriesTimestamps(item.series, scenarioTimestamps)
                if (!xs) byIndex = true
                raw.push({ key: conn.connectionId + ':' + scenario, connectionName: conn.connectionName ?? conn.connectionId, scenario, color, xs: xs ?? item.series.values.map((_, i) => i), values: item.series.values })
            })
        })

        // In index mode every series is plotted against the point index (a time axis would be misleading)
        const seriesXs = byIndex ? raw.map((r) => r.values.map((_, i) => i)) : raw.map((r) => r.xs)

        // Input lines used as context: every visible tag with a series of the right length. The color depends on the
        // tag order in the model, like in the Modify data chart, so lines can be recognised across steps.
        const contextSources = (!byIndex && model)
            ? model.tags.flatMap((tag, order) => {
                if (tag.visible === false) return []
                const tagData = collection.data.find((d) => d.id === tag.id)
                if (!tagData || tagData.raw_values?.length !== inputTimestamps.length) return []
                return [{ tagId: tag.id, color: theme.visualization.getColorByName(palette[order % palette.length]), values: getEffectiveSeries(tagData, inputTimestamps, undefined, tag) }]
            })
            : []
        const contextCandidates = contextSources.map((c) => ({ tagId: c.tagId, color: c.color }))
        const shownSources = contextSources.filter((c) => shownInputs.includes(c.tagId))

        const xSet = new Set<number>()
        seriesXs.forEach((xs) => xs.forEach((x) => xSet.add(x)))
        if (shownSources.length > 0) inputTimestamps.forEach((t) => xSet.add(t))
        const xAxis = Array.from(xSet).sort((a, b) => a - b)
        const position = new Map<number, number>(xAxis.map((x, i) => [x, i]))

        const place = (xs: number[], values: number[]): Array<number | null> => {
            const out: Array<number | null> = xAxis.map(() => null)
            xs.forEach((x, i) => { out[position.get(x) as number] = values[i] })
            return out
        }

        const lines: ResultLine[] = raw.map((r, i) => ({ key: r.key, connectionName: r.connectionName, scenario: r.scenario, color: r.color, values: place(seriesXs[i], r.values) }))
        const contextLines: ContextLine[] = shownSources.map((c) => ({ tagId: c.tagId, color: c.color, values: place(inputTimestamps, c.values) }))

        return { lines, contextLines, contextCandidates, xAxis, byIndex }
    }, [collection, model, activeConnectionIds, shownInputs, theme])

    const data: uPlot.AlignedData = useMemo(() => {
        const x = plot.byIndex ? plot.xAxis : plot.xAxis.map((t) => t / 1000)
        return [x, ...plot.contextLines.map((l) => l.values), ...plot.lines.map((l) => l.values)] as uPlot.AlignedData
    }, [plot])

    const config = useMemo(() => {
        const builder = new UPlotConfigBuilder(CHART_TIME_ZONE)
        builder.addScale({ scaleKey: 'x', isTime: !plot.byIndex, orientation: ScaleOrientation.Horizontal, direction: ScaleDirection.Right, range: zoom.xRange })
        builder.addAxis({ scaleKey: 'x', isTime: !plot.byIndex, placement: AxisPlacement.Bottom, theme, timeZone: CHART_TIME_ZONE, ...(plot.byIndex ? {} : timeAxisConfig) })
        builder.addScale({ scaleKey: 'y', orientation: ScaleOrientation.Vertical, direction: ScaleDirection.Up })
        builder.addAxis({ scaleKey: 'y', placement: AxisPlacement.Left, theme })

        plot.contextLines.forEach((l) => {
            // Own hidden scale per input line: magnitudes differ a lot between tags and from the prediction
            const scaleKey = `context-${l.tagId}`
            builder.addScale({ scaleKey, orientation: ScaleOrientation.Vertical, direction: ScaleDirection.Up })
            builder.addSeries({ scaleKey, theme, lineColor: colorManipulator.alpha(l.color, 0.5), lineWidth: 1, showPoints: VisibilityMode.Never, spanNulls: true })
        })
        plot.lines.forEach((l) => {
            builder.addSeries({
                scaleKey: 'y',
                theme,
                lineColor: l.color,
                lineWidth: 2,
                lineStyle: l.scenario === 'default' ? { fill: 'dash', dash: [8, 6] } : { fill: 'solid' },
                showPoints: VisibilityMode.Auto,
                pointSize: 5,
                spanNulls: true
            })
        })
        zoom.attach(builder)
        builder.addHook('setCursor', chartTooltip.update)
        return builder
    }, [plot, theme, zoom.attach, zoom.xRange, chartTooltip.update])

    /** Hover tooltip: time, then every visible connection (default → new and delta) and the enabled input lines. */
    const hoverTime = (hoverIdx !== null && hoverIdx < plot.xAxis.length) ? (plot.byIndex ? String(plot.xAxis[hoverIdx]) : formatChartTime(plot.xAxis[hoverIdx])) : undefined
    // Only for display: lines are always identified by the tag id
    const lineLabel = (tagId: string) => {
        const tag = model?.tags.find((t) => t.id === tagId)
        return tag ? getTagLabel(tag) : tagId
    }

    const hoverEntries = (): HoverEntry[] => {
        if (hoverTime === undefined || hoverIdx === null) return []
        const byConnection = new Map<string, { name: string, color: string, def?: number | null, nw?: number | null }>()
        plot.lines.forEach((l) => {
            const entry = byConnection.get(l.connectionName) ?? { name: l.connectionName, color: l.color }
            if (l.scenario === 'default') entry.def = l.values[hoverIdx]
            else entry.nw = l.values[hoverIdx]
            byConnection.set(l.connectionName, entry)
        })
        const connectionEntries: HoverEntry[] = Array.from(byConnection.values()).map((e) => {
            const hasBoth = typeof e.def === 'number' && typeof e.nw === 'number'
            return {
                key: 'connection-' + e.name,
                color: e.color,
                name: e.name,
                content: <>
                    {typeof e.def === 'number' ? formatNumber(e.def) : '-'} → {typeof e.nw === 'number' ? formatNumber(e.nw) : '-'}
                    {hasBoth && <span style={{ color: theme.colors.warning.text, marginLeft: '4px' }} title={msgs.delta}>(Δ {formatNumber((e.nw as number) - (e.def as number))})</span>}
                </>
            }
        })
        const inputEntries: HoverEntry[] = plot.contextLines.map((l) => {
            const value = l.values[hoverIdx]
            return { key: 'input-' + l.tagId, color: l.color, name: lineLabel(l.tagId), content: typeof value === 'number' ? formatNumber(value) : '-' }
        })
        return [...connectionEntries, ...inputEntries]
    }

    const legendItem = (color: string, dashed: boolean, text: string, key: string) => <LegendEntry key={key} kind={dashed ? 'dashed' : 'solid'} color={color} text={text} />

    const toggleInputLine = (tagId: string) => setShownInputs((prev) => prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId])

    const inputChip = (tagId: string, color: string) => {
        const hidden = !shownInputs.includes(tagId)
        const tag = model?.tags?.find((t) => t.id === tagId)
        const description = tag ? getTagDescription(tag) : ''
        return <Tooltip key={'context-' + tagId} show={description === '' ? false : undefined} content={description}><button type='button' aria-pressed={!hidden} onClick={() => toggleInputLine(tagId)}
            style={{ display: 'inline-flex', alignItems: 'center', marginRight: '10px', padding: 0, background: 'none', border: 'none', cursor: 'pointer', fontSize: theme.typography.bodySmall.fontSize, color: hidden ? theme.colors.text.disabled : theme.colors.text.secondary, fontWeight: hidden ? theme.typography.fontWeightRegular : theme.typography.fontWeightBold }}>
            <span style={{ display: 'inline-block', width: '14px', height: 0, marginRight: '4px', borderTop: `2px solid ${colorManipulator.alpha(color, hidden ? 0.25 : 0.6)}` }} />
            {lineLabel(tagId)}
        </button></Tooltip>
    }

    const sectionStyle: React.CSSProperties = {
        display: 'flex', flexDirection: 'column', gap: theme.spacing(1), minHeight: sizing.wide ? sizing.cardMinHeight : undefined, boxSizing: 'border-box', minWidth: 0,
        width: '100%', padding: theme.spacing(1.5)
    }

    if (plot.lines.length === 0) {
        return <div ref={sectionRef} style={sectionStyle}>
            <p style={{ color: theme.colors.text.secondary }}>{activeConnectionIds.length === 0 ? msgs.noSeries : msgs.noConnectionSelected}</p>
            <div ref={chartAreaRef} style={{ flex: '1 1 0', minHeight: 0 }} />
        </div>
    }

    return <div ref={sectionRef} style={sectionStyle}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', flexShrink: 0 }}>
            {plot.lines.map((l) => legendItem(l.color, l.scenario === 'default', `${l.connectionName} (${l.scenario === 'default' ? msgs.withOriginalData : msgs.withModifiedData})`, l.key))}
            {plot.contextCandidates.length > 0 && <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', flexBasis: '100%', maxHeight: '48px', overflowY: 'auto', marginTop: '8px' }}>
                <span style={{ marginRight: '8px', color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize }}>{msgs.inputLinesLabel}</span>
                {plot.contextCandidates.map((c) => inputChip(c.tagId, c.color))}
            </div>}
        </div>
        {plot.byIndex && <p style={{ color: theme.colors.warning.text, fontSize: theme.typography.bodySmall.fontSize, flexShrink: 0 }}>{msgs.alignedByIndex}</p>}
        <div ref={chartAreaRef} style={getChartAreaStyle(sizing)}>
            {/* Absolute so the canvas never sets the intrinsic width of the ancestors (a stale width would keep the layout wide) */}
            <div style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' }}>
                <UPlotChart data={data} config={config} width={Math.max(100, chartSize.width)} height={Math.max(CHART_AREA_MIN_HEIGHT_PX, chartSize.height)} />
                <ZoomControls visible={zoom.zoomed} zoomOutLabel={msgs.zoomOut} resetLabel={msgs.resetZoom} onZoomOut={zoom.zoomOut} onReset={zoom.resetZoom}
                    panLeftLabel={msgs.panLeft} panRightLabel={msgs.panRight} onPan={zoom.panBy} />
            </div>
        </div>
        <ChartTooltip tooltip={chartTooltip.tooltip} time={hoverTime} entries={hoverEntries()} />
    </div>
}
