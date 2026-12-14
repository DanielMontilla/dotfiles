import type { ComponentProps } from '@solidjs/web'
import { cva, type VariantProps } from 'class-variance-authority'
import { omit } from 'solid-js'
import { cn } from '~/lib/utils'

export const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium leading-tight tracking-wide whitespace-nowrap border',
  {
    variants: {
      variant: {
        default: 'border-zinc-800 bg-zinc-900 text-zinc-300',
        muted: 'border-zinc-800/70 bg-zinc-900/60 text-zinc-400',
        bright: 'border-zinc-700 bg-zinc-100 text-zinc-950',
        emerald: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
        sky: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
        amber: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
        violet: 'border-violet-500/30 bg-violet-500/10 text-violet-300',
        rose: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)

export type BadgeProps = ComponentProps<'span'> &
  VariantProps<typeof badgeVariants>

export function Badge(props: BadgeProps) {
  const rest = omit(props, 'variant', 'class')
  return (
    <span
      class={cn(badgeVariants({ variant: props.variant }), props.class)}
      {...rest}
    />
  )
}
