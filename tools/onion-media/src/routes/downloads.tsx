import { useAtomSet, useAtomValue } from '@effect/atom-solid'
import { Link, createFileRoute } from '@tanstack/solid-router'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import { For, Show, createMemo, createSignal } from 'solid-js'
import type {
  ApiRequestError,
  TorrentActionInput,
  TorrentDetailResponse,
} from '~/client/api'
import {
  addDownloadAtom,
  downloadsAtom,
  resultData,
  resultError,
  resultIsInitialLoading,
  torrentActionAtom,
  torrentDetailPollingAtom,
} from '~/client/atoms'
import {
  DownloadIcon,
  FileVideoIcon,
  HardDriveIcon,
  ListIcon,
  LoaderIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  SubtitlesIcon,
  TrashIcon,
} from '~/components/Icons'
import { Badge } from '~/components/ui/Badge'
import { Button, buttonVariants } from '~/components/ui/Button'
import { Dialog } from '~/components/ui/Dialog'
import { Input } from '~/components/ui/Input'
import { Progress } from '~/components/ui/Progress'
import { Tooltip } from '~/components/ui/Tooltip'
import type {
  AddDownloadInput,
  DiskStats,
  DownloadItem,
  DownloadStatus,
  MediaType,
  TorrentFileItem,
} from '~/lib/types'
import { cn, formatBytes, formatEta, formatSpeed } from '~/lib/utils'
import { createVirtualizer, createWindowVirtualizer } from '~/lib/virtual'

export const Route = createFileRoute('/downloads')({
  component: DownloadsPage,
})

function statusMeta(status: DownloadStatus): {
  label: string
  variant: 'emerald' | 'sky' | 'amber' | 'violet' | 'rose' | 'muted'
} {
  switch (status) {
    case 'downloading':
      return { label: 'Downloading', variant: 'emerald' }
    case 'paused':
      return { label: 'Paused', variant: 'muted' }
    case 'seeding':
      return { label: 'Seeding', variant: 'sky' }
    case 'completed':
      return { label: 'Done', variant: 'emerald' }
    case 'metadata':
      return { label: 'Metadata', variant: 'violet' }
    case 'checking':
      return { label: 'Checking', variant: 'amber' }
    case 'stalled':
      return { label: 'Stalled', variant: 'amber' }
    case 'error':
      return { label: 'Error', variant: 'rose' }
  }
}

function buildWatchHref(item: DownloadItem): string {
  const params = new URLSearchParams()
  if (item.playablePath) params.set('path', item.playablePath)
  params.set('hash', item.hash)
  params.set('title', item.name)
  return `/watch?${params.toString()}`
}

const DOWNLOAD_SKELETONS = [0, 1, 2]
const FILE_SKELETON_WIDTHS = ['w-3/4', 'w-2/3', 'w-5/6', 'w-3/5', 'w-4/5', 'w-1/2']

const idleTorrentDetailAtom: Atom.Atom<
  AsyncResult.AsyncResult<TorrentDetailResponse, ApiRequestError>
> = Atom.make(
  AsyncResult.initial<TorrentDetailResponse, ApiRequestError>(false),
)

function DownloadsPage() {
  const downloadsRes = useAtomValue(() => downloadsAtom)
  const addDownload = useAtomSet(() => addDownloadAtom, { mode: 'promise' })
  const runTorrentAction = useAtomSet(() => torrentActionAtom, {
    mode: 'promise',
  })

  const downloads = createMemo<DownloadItem[]>(
    () => resultData(downloadsRes())?.downloads ?? [],
  )
  const disk = createMemo<DiskStats | null>(
    () => resultData(downloadsRes())?.disk ?? null,
  )
  const loading = createMemo(() => resultIsInitialLoading(downloadsRes()))
  const [actionError, setActionError] = createSignal<string | null>(null)
  const error = createMemo(() => actionError() ?? resultError(downloadsRes()))
  const [busyHash, setBusyHash] = createSignal<string | null>(null)
  const [downloadsListEl, setDownloadsListEl] =
    createSignal<HTMLDivElement | null>(null)

  // + Magnet dialog state
  const [magnetOpen, setMagnetOpen] = createSignal(false)
  const [magnetUri, setMagnetUri] = createSignal('')
  const [magnetTitle, setMagnetTitle] = createSignal('')
  const [magnetType, setMagnetType] = createSignal<MediaType>('movie')
  const [magnetSeason, setMagnetSeason] = createSignal('')
  const [magnetVersion, setMagnetVersion] = createSignal('')
  const [magnetSubmitting, setMagnetSubmitting] = createSignal(false)
  const [magnetError, setMagnetError] = createSignal<string | null>(null)

  // Files dialog state
  const [filesTarget, setFilesTarget] = createSignal<DownloadItem | null>(null)
  const [fileActionError, setFileActionError] = createSignal<string | null>(null)
  const [updatingFileIdx, setUpdatingFileIdx] = createSignal<number | null>(null)
  const [filesScrollEl, setFilesScrollEl] =
    createSignal<HTMLDivElement | null>(null)

  const filesHash = createMemo(() => filesTarget()?.hash ?? '')
  const filesRes = useAtomValue(() => {
    const hash = filesHash()
    return hash ? torrentDetailPollingAtom(hash) : idleTorrentDetailAtom
  })
  const torrentFiles = createMemo<TorrentFileItem[]>(() =>
    filesHash() ? (resultData(filesRes())?.files ?? []) : [],
  )
  const filesLoading = createMemo(
    () => Boolean(filesHash()) && resultIsInitialLoading(filesRes()),
  )
  const filesError = createMemo(
    () => fileActionError() ?? (filesHash() ? resultError(filesRes()) : null),
  )

  // Delete confirm dialog state
  const [deleteTarget, setDeleteTarget] = createSignal<DownloadItem | null>(null)
  const [deleteFilesOnDisk, setDeleteFilesOnDisk] = createSignal(false)
  const [deleting, setDeleting] = createSignal(false)

  // Memoized counts so 2s polling updates don't re-trigger full virtualizer remeasurement
  const downloadCount = createMemo(() => downloads().length)
  const downloadsScrollMargin = createMemo(() => {
    error()
    return downloadsListEl()?.offsetTop ?? 0
  })

  const downloadsVirtualizer = createWindowVirtualizer<HTMLDivElement>(() => ({
    count: downloadCount(),
    estimateSize: () => 136,
    overscan: 5,
    gap: 12,
    scrollMargin: downloadsScrollMargin(),
  }))

  const torrentFilesCount = createMemo(() => torrentFiles().length)

  const filesVirtualizer = createVirtualizer<HTMLDivElement, HTMLDivElement>(
    () => ({
      count: torrentFilesCount(),
      getScrollElement: () => filesScrollEl(),
      estimateSize: () => 58,
      overscan: 8,
    }),
  )

  const postAction = async (input: TorrentActionInput): Promise<boolean> => {
    setBusyHash(input.hash)
    setActionError(null)
    try {
      await runTorrentAction(input)
      return true
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Torrent action failed',
      )
      return false
    } finally {
      setBusyHash(null)
    }
  }

  const handleTogglePause = (item: DownloadItem) => {
    const action = item.status === 'paused' ? 'resume' : 'pause'
    void postAction({ hash: item.hash, action })
  }

  const handleToggleSequential = (item: DownloadItem) => {
    void postAction({
      hash: item.hash,
      action: 'toggleSeq',
      enabled: !item.seqDl,
    })
  }

  const handleAddMagnet = async (e: SubmitEvent) => {
    e.preventDefault()
    const magnet = magnetUri().trim()
    if (!magnet) {
      setMagnetError('Paste a magnet URI first.')
      return
    }

    setMagnetSubmitting(true)
    setMagnetError(null)

    const seasonNum = Number.parseInt(magnetSeason().trim(), 10)
    const payload: AddDownloadInput = {
      magnet,
      title: magnetTitle().trim() || 'Magnet Download',
      type: magnetType(),
      season:
        magnetType() === 'series' && Number.isFinite(seasonNum) && seasonNum > 0
          ? seasonNum
          : undefined,
      versionLabel: magnetVersion().trim() || undefined,
    }

    try {
      await addDownload(payload)
      setMagnetUri('')
      setMagnetTitle('')
      setMagnetSeason('')
      setMagnetVersion('')
      setMagnetOpen(false)
    } catch (err) {
      setMagnetError(
        err instanceof Error ? err.message : 'Failed to add magnet',
      )
    } finally {
      setMagnetSubmitting(false)
    }
  }

  const openFilesModal = (item: DownloadItem) => {
    setFilesScrollEl(null)
    setFileActionError(null)
    setFilesTarget(item)
  }

  const setFilePriorities = async (
    hash: string,
    indices: number[],
    priority: number,
  ) => {
    if (indices.length === 0) return
    setUpdatingFileIdx(indices.length === 1 ? indices[0] : -1)
    setFileActionError(null)
    try {
      await runTorrentAction({
        hash,
        action: 'filePrio',
        indices,
        priority,
      })
    } catch (err) {
      setFileActionError(
        err instanceof Error ? err.message : 'Could not update file priority',
      )
    } finally {
      setUpdatingFileIdx(null)
    }
  }

  const confirmDelete = async () => {
    const target = deleteTarget()
    if (!target || deleting()) return
    setDeleting(true)
    const ok = await postAction({
      hash: target.hash,
      action: 'delete',
      deleteFiles: deleteFilesOnDisk(),
    })
    setDeleting(false)
    if (ok) {
      setDeleteTarget(null)
      setDeleteFilesOnDisk(false)
    }
  }

  return (
    <div class="w-full space-y-6">
      {/* Header bar */}
      <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 class="text-lg font-semibold tracking-tight text-zinc-100">
            Downloads
          </h1>
          <p class="text-xs text-zinc-500">
            Torrents download sequentially so you can watch as soon as the first
            pieces arrive.
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-2.5">
          <Show when={disk()}>
            {(d) => (
              <div class="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/60 px-2.5 py-1.5 text-xs text-zinc-400 tabular-nums transition-colors hover:border-zinc-700/80">
                <HardDriveIcon class="size-3.5 text-zinc-500" />
                <span>
                  <strong class="font-medium text-zinc-200">
                    {formatBytes(d().freeBytes)}
                  </strong>{' '}
                  free / {formatBytes(d().totalBytes)}
                </span>
              </div>
            )}
          </Show>

          <Button
            variant="secondary"
            size="sm"
            class="transition-all duration-150 active:scale-[0.98]"
            onClick={() => {
              setMagnetError(null)
              setMagnetOpen(true)
            }}
          >
            <PlusIcon class="size-3.5" />
            <span>Magnet</span>
          </Button>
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
        <div class="space-y-3" aria-label="Loading downloads">
          <For each={DOWNLOAD_SKELETONS}>
            {() => (
              <div class="animate-fade-in-up rounded-xl border border-zinc-800/80 bg-zinc-900/50 p-4">
                <div class="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                  <div class="min-w-0 flex-1 space-y-3">
                    <div class="flex flex-wrap items-center gap-2">
                      <div class="h-4 w-56 max-w-full rounded skeleton-shimmer" />
                      <div class="h-5 w-20 rounded skeleton-shimmer" />
                      <div class="h-5 w-24 rounded-full skeleton-shimmer" />
                    </div>
                    <div class="flex items-center gap-3">
                      <div class="h-2 flex-1 rounded-full skeleton-shimmer" />
                      <div class="h-3.5 w-10 rounded skeleton-shimmer" />
                    </div>
                    <div class="flex flex-wrap items-center gap-4">
                      <div class="h-3 w-28 rounded skeleton-shimmer" />
                      <div class="h-3 w-20 rounded skeleton-shimmer" />
                      <div class="h-3 w-24 rounded skeleton-shimmer" />
                    </div>
                  </div>
                  <div class="flex flex-wrap items-center gap-2 shrink-0 pt-1 lg:pt-0">
                    <div class="h-8 w-20 rounded-md skeleton-shimmer" />
                    <div class="h-8 w-18 rounded-md skeleton-shimmer" />
                    <div class="h-8 w-16 rounded-md skeleton-shimmer" />
                    <div class="size-8 rounded-md skeleton-shimmer" />
                  </div>
                </div>
              </div>
            )}
          </For>
        </div>
      </Show>

      {/* Empty state */}
      <Show when={!loading() && downloads().length === 0}>
        <div class="animate-fade-in-up flex flex-col items-center justify-center rounded-xl border border-zinc-800/80 bg-zinc-900/30 py-16 text-center px-4">
          <DownloadIcon class="mb-3 size-6 text-zinc-600" />
          <p class="text-sm font-medium text-zinc-300">No active downloads</p>
          <p class="mt-1 text-xs text-zinc-500">
            Search for a movie or show, or paste a magnet link directly.
          </p>
          <div class="mt-4 flex items-center gap-2">
            <Link
              to="/"
              class={cn(
                buttonVariants({ variant: 'primary', size: 'sm' }),
                'transition-all duration-150 active:scale-[0.98]',
              )}
            >
              Browse Search
            </Link>
            <Button
              variant="outline"
              size="sm"
              class="transition-all duration-150 active:scale-[0.98]"
              onClick={() => setMagnetOpen(true)}
            >
              <PlusIcon class="size-3.5" />
              <span>Add Magnet</span>
            </Button>
          </div>
        </div>
      </Show>

      {/* Virtualized torrent rows */}
      <Show when={!loading() && downloads().length > 0}>
        <div
          ref={(el) => setDownloadsListEl(el)}
          style={{
            height: `${downloadsVirtualizer().getTotalSize()}px`,
            width: '100%',
            position: 'relative',
          }}
        >
          <For each={downloadsVirtualizer().getVirtualItems()}>
            {(vItem) => (
              <div
                data-index={vItem.index}
                ref={(el) => downloadsVirtualizer().measureElement(el)}
                style={{
                  position: 'absolute',
                  top: '0',
                  left: '0',
                  width: '100%',
                  transform: `translateY(${vItem.start - downloadsVirtualizer().options.scrollMargin}px)`,
                }}
              >
                <Show when={downloads()[vItem.index]}>
                  {(item) => {
                    const meta = () => statusMeta(item().status)
                    const pct = () =>
                      Math.max(0, Math.min(100, item().progress * 100))
                    const isBusy = () => busyHash() === item().hash
                    const isPaused = () => item().status === 'paused'

                    return (
                      <div class="animate-fade-in-up rounded-xl border border-zinc-800/80 bg-zinc-900/50 p-4 transition-all duration-150 hover:border-zinc-700/90 hover:bg-zinc-900/70">
                        <div class="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                          <div class="min-w-0 flex-1 space-y-2.5">
                            {/* Title + badges */}
                            <div class="flex flex-wrap items-center gap-2">
                              <h2 class="text-sm font-medium text-zinc-100 break-words">
                                {item().name}
                              </h2>
                              <Badge variant={meta().variant}>
                                {meta().label}
                              </Badge>

                              <Tooltip
                                content={
                                  item().seqDl
                                    ? 'Sequential download enabled — click to disable'
                                    : 'Sequential download off — click to enable'
                                }
                              >
                                <button
                                  type="button"
                                  disabled={isBusy()}
                                  onClick={() => handleToggleSequential(item())}
                                  class={cn(
                                    'inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold tracking-wider transition-all duration-150 active:scale-[0.98] cursor-pointer disabled:opacity-50',
                                    item().seqDl
                                      ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                                      : 'border-zinc-800 bg-zinc-900 text-zinc-500 hover:border-zinc-700 hover:text-zinc-300',
                                  )}
                                >
                                  {item().seqDl ? 'SEQ' : 'SEQ OFF'}
                                </button>
                              </Tooltip>

                              {/* Watchable (streaming) pill */}
                              <Show
                                when={
                                  item().watchable && item().progress < 0.999
                                }
                              >
                                <Tooltip
                                  content={
                                    item().watchableReason ||
                                    'Download speed exceeds video playback bitrate'
                                  }
                                >
                                  <span class="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium leading-tight text-emerald-300 shadow-[0_0_12px_-3px_rgba(16,185,129,0.45)] transition-colors hover:bg-emerald-500/20 tabular-nums">
                                    <span class="relative flex size-1.5 shrink-0">
                                      <span class="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                                      <span class="relative inline-flex size-1.5 rounded-full bg-emerald-400" />
                                    </span>
                                    <span>
                                      Watchable
                                      <Show when={item().speedRatio > 0}>
                                        {` · ${item().speedRatio.toFixed(1)}×`}
                                      </Show>
                                    </span>
                                  </span>
                                </Tooltip>
                              </Show>

                              {/* Watchable (completed) pill */}
                              <Show
                                when={
                                  item().watchable && item().progress >= 0.999
                                }
                              >
                                <Tooltip
                                  content={
                                    item().watchableReason ||
                                    'Download complete — ready to watch'
                                  }
                                >
                                  <span class="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/35 bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium leading-tight text-emerald-300 transition-colors hover:bg-emerald-500/20">
                                    <span class="size-1.5 shrink-0 rounded-full bg-emerald-400" />
                                    <span>Watchable · Ready</span>
                                  </span>
                                </Tooltip>
                              </Show>

                              {/* Slow streaming warning pill */}
                              <Show
                                when={
                                  !item().watchable &&
                                  item().seqDl &&
                                  item().playableReady &&
                                  item().dlspeed > 0
                                }
                              >
                                <Tooltip
                                  content={
                                    item().watchableReason ||
                                    'Download speed is currently slower than playback bitrate'
                                  }
                                >
                                  <span class="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium leading-tight text-amber-300 transition-colors hover:bg-amber-500/20 tabular-nums">
                                    <span class="size-1.5 shrink-0 rounded-full bg-amber-400" />
                                    <span>
                                      Slow · {item().speedRatio.toFixed(1)}×
                                    </span>
                                  </span>
                                </Tooltip>
                              </Show>
                            </div>

                            {/* Progress bar + percentage */}
                            <div class="flex items-center gap-3">
                              <Progress
                                value={pct()}
                                class="flex-1"
                                barClass={
                                  item().status === 'completed' ||
                                  item().status === 'seeding'
                                    ? 'bg-emerald-400'
                                    : item().status === 'paused'
                                      ? 'bg-zinc-500'
                                      : item().status === 'error'
                                        ? 'bg-red-500'
                                        : 'bg-zinc-100'
                                }
                              />
                              <span class="w-12 text-right text-xs font-medium text-zinc-300 tabular-nums">
                                {pct().toFixed(1)}%
                              </span>
                            </div>

                            {/* Stats row */}
                            <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-zinc-400 tabular-nums">
                              <span>
                                {formatBytes(item().downloaded)} /{' '}
                                {formatBytes(item().size)}
                              </span>
                              <Show when={item().dlspeed > 0}>
                                <span class="text-emerald-400">
                                  ↓ {formatSpeed(item().dlspeed)}
                                </span>
                              </Show>
                              <Show when={item().upspeed > 0}>
                                <span class="text-sky-400">
                                  ↑ {formatSpeed(item().upspeed)}
                                </span>
                              </Show>
                              <Show
                                when={
                                  item().status === 'downloading' &&
                                  item().eta > 0
                                }
                              >
                                <span>ETA {formatEta(item().eta)}</span>
                              </Show>
                              <span class="text-zinc-500">
                                {item().numSeeds} seeds · {item().numLeechs}{' '}
                                peers
                              </span>
                            </div>
                          </div>

                          {/* Action buttons */}
                          <div class="flex flex-wrap items-center gap-2 shrink-0 pt-1 lg:pt-0">
                            <Show
                              when={item().playableReady && item().playablePath}
                              fallback={
                                <Tooltip
                                  content={
                                    item().watchableReason ||
                                    'Waiting for sequential header pieces to download'
                                  }
                                >
                                  <Button variant="outline" size="sm" disabled>
                                    <LoaderIcon class="size-3.5 text-zinc-500" />
                                    <span>Buffering...</span>
                                  </Button>
                                </Tooltip>
                              }
                            >
                              <Tooltip
                                content={
                                  item().watchableReason ||
                                  'Open player and watch now'
                                }
                              >
                                <a
                                  href={buildWatchHref(item())}
                                  class={cn(
                                    buttonVariants({
                                      variant: 'primary',
                                      size: 'sm',
                                    }),
                                    'transition-all duration-150 active:scale-[0.98]',
                                  )}
                                >
                                  <PlayIcon class="size-3.5 fill-current" />
                                  <span>Watch</span>
                                </a>
                              </Tooltip>
                            </Show>

                            <Tooltip
                              content={
                                isPaused()
                                  ? 'Resume torrent download'
                                  : 'Pause torrent download'
                              }
                            >
                              <Button
                                variant="secondary"
                                size="sm"
                                class="transition-all duration-150 active:scale-[0.98]"
                                disabled={isBusy()}
                                onClick={() => handleTogglePause(item())}
                              >
                                <Show
                                  when={isPaused()}
                                  fallback={<PauseIcon class="size-3.5" />}
                                >
                                  <PlayIcon class="size-3.5" />
                                </Show>
                                <span>{isPaused() ? 'Resume' : 'Pause'}</span>
                              </Button>
                            </Tooltip>

                            <Tooltip content="Select files & adjust download priorities">
                              <Button
                                variant="outline"
                                size="sm"
                                class="transition-all duration-150 active:scale-[0.98]"
                                onClick={() => openFilesModal(item())}
                              >
                                <ListIcon class="size-3.5" />
                                <span>Files</span>
                              </Button>
                            </Tooltip>

                            <Tooltip content="Delete torrent">
                              <Button
                                variant="destructive"
                                size="icon"
                                aria-label={`Delete ${item().name}`}
                                class="transition-all duration-150 active:scale-[0.98]"
                                onClick={() => {
                                  setDeleteFilesOnDisk(false)
                                  setDeleteTarget(item())
                                }}
                              >
                                <TrashIcon class="size-3.5" />
                              </Button>
                            </Tooltip>
                          </div>
                        </div>
                      </div>
                    )
                  }}
                </Show>
              </div>
            )}
          </For>
        </div>
      </Show>

      {/* + Magnet Dialog */}
      <Dialog
        open={magnetOpen()}
        onOpenChange={setMagnetOpen}
        title="Add Magnet Link"
        description="Sequential download is enabled automatically."
      >
        <form onSubmit={(e) => void handleAddMagnet(e)} class="space-y-4">
          <div class="space-y-1.5">
            <label class="text-xs font-medium text-zinc-300">Magnet URI</label>
            <textarea
              rows={3}
              required
              value={magnetUri()}
              onInput={(e) => setMagnetUri(e.currentTarget.value)}
              placeholder="magnet:?xt=urn:btih:..."
              class="w-full rounded-md border border-zinc-800 bg-zinc-900/70 px-3 py-2 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-600 focus:outline-none focus:ring-2 focus:ring-zinc-600/30"
            />
          </div>

          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div class="space-y-1.5">
              <label class="text-xs font-medium text-zinc-300">
                Title <span class="text-zinc-500">(optional)</span>
              </label>
              <Input
                value={magnetTitle()}
                onInput={(e) => setMagnetTitle(e.currentTarget.value)}
                placeholder="e.g. Dune Part Two (2024)"
                autocomplete="off"
              />
            </div>

            <div class="space-y-1.5">
              <label class="text-xs font-medium text-zinc-300">
                Version label <span class="text-zinc-500">(optional)</span>
              </label>
              <Input
                value={magnetVersion()}
                onInput={(e) => setMagnetVersion(e.currentTarget.value)}
                placeholder="e.g. English, Latino, Dual"
                autocomplete="off"
              />
            </div>
          </div>

          <div class="flex flex-wrap items-end gap-3">
            <div class="space-y-1.5">
              <label class="text-xs font-medium text-zinc-300">Type</label>
              <div class="inline-flex h-9 items-center rounded-md border border-zinc-800 bg-zinc-900/60 p-0.5">
                <button
                  type="button"
                  onClick={() => setMagnetType('movie')}
                  class={cn(
                    'h-full rounded px-3 text-xs font-medium transition-colors cursor-pointer',
                    magnetType() === 'movie'
                      ? 'bg-zinc-100 text-zinc-950'
                      : 'text-zinc-400 hover:text-zinc-100',
                  )}
                >
                  Movie
                </button>
                <button
                  type="button"
                  onClick={() => setMagnetType('series')}
                  class={cn(
                    'h-full rounded px-3 text-xs font-medium transition-colors cursor-pointer',
                    magnetType() === 'series'
                      ? 'bg-zinc-100 text-zinc-950'
                      : 'text-zinc-400 hover:text-zinc-100',
                  )}
                >
                  TV Show
                </button>
              </div>
            </div>

            <Show when={magnetType() === 'series'}>
              <div class="w-28 space-y-1.5">
                <label class="text-xs font-medium text-zinc-300">Season</label>
                <Input
                  type="number"
                  min={1}
                  value={magnetSeason()}
                  onInput={(e) => setMagnetSeason(e.currentTarget.value)}
                  placeholder="1"
                />
              </div>
            </Show>
          </div>

          <Show when={magnetError()}>
            {(err) => <p class="text-xs text-red-400">{err()}</p>}
          </Show>

          <div class="flex justify-end gap-2 pt-2">
            <Button
              variant="ghost"
              size="sm"
              class="transition-all duration-150 active:scale-[0.98]"
              onClick={() => setMagnetOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              class="transition-all duration-150 active:scale-[0.98]"
              disabled={magnetSubmitting()}
            >
              <Show
                when={magnetSubmitting()}
                fallback={<DownloadIcon class="size-3.5" />}
              >
                <LoaderIcon class="size-3.5" />
              </Show>
              <span>{magnetSubmitting() ? 'Adding...' : 'Start Download'}</span>
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Torrent Files Dialog */}
      <Dialog
        open={filesTarget() !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) {
            setFilesTarget(null)
            setFilesScrollEl(null)
          }
        }}
        title={filesTarget()?.name ?? 'Torrent Files'}
        description="Check or uncheck files to download or skip them."
        class="max-w-2xl"
      >
        <Show when={filesTarget()}>
          {(target) => (
            <div class="space-y-3">
              {/* Initial loading skeleton */}
              <Show when={filesLoading()}>
                <div class="space-y-3" aria-label="Loading torrent files">
                  <div class="flex items-center justify-between gap-2 pb-1">
                    <div class="h-3.5 w-28 rounded skeleton-shimmer" />
                    <div class="flex items-center gap-1.5">
                      <div class="h-7 w-18 rounded skeleton-shimmer" />
                      <div class="h-7 w-20 rounded skeleton-shimmer" />
                    </div>
                  </div>
                  <div class="divide-y divide-zinc-800/70 rounded-lg border border-zinc-800/80 bg-zinc-900/40">
                    <For each={FILE_SKELETON_WIDTHS}>
                      {(width) => (
                        <div class="flex items-start gap-3 px-3 py-2.5">
                          <div class="mt-0.5 size-4 shrink-0 rounded skeleton-shimmer" />
                          <div class="min-w-0 flex-1 space-y-2">
                            <div
                              class={cn('h-3.5 rounded skeleton-shimmer', width)}
                            />
                            <div class="flex items-center gap-3">
                              <div class="h-2.5 w-14 rounded skeleton-shimmer" />
                              <div class="h-2.5 w-8 rounded skeleton-shimmer" />
                            </div>
                          </div>
                        </div>
                      )}
                    </For>
                  </div>
                </div>
              </Show>

              <Show when={!filesLoading() && filesError()}>
                {(err) => (
                  <div class="animate-fade-in-up rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-center text-xs text-red-300">
                    {err()}
                  </div>
                )}
              </Show>

              {/* Metadata still downloading from peers — pulsing skeleton + auto-poll */}
              <Show
                when={
                  !filesLoading() &&
                  !filesError() &&
                  torrentFiles().length === 0
                }
              >
                <div class="animate-fade-in-up space-y-3">
                  <div class="flex items-center justify-between gap-2 rounded-lg border border-violet-500/25 bg-violet-500/10 px-3 py-2 text-xs text-violet-200">
                    <div class="flex items-center gap-2">
                      <LoaderIcon class="size-3.5 shrink-0 text-violet-300" />
                      <span class="font-medium">
                        Fetching file list from peers...
                      </span>
                    </div>
                    <span class="text-[11px] text-violet-300/70">
                      Auto-updating
                    </span>
                  </div>
                  <div class="divide-y divide-zinc-800/70 rounded-lg border border-zinc-800/80 bg-zinc-900/40 opacity-75 animate-pulse">
                    <For each={FILE_SKELETON_WIDTHS}>
                      {(width) => (
                        <div class="flex items-start gap-3 px-3 py-2.5">
                          <div class="mt-0.5 size-4 shrink-0 rounded skeleton-shimmer" />
                          <div class="min-w-0 flex-1 space-y-2">
                            <div
                              class={cn('h-3.5 rounded skeleton-shimmer', width)}
                            />
                            <div class="flex items-center gap-3">
                              <div class="h-2.5 w-14 rounded skeleton-shimmer" />
                              <div class="h-2.5 w-8 rounded skeleton-shimmer" />
                            </div>
                          </div>
                        </div>
                      )}
                    </For>
                  </div>
                </div>
              </Show>

              {/* Virtualized torrent files list */}
              <Show when={!filesLoading() && torrentFiles().length > 0}>
                <div class="flex flex-wrap items-center justify-between gap-2 pb-1">
                  <span class="text-xs text-zinc-500 tabular-nums">
                    {torrentFiles().filter((f) => f.priority > 0).length} of{' '}
                    {torrentFiles().length} selected
                  </span>
                  <div class="flex items-center gap-1.5">
                    <Button
                      variant="outline"
                      size="xs"
                      class="transition-all duration-150 active:scale-[0.98]"
                      disabled={updatingFileIdx() !== null}
                      onClick={() =>
                        void setFilePriorities(
                          target().hash,
                          torrentFiles().map((f) => f.index),
                          1,
                        )
                      }
                    >
                      Select all
                    </Button>
                    <Button
                      variant="outline"
                      size="xs"
                      class="transition-all duration-150 active:scale-[0.98]"
                      disabled={updatingFileIdx() !== null}
                      onClick={() =>
                        void setFilePriorities(
                          target().hash,
                          torrentFiles()
                            .filter((f) => !f.isVideo && !f.isSubtitle)
                            .map((f) => f.index),
                          0,
                        )
                      }
                    >
                      Skip extras
                    </Button>
                  </div>
                </div>

                <div
                  ref={(el) => setFilesScrollEl(el)}
                  class="max-h-[55vh] overflow-y-auto rounded-lg border border-zinc-800/80 bg-zinc-900/40"
                >
                  <div
                    style={{
                      height: `${filesVirtualizer().getTotalSize()}px`,
                      width: '100%',
                      position: 'relative',
                    }}
                  >
                    <For each={filesVirtualizer().getVirtualItems()}>
                      {(vItem) => (
                        <div
                          data-index={vItem.index}
                          ref={(el) => filesVirtualizer().measureElement(el)}
                          style={{
                            position: 'absolute',
                            top: '0',
                            left: '0',
                            width: '100%',
                            transform: `translateY(${vItem.start}px)`,
                          }}
                        >
                          <Show when={torrentFiles()[vItem.index]}>
                            {(file) => {
                              const enabled = () => file().priority > 0
                              const filePct = () =>
                                Math.max(
                                  0,
                                  Math.min(100, file().progress * 100),
                                )

                              return (
                                <label
                                  class={cn(
                                    'flex items-start gap-3 px-3 py-2.5 text-xs transition-colors duration-150 hover:bg-zinc-900/70 cursor-pointer',
                                    vItem.index < torrentFiles().length - 1 &&
                                      'border-b border-zinc-800/70',
                                  )}
                                >
                                  <input
                                    type="checkbox"
                                    checked={enabled()}
                                    disabled={updatingFileIdx() !== null}
                                    onChange={() =>
                                      void setFilePriorities(
                                        target().hash,
                                        [file().index],
                                        enabled() ? 0 : 1,
                                      )
                                    }
                                    class="mt-0.5 size-4 rounded border-zinc-700 bg-zinc-900 accent-zinc-100 cursor-pointer"
                                  />
                                  <div class="min-w-0 flex-1 space-y-1">
                                    <div class="flex items-center gap-1.5">
                                      <Show when={file().isVideo}>
                                        <FileVideoIcon class="size-3.5 shrink-0 text-sky-400" />
                                      </Show>
                                      <Show when={file().isSubtitle}>
                                        <SubtitlesIcon class="size-3.5 shrink-0 text-emerald-400" />
                                      </Show>
                                      <span
                                        class={cn(
                                          'break-all leading-snug',
                                          enabled()
                                            ? 'text-zinc-200'
                                            : 'text-zinc-500 line-through',
                                        )}
                                      >
                                        {file().name}
                                      </span>
                                    </div>
                                    <div class="flex items-center gap-3 text-[11px] text-zinc-500 tabular-nums">
                                      <span>{formatBytes(file().size)}</span>
                                      <span>{filePct().toFixed(0)}%</span>
                                      <Show when={!enabled()}>
                                        <span class="text-zinc-600">
                                          Skipped
                                        </span>
                                      </Show>
                                    </div>
                                  </div>
                                </label>
                              )
                            }}
                          </Show>
                        </div>
                      )}
                    </For>
                  </div>
                </div>
              </Show>
            </div>
          )}
        </Show>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <Dialog
        open={deleteTarget() !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) setDeleteTarget(null)
        }}
        title="Delete Torrent"
        class="max-w-md"
      >
        <Show when={deleteTarget()}>
          {(target) => (
            <div class="space-y-4">
              <p class="text-sm text-zinc-300 break-words">
                Remove <span class="font-medium text-zinc-100">{target().name}</span>{' '}
                from qBittorrent?
              </p>

              <label class="flex items-center gap-2.5 rounded-lg border border-zinc-800 bg-zinc-900/60 p-3 text-xs text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={deleteFilesOnDisk()}
                  onChange={(e) =>
                    setDeleteFilesOnDisk(e.currentTarget.checked)
                  }
                  class="size-4 rounded border-zinc-700 bg-zinc-900 accent-red-500 cursor-pointer"
                />
                <span>Delete downloaded files from disk</span>
              </label>

              <div class="flex justify-end gap-2 pt-1">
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
                  onClick={() => void confirmDelete()}
                >
                  <Show
                    when={deleting()}
                    fallback={<TrashIcon class="size-3.5" />}
                  >
                    <LoaderIcon class="size-3.5" />
                  </Show>
                  <span>{deleting() ? 'Deleting...' : 'Delete'}</span>
                </Button>
              </div>
            </div>
          )}
        </Show>
      </Dialog>
    </div>
  )
}
