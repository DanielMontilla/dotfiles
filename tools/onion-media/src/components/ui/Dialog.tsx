import { Dialog as KDialog } from '@kobalte/core/dialog'
import type { ParentProps } from 'solid-js'
import { Show } from 'solid-js'
import { XIcon } from '~/components/Icons'
import { cn } from '~/lib/utils'

export interface DialogProps extends ParentProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title?: string
  description?: string
  class?: string
  contentClass?: string
  hideClose?: boolean
}

export function Dialog(props: DialogProps) {
  return (
    <KDialog open={props.open} onOpenChange={props.onOpenChange}>
      <KDialog.Portal>
        <KDialog.Overlay class="dialog-overlay fixed inset-0 z-50 bg-black/75 backdrop-blur-xs" />
        <div class="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 pointer-events-none">
          <KDialog.Content
            class={cn(
              'dialog-content pointer-events-auto relative flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 text-zinc-100 shadow-2xl shadow-black/70 focus:outline-none',
              props.class,
            )}
          >
            <Show when={props.title || !props.hideClose}>
              <div class="flex shrink-0 items-start justify-between gap-3 border-b border-zinc-800/80 px-5 py-3.5">
                <div class="min-w-0">
                  <Show when={props.title}>
                    <KDialog.Title class="text-sm font-semibold text-zinc-100 truncate">
                      {props.title}
                    </KDialog.Title>
                  </Show>
                  <Show when={props.description}>
                    <KDialog.Description class="mt-0.5 text-xs text-zinc-400">
                      {props.description}
                    </KDialog.Description>
                  </Show>
                </div>
                <Show when={!props.hideClose}>
                  <KDialog.CloseButton
                    aria-label="Close dialog"
                    class="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-zinc-400 transition-all duration-150 hover:bg-zinc-900 hover:text-zinc-100 active:scale-95 cursor-pointer"
                  >
                    <XIcon class="size-4" />
                  </KDialog.CloseButton>
                </Show>
              </div>
            </Show>
            <div class={cn('flex-1 overflow-y-auto px-5 py-4', props.contentClass)}>
              {props.children}
            </div>
          </KDialog.Content>
        </div>
      </KDialog.Portal>
    </KDialog>
  )
}
