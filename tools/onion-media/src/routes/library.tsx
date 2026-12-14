import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-solid'
import { Link, createFileRoute } from '@tanstack/solid-router'
import { For, Show, createMemo, createSignal } from 'solid-js'
import {
  deleteLibraryFileAtom,
  libraryAtom,
  resultData,
  resultError,
  resultIsFetching,
  resultIsInitialLoading,
} from '~/client/atoms'
import {
  FileVideoIcon,
  FilmIcon,
  FolderIcon,
  LoaderIcon,
  PlayIcon,
  RefreshIcon,
  SearchIcon,
  SubtitlesIcon,
  TrashIcon,
  TvIcon,
  XIcon,
} from '~/components/Icons'
import { Badge } from '~/components/ui/Badge'
import { Button, buttonVariants } from '~/components/ui/Button'
import { Dialog } from '~/components/ui/Dialog'
import { Tooltip } from '~/components/ui/Tooltip'
import type {
  LibraryEntry,
  LibraryFile,
  MediaType,
} from '~/lib/types'
import { cn, formatBytes } from '~/lib/utils'
import { createWindowVirtualizer } from '~/lib/virtual'

const LIBRARY_SKELETONS = [0, 1, 2]

type FilterMediaType = 'all' | MediaType

const TYPE_OPTIONS: { id: FilterMediaType; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'movie', label: 'Movies' },
  { id: 'series', label: 'TV' },
]

export const Route = createFileRoute('/library')({
  component: LibraryPage,
})

function buildWatchHref(entry: LibraryEntry, file: LibraryFile): string {
  const params = new URLSearchParams()
  params.set('path', file.path)
  const label = file.versionLabel
    ? `${entry.title} (${file.versionLabel})`
    : entry.title
  params.set('title', label)
  return `/watch?${params.toString()}`
}

function LibraryPage() {
  const libraryRes = useAtomValue(() => libraryAtom)
  const refreshLibrary = useAtomRefresh(() => libraryAtom)
  const deleteLibraryFile = useAtomSet(() => deleteLibraryFileAtom, {
    mode: 'promise',
  })

  const entries = createMemo<LibraryEntry[]>(
    () => resultData(libraryRes())?.entries ?? [],
  )
  const loading = createMemo(() => resultIsInitialLoading(libraryRes()))
  const refreshing = createMemo(
    () => !loading() && resultIsFetching(libraryRes()),
  )
  const [deleteError, setDeleteError] = createSignal<string | null>(null)
  const error = createMemo(() => deleteError() ?? resultError(libraryRes()))

  const [filterText, setFilterText] = createSignal('')
  const [mediaType, setMediaType] = createSignal<FilterMediaType>('all')

  const [deleteTarget, setDeleteTarget] = createSignal<{
    entry: LibraryEntry
    file: LibraryFile
  } | null>(null)
  const [deleting, setDeleting] = createSignal(false)
  const [libraryListEl, setLibraryListEl] =
    createSignal<HTMLDivElement | null>(null)

  const filteredEntries = createMemo(() => {
    const q = filterText().trim().toLowerCase()
    const type = mediaType()
    return entries().filter((entry) => {
      if (type !== 'all' && entry.type !== type) return false
      if (!q) return true
      if (entry.title.toLowerCase().includes(q)) return true
      if (entry.year?.toLowerCase().includes(q)) return true
      return entry.files.some(
        (f) =>
          f.fileName.toLowerCase().includes(q) ||
          f.versionLabel.toLowerCase().includes(q),
      )
    })
  })

  const totalSize = createMemo(() =>
    entries().reduce((sum, entry) => sum + entry.totalSizeBytes, 0),
  )

  const filteredCount = createMemo(() => filteredEntries().length)
  const filterKey = createMemo(
    () => `${mediaType()}|${filterText().trim()}|${filteredCount()}`,
  )
  const libraryScrollMargin = createMemo(() => {
    error()
    return libraryListEl()?.offsetTop ?? 0
  })

  const libraryVirtualizer = createWindowVirtualizer<HTMLDivElement>(() => {
    filterKey()
    return {
      count: filteredCount(),
      estimateSize: () => 140,
      overscan: 5,
      gap: 12,
      scrollMargin: libraryScrollMargin(),
    }
  })

  const handleConfirmDelete = async () => {
    const target = deleteTarget()
    if (!target || deleting()) return

    setDeleting(true)
    setDeleteError(null)
    try {
      await deleteLibraryFile(target.file.path)
      setDeleteTarget(null)
    } catch (err) {
      setDeleteError(
        err instanceof Error ? err.message : 'Failed to delete file',
      )
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div class="w-full space-y-6">
      {/* Header + controls */}
      <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 class="text-lg font-semibold tracking-tight text-zinc-100">
            Library
          </h1>
          <Show
            when={!loading()}
            fallback={<p class="text-xs text-zinc-500">Scanning media...</p>}
          >
            <p class="text-xs text-zinc-500 tabular-nums">
              {entries().length} {entries().length === 1 ? 'title' : 'titles'} ·{' '}
              {formatBytes(totalSize())} total
            </p>
          </Show>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <div class="relative flex-1 sm:w-56 sm:flex-initial">
            <SearchIcon class="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={filterText()}
              onInput={(e) => setFilterText(e.currentTarget.value)}
              placeholder="Filter library..."
              autocomplete="off"
              class="h-9 w-full rounded-md border border-zinc-800 bg-zinc-900/70 pl-8 pr-7 text-xs text-zinc-100 placeholder:text-zinc-500 transition-colors focus:border-zinc-600 focus:outline-none focus:ring-2 focus:ring-zinc-600/30"
            />
            <Show when={filterText().length > 0}>
              <button
                type="button"
                aria-label="Clear filter"
                onClick={() => setFilterText('')}
                class="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-zinc-500 transition-colors hover:text-zinc-200 active:scale-95 cursor-pointer"
              >
                <XIcon class="size-3" />
              </button>
            </Show>
          </div>

          <div
            role="group"
            aria-label="Library type filter"
            class="inline-flex h-9 items-center rounded-md border border-zinc-800 bg-zinc-900/60 p-0.5"
          >
            <For each={TYPE_OPTIONS}>
              {(opt) => (
                <button
                  type="button"
                  onClick={() => setMediaType(opt.id)}
                  class={cn(
                    'h-full rounded px-2.5 text-xs font-medium transition-all duration-150 active:scale-[0.98] cursor-pointer',
                    mediaType() === opt.id
                      ? 'bg-zinc-100 text-zinc-950'
                      : 'text-zinc-400 hover:text-zinc-100',
                  )}
                >
                  {opt.label}
                </button>
              )}
            </For>
          </div>

          <Tooltip content="Rescan media library">
            <Button
              variant="outline"
              size="sm"
              class="transition-all duration-150 active:scale-[0.98]"
              disabled={refreshing() || loading()}
              onClick={() => {
                setDeleteError(null)
                refreshLibrary()
              }}
            >
              <RefreshIcon
                class={cn('size-3.5', refreshing() && 'animate-spin')}
              />
              <span class="hidden sm:inline">Refresh</span>
            </Button>
          </Tooltip>
        </div>
      </div>

      {/* Error alert */}
      <Show when={error()}>
        {(err) => (
          <div class="animate-fade-in-up rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">
            {err()}
          </div>
        )}
      </Show>

      {/* Initial loading skeletons */}
      <Show when={loading()}>
        <div class="space-y-3" aria-label="Loading library">
          <For each={LIBRARY_SKELETONS}>
            {() => (
              <div class="animate-fade-in-up overflow-hidden rounded-xl border border-zinc-800/80 bg-zinc-900/50">
                <div class="flex items-center justify-between gap-2 border-b border-zinc-800/70 bg-zinc-900/70 px-4 py-3">
                  <div class="flex items-center gap-2.5">
                    <div class="size-7 shrink-0 rounded-md skeleton-shimmer" />
                    <div class="flex items-center gap-2">
                      <div class="h-4 w-44 rounded skeleton-shimmer" />
                      <div class="h-3.5 w-10 rounded skeleton-shimmer" />
                      <div class="h-4 w-12 rounded skeleton-shimmer" />
                    </div>
                  </div>
                  <div class="h-3.5 w-16 rounded skeleton-shimmer" />
                </div>
                <div class="divide-y divide-zinc-800/60">
                  <div class="flex items-center justify-between gap-3 px-4 py-3">
                    <div class="min-w-0 flex-1 space-y-2">
                      <div class="h-3.5 w-3/5 rounded skeleton-shimmer" />
                      <div class="h-2.5 w-24 rounded skeleton-shimmer" />
                    </div>
                    <div class="flex shrink-0 items-center gap-2">
                      <div class="h-7 w-16 rounded skeleton-shimmer" />
                      <div class="size-7 rounded skeleton-shimmer" />
                    </div>
                  </div>
                </div>
              </div>
            )}
          </For>
        </div>
      </Show>

      {/* Truly empty library */}
      <Show when={!loading() && entries().length === 0}>
        <div class="animate-fade-in-up flex flex-col items-center justify-center rounded-xl border border-zinc-800/80 bg-zinc-900/30 py-16 text-center px-4">
          <FolderIcon class="mb-3 size-6 text-zinc-600" />
          <p class="text-sm font-medium text-zinc-300">Your library is empty</p>
          <p class="mt-1 text-xs text-zinc-500">
            Search & download something to build your library.
          </p>
          <Link
            to="/"
            class={cn(
              buttonVariants({ variant: 'primary', size: 'sm' }),
              'mt-4 transition-all duration-150 active:scale-[0.98]',
            )}
          >
            Search Movies & TV
          </Link>
        </div>
      </Show>

      {/* Filtered empty state */}
      <Show
        when={
          !loading() && entries().length > 0 && filteredEntries().length === 0
        }
      >
        <div class="animate-fade-in-up rounded-xl border border-zinc-800/80 bg-zinc-900/30 py-12 text-center text-sm text-zinc-500">
          No library items match your filter.
        </div>
      </Show>

      {/* Virtualized library entries */}
      <Show when={!loading() && filteredEntries().length > 0}>
        <div
          ref={(el) => setLibraryListEl(el)}
          style={{
            height: `${libraryVirtualizer().getTotalSize()}px`,
            width: '100%',
            position: 'relative',
          }}
        >
          <For each={libraryVirtualizer().getVirtualItems()}>
            {(vItem) => (
              <div
                data-index={vItem.index}
                ref={(el) => libraryVirtualizer().measureElement(el)}
                style={{
                  position: 'absolute',
                  top: '0',
                  left: '0',
                  width: '100%',
                  transform: `translateY(${vItem.start - libraryVirtualizer().options.scrollMargin}px)`,
                }}
              >
                <Show when={filteredEntries()[vItem.index]}>
                  {(entry) => (
                    <section class="animate-fade-in-up overflow-hidden rounded-xl border border-zinc-800/80 bg-zinc-900/50 transition-colors duration-150 hover:border-zinc-700/90">
                      {/* Entry header */}
                      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/70 bg-zinc-900/70 px-4 py-3">
                        <div class="flex min-w-0 items-center gap-2.5">
                          <span class="inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-zinc-800 bg-zinc-950 text-zinc-400">
                            <Show
                              when={entry().type === 'series'}
                              fallback={<FilmIcon class="size-3.5" />}
                            >
                              <TvIcon class="size-3.5" />
                            </Show>
                          </span>
                          <div class="min-w-0">
                            <div class="flex flex-wrap items-center gap-2">
                              <h2 class="text-sm font-semibold text-zinc-100 truncate">
                                {entry().title}
                              </h2>
                              <Show when={entry().year}>
                                <span class="text-xs text-zinc-500 tabular-nums">
                                  {entry().year}
                                </span>
                              </Show>
                              <Badge variant="muted">
                                {entry().type === 'series' ? 'TV' : 'Movie'}
                              </Badge>
                            </div>
                          </div>
                        </div>

                        <div class="flex items-center gap-2.5 text-xs text-zinc-400 tabular-nums">
                          <Show when={entry().files.length > 1}>
                            <span class="text-zinc-500">
                              {entry().files.length}{' '}
                              {entry().type === 'series' ? 'files' : 'versions'}
                            </span>
                          </Show>
                          <span class="font-medium text-zinc-300">
                            {formatBytes(entry().totalSizeBytes)}
                          </span>
                        </div>
                      </div>

                      {/* Files / versions inside this entry */}
                      <div class="divide-y divide-zinc-800/60">
                        <For each={entry().files}>
                          {(file) => (
                            <div class="flex flex-col gap-3 px-4 py-3 transition-colors duration-150 hover:bg-zinc-900/70 sm:flex-row sm:items-center sm:justify-between">
                              <div class="min-w-0 flex-1 space-y-1">
                                <div class="flex flex-wrap items-center gap-2">
                                  <FileVideoIcon class="size-3.5 shrink-0 text-zinc-500" />
                                  <Show when={file.versionLabel}>
                                    <Badge variant="sky">
                                      {file.versionLabel}
                                    </Badge>
                                  </Show>
                                  <span class="text-xs font-medium text-zinc-200 break-all">
                                    {file.fileName}
                                  </span>
                                </div>

                                <div class="flex flex-wrap items-center gap-2 pl-5.5 text-[11px] text-zinc-500 tabular-nums">
                                  <span>{formatBytes(file.sizeBytes)}</span>
                                  <Show when={file.subtitles.length > 0}>
                                    <span class="inline-flex flex-wrap items-center gap-1">
                                      <SubtitlesIcon class="size-3 text-zinc-500" />
                                      <For each={file.subtitles}>
                                        {(sub) => (
                                          <Badge
                                            variant="muted"
                                            class="px-1 py-0 text-[10px]"
                                          >
                                            {sub.label ||
                                              sub.lang.toUpperCase()}
                                          </Badge>
                                        )}
                                      </For>
                                    </span>
                                  </Show>
                                </div>
                              </div>

                              <div class="flex shrink-0 items-center gap-2 pl-5.5 sm:pl-0">
                                <a
                                  href={buildWatchHref(entry(), file)}
                                  class={cn(
                                    buttonVariants({
                                      variant: 'primary',
                                      size: 'xs',
                                    }),
                                    'transition-all duration-150 active:scale-[0.98]',
                                  )}
                                >
                                  <PlayIcon class="size-3 fill-current" />
                                  <span>Watch</span>
                                </a>
                                <Tooltip content="Delete file from disk">
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    aria-label={`Delete ${file.fileName}`}
                                    class="size-7 text-zinc-500 transition-all duration-150 hover:bg-red-500/15 hover:text-red-400 active:scale-[0.98]"
                                    onClick={() =>
                                      setDeleteTarget({ entry: entry(), file })
                                    }
                                  >
                                    <TrashIcon class="size-3.5" />
                                  </Button>
                                </Tooltip>
                              </div>
                            </div>
                          )}
                        </For>
                      </div>
                    </section>
                  )}
                </Show>
              </div>
            )}
          </For>
        </div>
      </Show>

      {/* Delete file confirmation dialog */}
      <Dialog
        open={deleteTarget() !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) setDeleteTarget(null)
        }}
        title="Delete File"
        class="max-w-md"
      >
        <Show when={deleteTarget()}>
          {(target) => (
            <div class="space-y-4">
              <div class="space-y-1.5">
                <p class="text-sm text-zinc-300">
                  Permanently delete this file from disk?
                </p>
                <div class="rounded-lg border border-zinc-800 bg-zinc-900/70 p-3 text-xs">
                  <p class="font-medium text-zinc-100 break-all">
                    {target().file.fileName}
                  </p>
                  <p class="mt-1 text-zinc-500 tabular-nums">
                    {formatBytes(target().file.sizeBytes)}
                  </p>
                </div>
              </div>

              <div class="flex justify-end gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  class="transition-all duration-150 active:scale-[0.98]"
                  onClick={() => setDeleteTarget(null)}
                >
                  Cancel
                </Button>
                <Button
                  variant="destructiveSolid"
                  size="sm"
                  class="transition-all duration-150 active:scale-[0.98]"
                  disabled={deleting()}
                  onClick={() => void handleConfirmDelete()}
                >
                  <Show
                    when={deleting()}
                    fallback={<TrashIcon class="size-3.5" />}
                  >
                    <LoaderIcon class="size-3.5" />
                  </Show>
                  <span>{deleting() ? 'Deleting...' : 'Delete File'}</span>
                </Button>
              </div>
            </div>
          )}
        </Show>
      </Dialog>
    </div>
  )
}
