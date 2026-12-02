import React, { forwardRef, useRef, useState } from 'react'
import { Tooltip, useTheme2 } from '@grafana/ui'
import { ITag } from 'utils/types'

interface TriggerProps extends React.HTMLAttributes<HTMLDivElement> {
    hasTooltip: boolean
}

/** Tooltip makes its child keyboard focusable; without a text that would add useless tab stops between the inputs. */
const TooltipTrigger = forwardRef<HTMLDivElement, TriggerProps>(({ hasTooltip, tabIndex, ...rest }, ref) =>
    <div ref={ref} tabIndex={hasTooltip ? tabIndex : undefined} {...rest} />)
TooltipTrigger.displayName = 'TooltipTrigger'

const isTruncated = (element: HTMLElement | null): boolean => element !== null && element.scrollWidth > element.clientWidth

interface Props {
    /** Tag in the current format (see `migrateTag`) */
    tag: ITag
    /** The tag has no value yet: the name is shown in the error color */
    isMissingData: boolean
}

/** Id and name of a tag. Hovering shows the description (if any), and the full id or name when they are cut off. */
export const TagHeader: React.FC<Props> = ({ tag, isMissingData }) => {
    const theme = useTheme2()
    const idRef = useRef<HTMLParagraphElement>(null)
    const nameRef = useRef<HTMLParagraphElement>(null)
    const [truncated, setTruncated] = useState({ id: false, name: false })

    // Measured on hover/focus because it depends on the current width of the panel
    const measure = () => setTruncated({ id: isTruncated(idRef.current), name: isTruncated(nameRef.current) })

    const text = [truncated.id ? tag.id : undefined, truncated.name ? tag.name : undefined, tag.description?.trim()].filter((t) => !!t).join('\n')

    return <Tooltip content={<span style={{ whiteSpace: 'pre-line' }}>{text}</span>} placement='top-start' show={text === '' ? false : undefined}>
        <TooltipTrigger hasTooltip={text !== ''} onMouseEnter={measure} onFocus={measure}>
            <p ref={idRef} className='noSpaceBottom id wrap-hidden' style={{ color: theme.colors.text.secondary }}>{tag.id}</p>
            <p ref={nameRef} className='noSpaceBottom description wrap-hidden' style={{ color: isMissingData ? theme.colors.error.text : theme.colors.text.primary }}>{(tag.name) ? tag.name : <br />}</p>
        </TooltipTrigger>
    </Tooltip>
}
