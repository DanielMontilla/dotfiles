import type { ComponentProps } from '@solidjs/web'
import { omit } from 'solid-js'
import { cn } from '~/lib/utils'

export type InputProps = ComponentProps<'input'>

export function Input(props: InputProps) {
  const rest = omit(props, 'class')
  return (
    <input
      class={cn(
        'flex h-9 w-full rounded-md border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-500 transition-colors focus-visible:outline-none focus-visible:border-zinc-600 focus-visible:ring-2 focus-visible:ring-zinc-600/30 disabled:cursor-not-allowed disabled:opacity-50',
        props.class,
      )}
      {...rest}
    />
  )
}
