import { isServer } from '@solidjs/web'
import {
  Virtualizer,
  elementScroll,
  observeElementOffset,
  observeElementRect,
  observeWindowOffset,
  observeWindowRect,
  windowScroll,
  type PartialKeys,
  type VirtualizerOptions,
} from '@tanstack/virtual-core'
import { createEffect, createSignal, onSettled } from 'solid-js'

function createVirtualizerBase<
  TScrollElement extends Element | Window,
  TItemElement extends Element,
>(
  getOptions: () => VirtualizerOptions<TScrollElement, TItemElement>,
): () => Virtualizer<TScrollElement, TItemElement> {
  const initialOptions = getOptions()
  const instance = new Virtualizer<TScrollElement, TItemElement>({
    ...initialOptions,
    onChange: (inst, sync) => {
      setTick((t) => t + 1)
      getOptions().onChange?.(inst, sync)
    },
  })

  // Version signal that notifies Solid 2.0 subscribers whenever TanStack Virtual updates
  const [tick, setTick] = createSignal(0)

  onSettled(() => {
    if (isServer) return
    const cleanup = instance._didMount()
    instance._willUpdate()
    setTick((t) => t + 1)
    return () => {
      cleanup?.()
    }
  })

  // Re-sync reactive options (count, scroll element, estimateSize, lanes, etc.)
  createEffect(
    () => {
      const opts = getOptions()
      const scrollEl = opts.getScrollElement()
      return { opts, scrollEl }
    },
    ({ opts }) => {
      if (isServer) return
      const prevOnChange = opts.onChange
      instance.setOptions({
        ...opts,
        onChange: (inst, sync) => {
          setTick((t) => t + 1)
          prevOnChange?.(inst, sync)
        },
      })
      instance._willUpdate()
      instance.measure()
      setTick((t) => t + 1)
    },
  )

  return () => {
    tick()
    return instance
  }
}

export function createVirtualizer<
  TScrollElement extends Element,
  TItemElement extends Element = HTMLElement,
>(
  getOptions: () => PartialKeys<
    VirtualizerOptions<TScrollElement, TItemElement>,
    'observeElementRect' | 'observeElementOffset' | 'scrollToFn'
  >,
) {
  return createVirtualizerBase<TScrollElement, TItemElement>(() => ({
    observeElementRect,
    observeElementOffset,
    scrollToFn: elementScroll,
    ...getOptions(),
  }))
}

export function createWindowVirtualizer<
  TItemElement extends Element = HTMLElement,
>(
  getOptions: () => PartialKeys<
    VirtualizerOptions<Window, TItemElement>,
    | 'getScrollElement'
    | 'observeElementRect'
    | 'observeElementOffset'
    | 'scrollToFn'
  >,
) {
  return createVirtualizerBase<Window, TItemElement>(() => ({
    getScrollElement: () => (typeof window !== 'undefined' ? window : null),
    observeElementRect: observeWindowRect,
    observeElementOffset: observeWindowOffset,
    scrollToFn: windowScroll,
    initialOffset: () => (typeof window !== 'undefined' ? window.scrollY : 0),
    ...getOptions(),
  }))
}
