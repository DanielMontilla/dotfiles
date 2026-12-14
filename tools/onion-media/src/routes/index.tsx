import { useAtomValue } from '@effect/atom-solid'
import { isServer } from '@solidjs/web'
import { createFileRoute } from '@tanstack/solid-router'
import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  onSettled,
} from 'solid-js'
import {
  resultData,
  resultError,
  resultIsFetching,
  resultIsInitialLoading,
  searchAtom,
} from '~/client/atoms'
import {
  FilmIcon,
  LoaderIcon,
  SearchIcon,
  TvIcon,
  XIcon,
} from '~/components/Icons'
import { ReleaseModal } from '~/components/ReleaseModal'
import { Badge } from '~/components/ui/Badge'
import { Tooltip } from '~/components/ui/Tooltip'
import type { CatalogItem, MediaType } from '~/lib/types'
import { cn } from '~/lib/utils'
import { createWindowVirtualizer } from '~/lib/virtual'

type FilterMediaType = 'all' | MediaType

const TYPE_OPTIONS: { id: FilterMediaType; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'movie', label: 'Movies' },
  { id: 'series', label: 'TV' },
]

function getGridCols(width: number): number {
  if (width >= 1024) return 6
  if (width >= 768) return 5
  if (width >= 640) return 3
  return 2
}

export const Route = createFileRoute('/')({
  component: SearchPage,
})

function SearchPage() {
  const [query, setQuery] = createSignal('')
  const [debouncedQuery, setDebouncedQuery] = createSignal('')
  const [mediaType, setMediaType] = createSignal<FilterMediaType>('all')

  const [selectedItem, setSelectedItem] = createSignal<CatalogItem | null>(null)

  const searchRes = useAtomValue(() =>
    searchAtom(`${mediaType()}|${debouncedQuery()}`),
  )

  const items = createMemo<CatalogItem[]>(() => resultData(searchRes()) ?? [])
  const loading = createMemo(() => resultIsInitialLoading(searchRes()))
  const fetching = createMemo(() => resultIsFetching(searchRes()))
  const error = createMemo(() => resultError(searchRes()))

  const [cols, setCols] = createSignal(6)
  const [scrollMargin, setScrollMargin] = createSignal(0)

  let searchInputRef: HTMLInputElement | undefined
  let gridContainerRef: HTMLDivElement | undefined

  // Track responsive grid columns and scroll margin + "/" shortcut to focus search
  onSettled(() => {
    if (isServer) return

    const updateLayout = () => {
      setCols(getGridCols(window.innerWidth))
      if (gridContainerRef) {
        setScrollMargin(gridContainerRef.offsetTop)
      }
    }
    updateLayout()

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return
      }
      e.preventDefault()
      searchInputRef?.focus()
    }

    window.addEventListener('resize', updateLayout)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('resize', updateLayout)
      window.removeEventListener('keydown', onKeyDown)
    }
  })

  // Keep window virtualizer scroll margin synced when grid mounts or banners appear
  createEffect(
    () => `${items().length > 0}|${error() ?? ''}`,
    () => {
      if (isServer) return
      if (gridContainerRef) {
        setScrollMargin(gridContainerRef.offsetTop)
      }
    },
  )

  // Debounce live search query
  createEffect(
    () => query(),
    (raw) => {
      if (isServer) return
      const trimmed = raw.trim()
      const delay = trimmed.length === 0 ? 0 : 280
      const timer = window.setTimeout(() => {
        setDebouncedQuery(trimmed)
      }, delay)
      return () => window.clearTimeout(timer)
    },
  )

  const rows = createMemo(() => {
    const list = items()
    const colCount = cols()
    const chunked: CatalogItem[][] = []
    for (let i = 0; i < list.length; i += colCount) {
      chunked.push(list.slice(i, i + colCount))
    }
    return chunked
  })

  const gridVirtualizer = createWindowVirtualizer(() => ({
    count: rows().length,
    getScrollElement: () => (typeof window !== 'undefined' ? window : null),
    estimateSize: () => 310,
    overscan: 3,
    scrollMargin: scrollMargin(),
  }))

  const handleSubmit = (e: SubmitEvent) => {
    e.preventDefault()
    setDebouncedQuery(query().trim())
  }

  return (
    <div class="w-full space-y-6">
      {/* Search bar + type segmented control */}
      <div class="flex flex-col gap-3 sm:flex-row sm:items-center">
        <form onSubmit={handleSubmit} class="relative flex-1">
          <SearchIcon class="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-zinc-500" />
          <input
            ref={(el) => {
              searchInputRef = el
            }}
            type="search"
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
            placeholder="Search movies or TV shows..."
            autocomplete="off"
            spellcheck="false"
            class="h-11 w-full rounded-lg border border-zinc-800 bg-zinc-900/70 pl-10 pr-16 text-sm text-zinc-100 placeholder:text-zinc-500 transition-colors focus:border-zinc-600 focus:outline-none focus:ring-2 focus:ring-zinc-600/30"
          />
          <div class="absolute right-2.5 top-1/2 flex -translate-y-1/2 items-center gap-1.5">
            <Show when={fetching()}>
              <LoaderIcon class="size-3.5 text-zinc-500" />
            </Show>
            <Show
              when={query().length > 0}
              fallback={
                <Tooltip content="Press / to focus search" placement="bottom">
                  <kbd class="hidden sm:inline-flex h-5 items-center rounded border border-zinc-800 bg-zinc-900 px-1.5 font-mono text-[10px] text-zinc-500 cursor-default">
                    /
                  </kbd>
                </Tooltip>
              }
            >
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  setQuery('')
                  setDebouncedQuery('')
                  searchInputRef?.focus()
                }}
                class="inline-flex size-6 items-center justify-center rounded text-zinc-400 transition-all duration-150 hover:bg-zinc-800 hover:text-zinc-100 active:scale-[0.98] cursor-pointer"
              >
                <XIcon class="size-3.5" />
              </button>
            </Show>
          </div>
        </form>

        <div
          role="group"
          aria-label="Media type filter"
          class="inline-flex h-11 shrink-0 items-center rounded-lg border border-zinc-800 bg-zinc-900/60 p-1"
        >
          <For each={TYPE_OPTIONS}>
            {(opt) => (
              <button
                type="button"
                onClick={() => setMediaType(opt.id)}
                class={cn(
                  'h-full flex-1 rounded-md px-3.5 text-xs font-medium transition-all duration-150 active:scale-[0.98] cursor-pointer sm:flex-initial',
                  mediaType() === opt.id
                    ? 'bg-zinc-100 text-zinc-950 shadow-xs'
                    : 'text-zinc-400 hover:text-zinc-100',
                )}
              >
                {opt.label}
              </button>
            )}
          </For>
        </div>
      </div>

      {/* Section label */}
      <div class="flex items-center justify-between">
        <h1 class="text-xs font-medium uppercase tracking-wider text-zinc-500">
          {debouncedQuery()
            ? `Results for "${debouncedQuery()}"`
            : 'Popular & Trending'}
        </h1>
        <Show when={!loading() && items().length > 0}>
          <span class="text-xs text-zinc-500 tabular-nums">
            {items().length} titles
          </span>
        </Show>
      </div>

      {/* Error state */}
      <Show when={error()}>
        {(err) => (
          <div class="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">
            {err()}
          </div>
        )}
      </Show>

      {/* Initial loading skeletons */}
      <Show when={loading() && items().length === 0}>
        <div class="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-5 lg:grid-cols-6">
          <For each={Array.from({ length: 12 })}>
            {() => (
              <div class="space-y-2">
                <div class="skeleton-shimmer aspect-[2/3] w-full rounded-lg border border-zinc-800/70" />
                <div class="skeleton-shimmer h-3.5 w-4/5 rounded" />
                <div class="skeleton-shimmer h-3 w-1/2 rounded" />
              </div>
            )}
          </For>
        </div>
      </Show>

      {/* Empty state */}
      <Show when={!loading() && !error() && items().length === 0}>
        <div class="animate-fade-in-up flex flex-col items-center justify-center rounded-xl border border-zinc-800/80 bg-zinc-900/30 py-16 text-center">
          <SearchIcon class="mb-3 size-6 text-zinc-600" />
          <p class="text-sm font-medium text-zinc-300">No titles found</p>
          <p class="mt-1 text-xs text-zinc-500">
            Try a different title, IMDb ID, or switch the media filter.
          </p>
        </div>
      </Show>

      {/* Virtualized poster grid */}
      <Show when={items().length > 0}>
        <div
          ref={(el) => {
            gridContainerRef = el
          }}
          class="relative w-full"
          style={{
            height: `${gridVirtualizer().getTotalSize()}px`,
          }}
        >
          <For each={gridVirtualizer().getVirtualItems()}>
            {(vRow) => (
              <Show when={rows()[vRow.index]}>
                {(row) => (
                  <div
                    data-index={vRow.index}
                    ref={(el) => gridVirtualizer().measureElement(el)}
                    style={{
                      position: 'absolute',
                      top: '0px',
                      left: '0px',
                      width: '100%',
                      transform: `translateY(${vRow.start - gridVirtualizer().options.scrollMargin}px)`,
                    }}
                    class="pb-4"
                  >
                    <div
                      class="grid gap-4"
                      style={{
                        'grid-template-columns': `repeat(${cols()}, minmax(0, 1fr))`,
                      }}
                    >
                      <For each={row()}>
                        {(item) => (
                          <PosterCard item={item} onSelect={setSelectedItem} />
                        )}
                      </For>
                    </div>
                  </div>
                )}
              </Show>
            )}
          </For>
        </div>
      </Show>

      {/* Release picker modal */}
      <ReleaseModal
        item={selectedItem()}
        onClose={() => setSelectedItem(null)}
      />
    </div>
  )
}

function PosterCard(props: {
  item: CatalogItem
  onSelect: (item: CatalogItem) => void
}) {
  const [imgFailed, setImgFailed] = createSignal(false)

  createEffect(
    () => props.item.poster,
    () => {
      setImgFailed(false)
    },
  )

  return (
    <button
      type="button"
      onClick={() => props.onSelect(props.item)}
      class="animate-fade-in-up group flex flex-col text-left focus:outline-none transition-transform duration-150 active:scale-[0.98] cursor-pointer"
    >
      <div class="relative aspect-[2/3] w-full overflow-hidden rounded-lg border border-zinc-800/90 bg-zinc-900/70 transition-all duration-200 group-hover:-translate-y-0.5 group-hover:border-zinc-600 group-hover:shadow-lg group-hover:shadow-black/40 group-focus-visible:ring-2 group-focus-visible:ring-zinc-400">
        <Show
          when={props.item.poster && !imgFailed()}
          fallback={
            <div class="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center text-zinc-600">
              <Show
                when={props.item.type === 'series'}
                fallback={<FilmIcon class="size-7" />}
              >
                <TvIcon class="size-7" />
              </Show>
              <span class="line-clamp-2 text-[11px] text-zinc-500">
                {props.item.title}
              </span>
            </div>
          }
        >
          <img
            src={props.item.poster}
            alt={props.item.title}
            loading="lazy"
            onError={() => setImgFailed(true)}
            class="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
          />
        </Show>

        <Show when={props.item.imdbRating}>
          <span class="absolute right-1.5 top-1.5 rounded bg-zinc-950/85 px-1.5 py-0.5 text-[10px] font-medium text-amber-300 border border-zinc-800/90 backdrop-blur-xs tabular-nums">
            ★ {props.item.imdbRating}
          </span>
        </Show>
      </div>

      <div class="mt-2 space-y-1">
        <p class="line-clamp-1 text-sm font-medium text-zinc-200 transition-colors group-hover:text-white">
          {props.item.title}
        </p>
        <div class="flex items-center gap-1.5 text-xs text-zinc-500">
          <Show when={props.item.year}>
            <span class="tabular-nums">{props.item.year}</span>
          </Show>
          <Badge variant="muted" class="px-1 py-0 text-[10px]">
            {props.item.type === 'series' ? 'TV' : 'Movie'}
          </Badge>
        </div>
      </div>
    </button>
  )
}
