import React, { RefObject, useLayoutEffect, useState } from 'react'

/** Selector of the root panel container (see `main.tsx`), whose height is the space available for the sections. */
const PANEL_ROOT_SELECTOR = '.scrollMain'

/**
 * Space (CSS px) kept free between the bottom of a section card and the bottom of the panel. It is shared by every
 * section that fills the panel (Modify data, Results) so their outer card bottoms always end on the same line.
 */
export const PANEL_SECTION_BOTTOM_GAP_PX = 0

/**
 * Observes the content box of an element and returns its current size (CSS px). It is meant for elements whose size
 * does not depend on their own content (e.g. `flex: 1; min-height: 0`), otherwise it would create a resize loop.
 *
 * @param ref Element to observe. It must be rendered on the first render of the component.
 */
export const useElementSize = (ref: RefObject<HTMLElement>): { width: number, height: number } => {
    const [size, setSize] = useState({ width: 0, height: 0 })

    useLayoutEffect(() => {
        const element = ref.current
        if (!element) return
        const update = () => {
            const next = { width: element.clientWidth, height: element.clientHeight }
            setSize((prev) => (prev.width === next.width && prev.height === next.height) ? prev : next)
        }
        update()
        const observer = new ResizeObserver(update)
        observer.observe(element)
        return () => observer.disconnect()
    }, [ref])

    return size
}

/**
 * Width (CSS px) of the panel root from which the step sections are laid side by side. It must match the
 * `@container (min-width: ...)` rule of `css/grid.css` (the container is the panel root `.scrollMain`).
 */
export const WIDE_LAYOUT_MIN_WIDTH_PX = 900

/** Minimum height (CSS px) of the chart area of a section so the chart, its axes and hints stay usable. */
export const CHART_AREA_MIN_HEIGHT_PX = 220
/** Bounds (CSS px) of the fixed chart height used in the stacked (narrow) layout. */
const STACKED_CHART_MIN_HEIGHT_PX = 240
const STACKED_CHART_MAX_HEIGHT_PX = 360
/** Fraction of the panel height used by the chart in the stacked layout (before clamping). */
const STACKED_CHART_PANEL_FRACTION = 0.5

/** How a section card must be sized inside the panel. */
export interface PanelSectionSizing {
    /** True when the sections are laid side by side (wide layout). */
    wide: boolean
    /** Wide layout: height from the top of the card to the panel bottom, used as the card `minHeight` (0 when stacked). */
    cardMinHeight: number
    /** Stacked layout: fixed height of the chart area. */
    stackedChartHeight: number
}

/**
 * Sizing policy shared by the time series cards (Modify data, Results) so they behave consistently.
 *  - Wide layout: the card fills down to the panel bottom (`cardMinHeight`) and the chart area takes the free space, never
 *    below `CHART_AREA_MIN_HEIGHT_PX`; if that does not fit the card grows (the panel scrolls) instead of clipping.
 *  - Stacked layout: the card keeps its natural height and the chart has a fixed, comfortable height.
 * It is re-measured after every render and when the panel is resized.
 *
 * @param ref Element that starts the section.
 * @param bottomGap Space (CSS px) kept free below the section (wide layout).
 */
export const usePanelSectionSizing = (ref: RefObject<HTMLElement>, bottomGap: number): PanelSectionSizing => {
    const [sizing, setSizing] = useState<PanelSectionSizing>({ wide: false, cardMinHeight: 0, stackedChartHeight: STACKED_CHART_MIN_HEIGHT_PX })

    const measure = () => {
        const element = ref.current
        const root = element?.closest<HTMLElement>(PANEL_ROOT_SELECTOR)
        if (!element || !root) return
        const style = getComputedStyle(root)
        // The container query is evaluated against the content box of the root
        const contentWidth = root.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0)
        const wide = contentWidth >= WIDE_LAYOUT_MIN_WIDTH_PX
        const top = element.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop
        const next: PanelSectionSizing = {
            wide,
            cardMinHeight: wide ? Math.max(0, Math.floor(root.clientHeight - top - bottomGap)) : 0,
            stackedChartHeight: Math.min(STACKED_CHART_MAX_HEIGHT_PX, Math.max(STACKED_CHART_MIN_HEIGHT_PX, Math.round(root.clientHeight * STACKED_CHART_PANEL_FRACTION)))
        }
        setSizing((prev) => (prev.wide === next.wide && prev.cardMinHeight === next.cardMinHeight && prev.stackedChartHeight === next.stackedChartHeight) ? prev : next)
    }

    // Layout shifts caused by other sections (rows above this one) are caught by measuring after every render
    useLayoutEffect(measure)

    useLayoutEffect(() => {
        const root = ref.current?.closest<HTMLElement>(PANEL_ROOT_SELECTOR)
        if (!root) return
        const observer = new ResizeObserver(measure)
        observer.observe(root)
        return () => observer.disconnect()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ref, bottomGap])

    return sizing
}

/**
 * Style of the element that wraps a chart (or list) according to the sizing policy. The wrapper itself bounds the chart
 * (`minWidth: 0`, `overflow: hidden`) and the chart is placed absolutely inside it, so the canvas never contributes to the
 * intrinsic width of the ancestors and a stale canvas width can not keep the layout wide after a shrink.
 */
export const getChartAreaStyle = (sizing: PanelSectionSizing): React.CSSProperties => ({
    position: 'relative',
    width: '100%',
    minWidth: 0,
    overflow: 'hidden',
    ...(sizing.wide
        ? { flex: '1 1 0', minHeight: CHART_AREA_MIN_HEIGHT_PX }
        : { flex: '0 0 auto', height: sizing.stackedChartHeight })
})
