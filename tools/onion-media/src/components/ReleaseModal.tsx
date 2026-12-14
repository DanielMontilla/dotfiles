import { useAtomSet, useAtomValue } from '@effect/atom-solid'
import { isServer } from '@solidjs/web'
import { useNavigate } from '@tanstack/solid-router'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  onSettled,
} from 'solid-js'
import type { ApiRequestError, ReleasesResponse } from '~/client/api'
import {
  addDownloadAtom,
  metaAtom,
  releasesAtom,
  resultData,
  resultError,
  resultIsFetching,
  resultIsInitialLoading,
} from '~/client/atoms'
import {
  CheckIcon,
  ChevronRightIcon,
  DownloadIcon,
  FilmIcon,
  LoaderIcon,
  SubtitlesIcon,
  TvIcon,
} from '~/components/Icons'
import { Badge } from '~/components/ui/Badge'
import { Button } from '~/components/ui/Button'
import { Dialog } from '~/components/ui/Dialog'
import { Input } from '~/components/ui/Input'
import { Tooltip } from '~/components/ui/Tooltip'
import type {
  AddDownloadInput,
  AddDownloadResult,
  AudioBucket,
  CatalogDetail,
  CatalogItem,
  ReleaseItem,
  SeriesEpisode,
} from '~/lib/types'
import { cn } from '~/lib/utils'
import { createVirtualizer } from '~/lib/virtual'

type ReleaseFilter =
  | 'all'
  | 'dual'
  | 'lat'
  | 'esp'
  | 'en'
  | '1080p'
  | 'h264'

const FILTER_OPTIONS: { id: ReleaseFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'dual', label: 'Dual' },
  { id: 'lat', label: 'Latino' },
  { id: 'esp', label: 'Castellano' },
  { id: 'en', label: 'English' },
  { id: '1080p', label: '1080p' },
  { id: 'h264', label: 'H.264' },
]

const VERSION_PRESETS = ['Dual', 'Latino', 'English']

function matchesFilter(release: ReleaseItem, filter: ReleaseFilter): boolean {
  switch (filter) {
    case 'all':
      return true
    case 'dual':
      return release.audioBucket === 'dual'
    case 'lat':
      return release.audioBucket === 'lat' || release.audioBucket === 'dual'
    case 'esp':
      return release.audioBucket === 'esp'
    case 'en':
      return release.audioBucket === 'en' || release.audioBucket === 'dual'
    case '1080p':
      return release.resolution.toLowerCase().includes('1080')
    case 'h264':
      return release.codec === 'h264'
  }
}

function audioVariant(bucket: AudioBucket) {
  switch (bucket) {
    case 'dual':
      return 'violet' as const
    case 'lat':
      return 'emerald' as const
    case 'esp':
      return 'amber' as const
    case 'en':
      return 'sky' as const
  }
}

function codecLabel(codec: ReleaseItem['codec']): string {
  switch (codec) {
    case 'h264':
      return 'H.264'
    case 'hevc':
      return 'HEVC'
    case 'av1':
      return 'AV1'
    default:
      return 'VIDEO'
  }
}

function codecTooltip(codec: ReleaseItem['codec']): string {
  switch (codec) {
    case 'h264':
      return 'Direct remux on Onion (~0% CPU)'
    case 'hevc':
      return 'Software transcode or Direct Stream'
    case 'av1':
      return 'AV1 video — requires browser support or transcode'
    default:
      return 'Standard video stream'
  }
}

function audioTooltip(bucket: AudioBucket): string {
  switch (bucket) {
    case 'dual':
      return 'Dual audio (Spanish + English tracks)'
    case 'lat':
      return 'Latin American Spanish audio'
    case 'esp':
      return 'Castellano (Spain) Spanish audio'
    case 'en':
      return 'English audio track'
  }
}

function getEpisodeCols(width: number): number {
  if (width >= 1024) return 3
  if (width >= 640) return 2
  return 1
}

function formatSubtitleSummary(release: ReleaseItem): string[] {
  const parts: string[] = []
  if (release.subSummary.esLat > 0) parts.push(`LAT ${release.subSummary.esLat}`)
  if (release.subSummary.es > 0) parts.push(`ES ${release.subSummary.es}`)
  if (release.subSummary.en > 0) parts.push(`EN ${release.subSummary.en}`)
  if (parts.length === 0 && release.hasEmbeddedSubs) parts.push('Embedded')
  return parts
}

const RELEASE_SKELETON_ROWS = [0, 1, 2, 3, 4]
const SEASON_SKELETON_PILLS = [0, 1, 2, 3]
const EPISODE_SKELETON_CELLS = [0, 1, 2, 3, 4, 5]

const idleMetaAtom: Atom.Atom<
  AsyncResult.AsyncResult<CatalogDetail, ApiRequestError>
> = Atom.make(AsyncResult.initial<CatalogDetail, ApiRequestError>(false))

const idleReleasesAtom: Atom.Atom<
  AsyncResult.AsyncResult<ReleasesResponse, ApiRequestError>
> = Atom.make(AsyncResult.initial<ReleasesResponse, ApiRequestError>(false))

export interface ReleaseModalProps {
  item: CatalogItem | null
  onClose: () => void
}

export function ReleaseModal(props: ReleaseModalProps) {
  const navigate = useNavigate()
  const addDownload = useAtomSet(() => addDownloadAtom, { mode: 'promise' })

  const [posterError, setPosterError] = createSignal(false)

  const [selectedSeason, setSelectedSeason] = createSignal<number | null>(null)
  const [selectedEpisode, setSelectedEpisode] = createSignal<number | null>(null)

  const [activeFilter, setActiveFilter] = createSignal<ReleaseFilter>('all')
  const [versionLabel, setVersionLabel] = createSignal('')

  const [addingId, setAddingId] = createSignal<string | null>(null)
  const [addedIds, setAddedIds] = createSignal<Record<string, AddDownloadResult>>({})
  const [actionError, setActionError] = createSignal<string | null>(null)

  const [releaseScrollEl, setReleaseScrollEl] =
    createSignal<HTMLDivElement | null>(null)
  const [episodeScrollEl, setEpisodeScrollEl] =
    createSignal<HTMLDivElement | null>(null)
  const [epCols, setEpCols] = createSignal(3)

  onSettled(() => {
    if (isServer) return
    const updateCols = () => setEpCols(getEpisodeCols(window.innerWidth))
    updateCols()
    window.addEventListener('resize', updateCols)
    return () => window.removeEventListener('resize', updateCols)
  })

  const itemKey = createMemo(() =>
    props.item ? `${props.item.type}|${props.item.id}` : '',
  )

  const metaRes = useAtomValue(() => {
    const key = itemKey()
    return key ? metaAtom(key) : idleMetaAtom
  })

  const detail = createMemo<CatalogDetail | null>(() =>
    itemKey() ? (resultData(metaRes()) ?? null) : null,
  )
  const metaLoading = createMemo(
    () => Boolean(itemKey()) && resultIsInitialLoading(metaRes()),
  )
  const metaError = createMemo(() =>
    itemKey() ? resultError(metaRes()) : null,
  )

  // Reset modal UI state whenever the selected catalog item changes
  createEffect(
    () => itemKey(),
    (key) => {
      setPosterError(false)
      setSelectedSeason(null)
      setSelectedEpisode(null)
      setActiveFilter('all')
      setVersionLabel('')
      setAddingId(null)
      setAddedIds({})
      setActionError(null)

      if (!key) {
        setReleaseScrollEl(null)
        setEpisodeScrollEl(null)
      }
    },
  )

  // Initialize selectedSeason & selectedEpisode once series metadata resolves
  createEffect(
    () => ({
      key: itemKey(),
      type: props.item?.type ?? null,
      detail: detail(),
      err: metaError(),
    }),
    ({ key, type, detail: d, err }) => {
      if (!key || type !== 'series') return
      if (selectedSeason() !== null) return

      if (d) {
        const seasonList =
          d.seasons && d.seasons.length > 0
            ? d.seasons
            : Array.from(
                new Set((d.episodes ?? []).map((ep) => ep.season)),
              ).sort((a, b) => a - b)

        const firstSeason = seasonList[0] ?? 1
        const firstEp =
          (d.episodes ?? []).find((ep) => ep.season === firstSeason)?.episode ??
          1
        setSelectedSeason(firstSeason)
        setSelectedEpisode(firstEp)
      } else if (err) {
        setSelectedSeason(1)
        setSelectedEpisode(1)
      }
    },
  )

  const seasons = createMemo(() => {
    const d = detail()
    if (!d) return [] as number[]
    if (d.seasons && d.seasons.length > 0) return d.seasons
    return Array.from(new Set((d.episodes ?? []).map((e) => e.season))).sort(
      (a, b) => a - b,
    )
  })

  const episodesInSeason = createMemo(() => {
    const s = selectedSeason()
    const eps = detail()?.episodes ?? []
    if (s == null) return []
    return eps
      .filter((ep) => ep.season === s)
      .sort((a, b) => a.episode - b.episode)
  })

  const episodeRows = createMemo(() => {
    const eps = episodesInSeason()
    const cols = epCols()
    const rows: SeriesEpisode[][] = []
    for (let i = 0; i < eps.length; i += cols) {
      rows.push(eps.slice(i, i + cols))
    }
    return rows
  })

  const episodeVirtualizer = createVirtualizer(() => ({
    count: episodeRows().length,
    getScrollElement: () => episodeScrollEl(),
    estimateSize: () => 38,
    overscan: 4,
  }))

  createEffect(
    () => selectedSeason(),
    () => {
      if (isServer) return
      const el = episodeScrollEl()
      if (el) el.scrollTop = 0
    },
  )

  const releaseTarget = createMemo(() => {
    const item = props.item
    if (!item) return ''
    if (item.type === 'series') {
      const s = selectedSeason()
      const e = selectedEpisode()
      if (s == null || e == null) return ''
      return `${item.type}|${item.id}:${s}:${e}`
    }
    return `${item.type}|${item.id}`
  })

  const releasesRes = useAtomValue(() => {
    const target = releaseTarget()
    return target ? releasesAtom(target) : idleReleasesAtom
  })

  const releases = createMemo<ReleaseItem[]>(() =>
    releaseTarget() ? (resultData(releasesRes())?.releases ?? []) : [],
  )
  const releasesLoading = createMemo(() => {
    const target = releaseTarget()
    if (!target) {
      return props.item?.type === 'series' && metaLoading()
    }
    return resultIsInitialLoading(releasesRes())
  })
  const releasesFetching = createMemo(
    () => Boolean(releaseTarget()) && resultIsFetching(releasesRes()),
  )
  const releasesError = createMemo(() =>
    releaseTarget() ? resultError(releasesRes()) : null,
  )

  // Clear stale download error when switching episode/title target
  createEffect(
    () => releaseTarget(),
    () => {
      setActionError(null)
    },
  )

  const filteredReleases = createMemo(() => {
    const f = activeFilter()
    return releases().filter((r) => matchesFilter(r, f))
  })

  const releaseVirtualizer = createVirtualizer(() => ({
    count: filteredReleases().length,
    getScrollElement: () => releaseScrollEl(),
    estimateSize: () => 98,
    overscan: 6,
  }))

  createEffect(
    () => `${releaseTarget()}|${activeFilter()}`,
    () => {
      if (isServer) return
      const el = releaseScrollEl()
      if (el) el.scrollTop = 0
    },
  )

  const filterCounts = createMemo(() => {
    const list = releases()
    const counts: Record<ReleaseFilter, number> = {
      all: list.length,
      dual: 0,
      lat: 0,
      esp: 0,
      en: 0,
      '1080p': 0,
      h264: 0,
    }
    for (const r of list) {
      if (matchesFilter(r, 'dual')) counts.dual++
      if (matchesFilter(r, 'lat')) counts.lat++
      if (matchesFilter(r, 'esp')) counts.esp++
      if (matchesFilter(r, 'en')) counts.en++
      if (matchesFilter(r, '1080p')) counts['1080p']++
      if (matchesFilter(r, 'h264')) counts.h264++
    }
    return counts
  })

  const displayItem = createMemo<CatalogItem | CatalogDetail | null>(() => {
    const base = props.item
    const d = detail()
    if (!base) return null
    if (!d) return base
    return {
      ...base,
      ...d,
      title: d.title || base.title,
      year: d.year || base.year,
      poster: d.poster || base.poster,
    }
  })

  // Prefer the already-loaded search item poster URL so the <img> stays stable when metadata resolves
  const posterUrl = createMemo(() => props.item?.poster || detail()?.poster || '')

  const handleSelectSeason = (seasonNum: number) => {
    setSelectedSeason(seasonNum)
    const eps = (detail()?.episodes ?? [])
      .filter((e) => e.season === seasonNum)
      .sort((a, b) => a.episode - b.episode)
    setSelectedEpisode(eps[0]?.episode ?? 1)
  }

  const handleDownload = async (release: ReleaseItem) => {
    const item = props.item
    if (!item || addingId() === release.id) return

    setAddingId(release.id)
    setActionError(null)

    const resolvedMeta = displayItem() ?? item
    const trimmedLabel = versionLabel().trim()
    const payload: AddDownloadInput = {
      magnet: release.magnet,
      title: resolvedMeta.title,
      year: resolvedMeta.year,
      type: item.type,
      season: item.type === 'series' ? (selectedSeason() ?? undefined) : undefined,
      versionLabel: trimmedLabel || undefined,
    }

    try {
      const data = await addDownload(payload)
      setAddedIds((prev) => ({
        ...prev,
        [release.id]: {
          ok: true,
          hash: data?.hash ?? release.infoHash,
          savePath: data?.savePath ?? '',
          message: data?.message,
        },
      }))
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Failed to start download',
      )
    } finally {
      setAddingId(null)
    }
  }

  const goToDownloads = () => {
    props.onClose()
    void navigate({ to: '/downloads' })
  }

  return (
    <Dialog
      open={props.item !== null}
      onOpenChange={(isOpen) => {
        if (!isOpen) props.onClose()
      }}
      title={displayItem()?.title ?? 'Releases'}
      class="max-w-4xl"
      contentClass="p-0 flex flex-col overflow-hidden"
    >
      <Show when={displayItem()}>
        {(item) => (
          <div class="flex min-h-0 flex-1 flex-col">
            {/* Compact media header */}
            <div class="flex shrink-0 gap-4 border-b border-zinc-800/80 bg-zinc-900/40 p-4 sm:p-5">
              <div class="h-28 w-20 shrink-0 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900 sm:h-32 sm:w-22">
                <Show
                  when={posterUrl() && !posterError()}
                  fallback={
                    <div class="flex h-full w-full items-center justify-center text-zinc-600">
                      <Show
                        when={item().type === 'series'}
                        fallback={<FilmIcon class="size-6" />}
                      >
                        <TvIcon class="size-6" />
                      </Show>
                    </div>
                  }
                >
                  <img
                    src={posterUrl()}
                    alt={item().title}
                    onError={() => setPosterError(true)}
                    class="h-full w-full object-cover"
                  />
                </Show>
              </div>

              <div class="min-w-0 flex-1 space-y-2">
                <div class="flex flex-wrap items-center gap-2">
                  <h2 class="text-base font-semibold text-zinc-100 sm:text-lg">
                    {item().title}
                  </h2>
                  <Show when={item().year}>
                    <span class="text-xs text-zinc-400 tabular-nums">
                      {item().year}
                    </span>
                  </Show>
                  <Badge variant="muted">
                    {item().type === 'series' ? 'TV' : 'Movie'}
                  </Badge>
                  <Show when={item().imdbRating}>
                    <Badge variant="amber">★ {item().imdbRating}</Badge>
                  </Show>
                  <Show when={detail()?.runtime}>
                    <span class="text-xs text-zinc-500">
                      {detail()?.runtime}
                    </span>
                  </Show>
                </div>

                <Show when={item().description}>
                  <p class="line-clamp-3 text-xs leading-relaxed text-zinc-400">
                    {item().description}
                  </p>
                </Show>

                <Show when={(item().genres ?? []).length > 0}>
                  <div class="flex flex-wrap gap-1.5 pt-0.5">
                    <For each={(item().genres ?? []).slice(0, 4)}>
                      {(genre) => (
                        <span class="text-[11px] text-zinc-500">{genre}</span>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
            </div>

            {/* Series season & episode picker */}
            <Show when={item().type === 'series'}>
              <div class="shrink-0 space-y-3 border-b border-zinc-800/80 bg-zinc-950 px-4 py-3.5 sm:px-5">
                <Show
                  when={!metaLoading() || seasons().length > 0}
                  fallback={
                    <div class="space-y-2.5">
                      <div class="flex flex-wrap items-center gap-1.5">
                        <span class="mr-1 text-xs font-medium text-zinc-500">
                          Season
                        </span>
                        <For each={SEASON_SKELETON_PILLS}>
                          {() => (
                            <div class="skeleton-shimmer h-6 w-10 rounded-md border border-zinc-800/70" />
                          )}
                        </For>
                      </div>
                      <div class="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                        <For each={EPISODE_SKELETON_CELLS}>
                          {() => (
                            <div class="skeleton-shimmer h-8 rounded-md border border-zinc-800/70" />
                          )}
                        </For>
                      </div>
                    </div>
                  }
                >
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span class="mr-1 text-xs font-medium text-zinc-500">
                      Season
                    </span>
                    <For each={seasons()}>
                      {(seasonNum) => (
                        <button
                          type="button"
                          onClick={() => handleSelectSeason(seasonNum)}
                          class={cn(
                            'rounded-md px-2.5 py-1 text-xs font-medium transition-all duration-150 active:scale-[0.98] cursor-pointer tabular-nums',
                            selectedSeason() === seasonNum
                              ? 'bg-zinc-100 text-zinc-950'
                              : 'border border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200',
                          )}
                        >
                          S{seasonNum}
                        </button>
                      )}
                    </For>
                  </div>

                  <Show when={episodesInSeason().length > 0}>
                    <div
                      ref={(el) => setEpisodeScrollEl(el)}
                      class="max-h-36 overflow-y-auto pr-1"
                    >
                      <div
                        class="relative w-full"
                        style={{
                          height: `${episodeVirtualizer().getTotalSize()}px`,
                        }}
                      >
                        <For each={episodeVirtualizer().getVirtualItems()}>
                          {(vRow) => (
                            <Show when={episodeRows()[vRow.index]}>
                              {(row) => (
                                <div
                                  data-index={vRow.index}
                                  ref={(el) =>
                                    episodeVirtualizer().measureElement(el)
                                  }
                                  style={{
                                    position: 'absolute',
                                    top: '0px',
                                    left: '0px',
                                    width: '100%',
                                    transform: `translateY(${vRow.start}px)`,
                                  }}
                                  class="pb-1.5"
                                >
                                  <div
                                    class="grid gap-1.5"
                                    style={{
                                      'grid-template-columns': `repeat(${epCols()}, minmax(0, 1fr))`,
                                    }}
                                  >
                                    <For each={row()}>
                                      {(ep) => (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setSelectedEpisode(ep.episode)
                                          }
                                          class={cn(
                                            'flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-left text-xs transition-all duration-150 active:scale-[0.98] cursor-pointer',
                                            selectedEpisode() === ep.episode
                                              ? 'border-zinc-500 bg-zinc-800 text-zinc-100'
                                              : 'border-zinc-800/80 bg-zinc-900/40 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200',
                                          )}
                                        >
                                          <span class="shrink-0 font-mono text-[11px] text-zinc-500 tabular-nums">
                                            E
                                            {String(ep.episode).padStart(
                                              2,
                                              '0',
                                            )}
                                          </span>
                                          <span class="truncate">
                                            {ep.title}
                                          </span>
                                        </button>
                                      )}
                                    </For>
                                  </div>
                                </div>
                              )}
                            </Show>
                          )}
                        </For>
                      </div>
                    </div>
                  </Show>
                </Show>
              </div>
            </Show>

            {/* Filter bar + optional Version Label */}
            <div class="flex shrink-0 flex-col gap-3 border-b border-zinc-800/80 bg-zinc-950 px-4 py-3 sm:px-5">
              <div class="flex flex-wrap items-center gap-1.5">
                <For each={FILTER_OPTIONS}>
                  {(opt) => {
                    const count = () => filterCounts()[opt.id]
                    const active = () => activeFilter() === opt.id
                    return (
                      <button
                        type="button"
                        onClick={() => setActiveFilter(opt.id)}
                        class={cn(
                          'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-all duration-150 active:scale-[0.98] cursor-pointer',
                          active()
                            ? 'border-zinc-200 bg-zinc-100 text-zinc-950'
                            : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200',
                        )}
                      >
                        <span>{opt.label}</span>
                        <Show when={!releasesLoading() && count() > 0}>
                          <span
                            class={cn(
                              'text-[10px] tabular-nums',
                              active() ? 'text-zinc-700' : 'text-zinc-500',
                            )}
                          >
                            {count()}
                          </span>
                        </Show>
                      </button>
                    )
                  }}
                </For>
                <Show when={releasesFetching() && !releasesLoading()}>
                  <LoaderIcon class="ml-auto size-3.5 text-zinc-500" />
                </Show>
              </div>

              <div class="flex flex-col gap-2 sm:flex-row sm:items-center">
                <label class="text-xs text-zinc-500 shrink-0">
                  Version label
                </label>
                <div class="flex flex-1 items-center gap-2">
                  <Input
                    value={versionLabel()}
                    onInput={(e) => setVersionLabel(e.currentTarget.value)}
                    placeholder="Optional (e.g. English, Latino, Dual)"
                    autocomplete="off"
                    class="h-8 text-xs"
                  />
                  <div class="hidden sm:flex items-center gap-1">
                    <For each={VERSION_PRESETS}>
                      {(preset) => (
                        <button
                          type="button"
                          onClick={() =>
                            setVersionLabel((cur) =>
                              cur === preset ? '' : preset,
                            )
                          }
                          class={cn(
                            'rounded border px-2 py-1 text-[11px] transition-all duration-150 active:scale-[0.98] cursor-pointer',
                            versionLabel() === preset
                              ? 'border-zinc-500 bg-zinc-800 text-zinc-100'
                              : 'border-zinc-800 bg-zinc-900/40 text-zinc-500 hover:text-zinc-300',
                          )}
                        >
                          {preset}
                        </button>
                      )}
                    </For>
                  </div>
                </div>
              </div>
            </div>

            {/* Action error banner */}
            <Show when={actionError()}>
              {(err) => (
                <div class="shrink-0 border-b border-red-500/30 bg-red-500/10 px-5 py-2.5 text-xs text-red-300">
                  {err()}
                </div>
              )}
            </Show>

            {/* Virtualized releases scroll container */}
            <div
              ref={(el) => setReleaseScrollEl(el)}
              class="max-h-[46vh] min-h-[220px] flex-1 overflow-y-auto"
            >
              <Show when={releasesLoading()}>
                <div class="divide-y divide-zinc-800/70">
                  <div class="flex items-center gap-2 bg-zinc-950/60 px-4 py-2 text-xs text-zinc-500 sm:px-5">
                    <LoaderIcon class="size-3.5 text-zinc-500" />
                    <span>Searching indexers...</span>
                  </div>
                  <For each={RELEASE_SKELETON_ROWS}>
                    {(idx) => (
                      <div class="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                        <div class="min-w-0 flex-1 space-y-2">
                          <div class="flex flex-wrap items-center gap-1.5">
                            <div class="skeleton-shimmer h-5 w-12 rounded-md" />
                            <div class="skeleton-shimmer h-5 w-14 rounded-md" />
                            <div class="skeleton-shimmer h-5 w-16 rounded-md" />
                            <div class="skeleton-shimmer h-5 w-14 rounded-md" />
                          </div>
                          <div
                            class={cn(
                              'skeleton-shimmer h-3.5 rounded',
                              idx % 2 === 0 ? 'w-4/5' : 'w-11/12',
                            )}
                          />
                          <div class="flex items-center gap-3">
                            <div class="skeleton-shimmer h-3 w-14 rounded" />
                            <div class="skeleton-shimmer h-3 w-16 rounded" />
                            <div class="skeleton-shimmer h-3 w-20 rounded" />
                          </div>
                        </div>
                        <div class="skeleton-shimmer h-8 w-24 shrink-0 rounded-lg" />
                      </div>
                    )}
                  </For>
                </div>
              </Show>

              <Show when={!releasesLoading() && releasesError()}>
                {(err) => (
                  <div class="px-5 py-12 text-center text-sm text-red-400">
                    {err()}
                  </div>
                )}
              </Show>

              <Show
                when={
                  !releasesLoading() &&
                  !releasesError() &&
                  filteredReleases().length === 0
                }
              >
                <div class="px-5 py-12 text-center text-sm text-zinc-500">
                  No releases match the current filter.
                </div>
              </Show>

              <Show
                when={
                  !releasesLoading() &&
                  !releasesError() &&
                  filteredReleases().length > 0
                }
              >
                <div
                  class="relative w-full"
                  style={{
                    height: `${releaseVirtualizer().getTotalSize()}px`,
                  }}
                >
                  <For each={releaseVirtualizer().getVirtualItems()}>
                    {(vItem) => (
                      <Show when={filteredReleases()[vItem.index]}>
                        {(release) => {
                          const isAdding = () => addingId() === release().id
                          const added = () => addedIds()[release().id]
                          const subParts = () =>
                            formatSubtitleSummary(release())

                          return (
                            <div
                              data-index={vItem.index}
                              ref={(el) =>
                                releaseVirtualizer().measureElement(el)
                              }
                              style={{
                                position: 'absolute',
                                top: '0px',
                                left: '0px',
                                width: '100%',
                                transform: `translateY(${vItem.start}px)`,
                              }}
                              class="border-b border-zinc-800/70"
                            >
                              <div class="animate-fade-in-up flex flex-col gap-3 px-4 py-3.5 transition-colors hover:bg-zinc-900/40 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                                <div class="min-w-0 flex-1 space-y-1.5">
                                  <div class="flex flex-wrap items-center gap-1.5">
                                    <Badge
                                      variant={
                                        release().isUhd
                                          ? 'violet'
                                          : release().resolution.includes(
                                                '1080',
                                              )
                                            ? 'sky'
                                            : 'default'
                                      }
                                    >
                                      {release().resolution || 'SD'}
                                    </Badge>
                                    <Tooltip
                                      content={codecTooltip(release().codec)}
                                    >
                                      <Badge
                                        variant={
                                          release().codec === 'h264'
                                            ? 'emerald'
                                            : release().codec === 'hevc'
                                              ? 'amber'
                                              : 'muted'
                                        }
                                      >
                                        {codecLabel(release().codec)}
                                      </Badge>
                                    </Tooltip>
                                    <Tooltip
                                      content={audioTooltip(
                                        release().audioBucket,
                                      )}
                                    >
                                      <Badge
                                        variant={audioVariant(
                                          release().audioBucket,
                                        )}
                                      >
                                        {release().audioBadge}
                                      </Badge>
                                    </Tooltip>
                                    <Show when={release().source}>
                                      <Badge variant="muted">
                                        {release().source}
                                      </Badge>
                                    </Show>
                                    <Show when={release().isCam}>
                                      <Badge variant="rose">CAM</Badge>
                                    </Show>
                                  </div>

                                  <p class="text-xs text-zinc-300 break-all leading-snug">
                                    {release().title}
                                  </p>

                                  <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-500 tabular-nums">
                                    <span class="font-medium text-zinc-300">
                                      {release().sizeLabel}
                                    </span>
                                    <span
                                      class={
                                        release().seeders >= 15
                                          ? 'text-emerald-400'
                                          : release().seeders > 0
                                            ? 'text-zinc-400'
                                            : 'text-zinc-600'
                                      }
                                    >
                                      ↑ {release().seeders} seeders
                                    </span>
                                    <span>{release().provider}</span>
                                    <Show when={subParts().length > 0}>
                                      <span class="inline-flex items-center gap-1 text-zinc-400">
                                        <SubtitlesIcon class="size-3 text-zinc-500" />
                                        {subParts().join(' · ')}
                                      </span>
                                    </Show>
                                  </div>
                                </div>

                                <div class="flex shrink-0 items-center gap-2 sm:flex-col sm:items-end">
                                  <Show
                                    when={added()}
                                    fallback={
                                      <Button
                                        variant="primary"
                                        size="sm"
                                        disabled={isAdding()}
                                        class="active:scale-[0.98]"
                                        onClick={() =>
                                          void handleDownload(release())
                                        }
                                      >
                                        <Show
                                          when={isAdding()}
                                          fallback={
                                            <DownloadIcon class="size-3.5" />
                                          }
                                        >
                                          <LoaderIcon class="size-3.5" />
                                        </Show>
                                        <span>
                                          {isAdding()
                                            ? 'Adding...'
                                            : 'Download'}
                                        </span>
                                      </Button>
                                    }
                                  >
                                    <div class="flex flex-wrap items-center gap-2 sm:flex-col sm:items-end">
                                      <span class="inline-flex items-center gap-1 text-xs font-medium text-emerald-400">
                                        <CheckIcon class="size-3.5" />
                                        Downloading sequentially
                                      </span>
                                      <Button
                                        variant="secondary"
                                        size="xs"
                                        class="active:scale-[0.98]"
                                        onClick={goToDownloads}
                                      >
                                        <span>Watch / Downloads</span>
                                        <ChevronRightIcon class="size-3.5" />
                                      </Button>
                                    </div>
                                  </Show>
                                </div>
                              </div>
                            </div>
                          )
                        }}
                      </Show>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          </div>
        )}
      </Show>
    </Dialog>
  )
}
