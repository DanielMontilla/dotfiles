import { cn } from '~/lib/utils'

export interface ProgressProps {
  /** Value between 0 and 100 */
  value: number
  class?: string
  barClass?: string
}

export function Progress(props: ProgressProps) {
  const clamped = () => Math.max(0, Math.min(100, Number.isFinite(props.value) ? props.value : 0))
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped())}
      class={cn('h-1.5 w-full overflow-hidden rounded-full bg-zinc-800/90', props.class)}
    >
      <div
        class={cn('h-full rounded-full bg-zinc-100 transition-all duration-300', props.barClass)}
        style={{ width: `${clamped()}%` }}
      />
    </div>
  )
}
