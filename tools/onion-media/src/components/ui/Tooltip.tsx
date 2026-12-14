import { Tooltip as KTooltip } from '@kobalte/core/tooltip'
import type { JSX } from '@solidjs/web'
import type { ParentProps } from 'solid-js'
import { cn } from '~/lib/utils'

export interface TooltipProps extends ParentProps {
  content: JSX.Element | string
  placement?: 'top' | 'bottom' | 'left' | 'right'
  openDelay?: number
  closeDelay?: number
  class?: string
}

export function Tooltip(props: TooltipProps) {
  return (
    <KTooltip
      openDelay={props.openDelay ?? 180}
      closeDelay={props.closeDelay ?? 80}
      placement={props.placement ?? 'top'}
      gutter={6}
    >
      <KTooltip.Trigger as="span" class="inline-flex">
        {props.children}
      </KTooltip.Trigger>
      <KTooltip.Portal>
        <KTooltip.Content
          class={cn(
            'tooltip-content z-[60] max-w-xs rounded-md border border-zinc-700/80 bg-zinc-900/95 px-2.5 py-1.5 text-[11px] leading-snug text-zinc-100 shadow-xl shadow-black/60 backdrop-blur-sm select-none',
            props.class,
          )}
        >
          {props.content}
        </KTooltip.Content>
      </KTooltip.Portal>
    </KTooltip>
  )
}
