import type { ComponentProps } from '@solidjs/web'
import { cva, type VariantProps } from 'class-variance-authority'
import { omit } from 'solid-js'
import { cn } from '~/lib/utils'

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-500/70 disabled:pointer-events-none disabled:opacity-45 cursor-pointer select-none',
  {
    variants: {
      variant: {
        primary: 'bg-zinc-100 text-zinc-950 hover:bg-white shadow-xs',
        secondary:
          'bg-zinc-800/90 text-zinc-100 border border-zinc-700/80 hover:bg-zinc-800 hover:border-zinc-600',
        outline:
          'border border-zinc-800 bg-transparent text-zinc-200 hover:bg-zinc-900 hover:text-zinc-50 hover:border-zinc-700',
        ghost: 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100',
        destructive:
          'bg-red-500/15 text-red-400 border border-red-500/30 hover:bg-red-500/25 hover:text-red-300',
        destructiveSolid:
          'bg-red-600 text-zinc-50 hover:bg-red-500 shadow-xs',
      },
      size: {
        xs: 'h-7 px-2 text-xs rounded',
        sm: 'h-8 px-2.5 text-xs',
        md: 'h-9 px-3.5 text-sm',
        lg: 'h-10 px-4 text-sm',
        icon: 'size-8 p-0',
      },
    },
    defaultVariants: {
      variant: 'secondary',
      size: 'md',
    },
  },
)

export type ButtonProps = ComponentProps<'button'> &
  VariantProps<typeof buttonVariants>

export function Button(props: ButtonProps) {
  const rest = omit(props, 'variant', 'size', 'class', 'type')
  return (
    <button
      type={props.type ?? 'button'}
      class={cn(
        buttonVariants({ variant: props.variant, size: props.size }),
        props.class,
      )}
      {...rest}
    />
  )
}
