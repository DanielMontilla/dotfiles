import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-solid'
import { isServer } from '@solidjs/web'
import type { JSX } from '@solidjs/web'
import { Effect } from 'effect'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import type Hls from 'hls.js'
import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  onSettled,
} from 'solid-js'
import {
  type ApiRequestError,
  OnionApi,
  type TorrentDetailResponse,
} from '~/client/api'
import {
  mediaProbeAtom,
  openSubsAtom,
  resultData,
  resultError,
  resultIsFetching,
  resultIsInitialLoading,
  saveRemoteSubAtom,
  torrentDetailPollingAtom,
} from '~/client/atoms'
import type {
  AudioTrackInfo,
  DownloadItem,
  MediaProbeInfo,
  MediaType,
  OpenSubResult,
  SubtitleTrackInfo,
} from '~/lib/types'
import { cn, formatDuration, formatSpeed } from '~/lib/utils'

export interface VideoPlayerProps {
  path: string
  hash?: string
  title?: string
  imdbId?: string
  type?: MediaType
  backLink?: JSX.Element
}

interface SubtitleCue {
  start: number
  end: number
  lines: string[]
}

interface LocalSubtitleTrack extends SubtitleTrackInfo {
  cues: SubtitleCue[]
}

const idleProbeAtom: Atom.Atom<
  AsyncResult.AsyncResult<MediaProbeInfo, ApiRequestError>
> = Atom.make(AsyncResult.initial<MediaProbeInfo, ApiRequestError>(false))

const idleTorrentDetailAtom: Atom.Atom<
  AsyncResult.AsyncResult<TorrentDetailResponse, ApiRequestError>
> = Atom.make(
  AsyncResult.initial<TorrentDetailResponse, ApiRequestError>(false),
)

const idleOpenSubsAtom: Atom.Atom<
  AsyncResult.AsyncResult<OpenSubResult[], ApiRequestError>
> = Atom.make(AsyncResult.initial<OpenSubResult[], ApiRequestError>(false))

type PlaybackMode = 'hls' | 'direct'
type PopoverKind = 'audio' | 'subtitles' | 'settings' | null
type SubSize = 'sm' | 'md' | 'lg'

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5] as const

const HOTKEY_LIST: ReadonlyArray<{ keys: string; desc: string }> = [
  { keys: 'Space / K', desc: 'Play / Pause' },
  { keys: '← / →', desc: 'Seek −5s / +5s' },
  { keys: 'J / L', desc: 'Seek −10s / +10s' },
  { keys: '↑ / ↓', desc: 'Volume +5% / −5%' },
  { keys: 'M', desc: 'Toggle mute' },
  { keys: 'F', desc: 'Toggle fullscreen' },
  { keys: 'A', desc: 'Cycle audio track' },
  { keys: 'C', desc: 'Cycle subtitle track' },
  { keys: 'V', desc: 'Toggle subtitles on/off' },
  { keys: 'G / H', desc: 'Subtitle delay −100ms / +100ms' },
  { keys: '[ / ]', desc: 'Playback speed −0.25x / +0.25x' },
  { keys: '0 – 9', desc: 'Jump to 0% – 90%' },
  { keys: '?', desc: 'Toggle this cheatsheet' },
]

function parseTimestamp(raw: string): number {
  const cleaned = raw.trim().replace(',', '.')
  const parts = cleaned.split(':')
  if (parts.length === 3) {
    const h = Number.parseFloat(parts[0])
    const m = Number.parseFloat(parts[1])
    const s = Number.parseFloat(parts[2])
    if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) {
      return h * 3600 + m * 60 + s
    }
  } else if (parts.length === 2) {
    const m = Number.parseFloat(parts[0])
    const s = Number.parseFloat(parts[1])
    if (Number.isFinite(m) && Number.isFinite(s)) {
      return m * 60 + s
    }
  }
  return Number.NaN
}

function cleanCueLine(line: string): string {
  return line
    .replace(/\{\\[^}]*\}/g, '') // ASS override tags e.g. {\an8}
    .replace(/<[^>]+>/g, '') // HTML/WebVTT tags e.g. <i>, <c.color>
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .trim()
}

function parseSubtitles(raw: string): SubtitleCue[] {
  const normalized = raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
  const blocks = normalized.split(/\n{2,}/)
  const cues: SubtitleCue[] = []

  for (const block of blocks) {
    const rawLines = block
      .split('\n')
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0)
    if (rawLines.length === 0) continue

    const first = rawLines[0].trim()
    if (
      first.startsWith('WEBVTT') ||
      first.startsWith('NOTE') ||
      first.startsWith('STYLE') ||
      first.startsWith('REGION')
    ) {
      continue
    }

    const timingIdx = rawLines.findIndex((l) => l.includes('-->'))
    if (timingIdx === -1) continue

    const timingLine = rawLines[timingIdx]
    const arrowParts = timingLine.split('-->')
    if (arrowParts.length < 2) continue

    const start = parseTimestamp(arrowParts[0])
    const endToken = arrowParts[1].trim().split(/\s+/)[0] ?? ''
    const end = parseTimestamp(endToken)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      continue
    }

    const textLines = rawLines
      .slice(timingIdx + 1)
      .map(cleanCueLine)
      .filter((l) => l.length > 0)

    if (textLines.length > 0) {
      cues.push({ start, end, lines: textLines })
    }
  }

  cues.sort((a, b) => a.start - b.start)
  return cues
}

function formatDelayMs(seconds: number): string {
  const ms = Math.round(seconds * 1000)
  if (ms === 0) return '0ms'
  return `${ms > 0 ? '+' : ''}${ms}ms`
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n))
}

function fileNameFromPath(filePath: string): string {
  const parts = filePath.split(/[\\/]/)
  return parts[parts.length - 1] || filePath
}

/* ---------- Self-Contained Inline SVG Icons ---------- */

function PlayIcon(props: { class?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      class={props.class ?? 'h-5 w-5'}
    >
      <path d="M7.5 5.25a1 1 0 0 1 1.52-.85l10.5 6.75a1 1 0 0 1 0 1.7l-10.5 6.75A1 1 0 0 1 7.5 18.75V5.25Z" />
    </svg>
  )
}

function PauseIcon(props: { class?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      class={props.class ?? 'h-5 w-5'}
    >
      <rect x="6" y="4.5" width="4.25" height="15" rx="1.2" />
      <rect x="13.75" y="4.5" width="4.25" height="15" rx="1.2" />
    </svg>
  )
}

function VolumeHighIcon(props: { class?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class ?? 'h-5 w-5'}
    >
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
    </svg>
  )
}

function VolumeLowIcon(props: { class?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class ?? 'h-5 w-5'}
    >
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
    </svg>
  )
}

function VolumeMuteIcon(props: { class?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class ?? 'h-5 w-5'}
    >
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" />
      <line x1="22" y1="9" x2="16" y2="15" />
      <line x1="16" y1="9" x2="22" y2="15" />
    </svg>
  )
}

function AudioTracksIcon(props: { class?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.9"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class ?? 'h-5 w-5'}
    >
      <path d="M3 14v-3a9 9 0 0 1 18 0v3" />
      <path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3Z" />
      <path d="M3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3Z" />
    </svg>
  )
}

function SubtitlesIcon(props: { class?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.9"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class ?? 'h-5 w-5'}
    >
      <rect x="2" y="4" width="20" height="16" rx="2.5" />
      <path d="M6 12h4" />
      <path d="M14 12h4" />
      <path d="M6 16h8" />
      <path d="M17 16h1" />
    </svg>
  )
}

function SettingsIcon(props: { class?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.9"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class ?? 'h-5 w-5'}
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 .92-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51.92H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
    </svg>
  )
}

function FullscreenEnterIcon(props: { class?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class ?? 'h-5 w-5'}
    >
      <path d="M8 3H5a2 2 0 0 0-2 2v3" />
      <path d="M21 8V5a2 2 0 0 0-2-2h-3" />
      <path d="M3 16v3a2 2 0 0 0 2 2h3" />
      <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
    </svg>
  )
}

function FullscreenExitIcon(props: { class?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class ?? 'h-5 w-5'}
    >
      <path d="M8 3v3a2 2 0 0 1-2 2H3" />
      <path d="M21 8h-3a2 2 0 0 1-2-2V3" />
      <path d="M3 16h3a2 2 0 0 1 2 2v3" />
      <path d="M16 21v-3a2 2 0 0 1 2-2h3" />
    </svg>
  )
}

function KeyboardIcon(props: { class?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.9"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class ?? 'h-4 w-4'}
    >
      <rect x="2" y="5" width="20" height="14" rx="2" />
      <path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01M9 15h6" />
    </svg>
  )
}

function ExternalLinkIcon(props: { class?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class ?? 'h-3.5 w-3.5'}
    >
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </svg>
  )
}

function CheckIcon(props: { class?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2.4"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class ?? 'h-4 w-4'}
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  )
}

function UploadIcon(props: { class?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class ?? 'h-4 w-4'}
    >
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="17 8 12 3 7 8" />
      <line x1="12" y1="3" x2="12" y2="15" />
    </svg>
  )
}

function CloseIcon(props: { class?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class ?? 'h-4 w-4'}
    >
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  )
}

function SkipBackIcon(props: { class?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class ?? 'h-4 w-4'}
    >
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
    </svg>
  )
}

function SkipForwardIcon(props: { class?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class ?? 'h-4 w-4'}
    >
      <path d="M21 12a9 9 0 1 1-3-6.7L21 8" />
      <path d="M21 3v5h-5" />
    </svg>
  )
}

/* ---------- Main VideoPlayer Component ---------- */

export function VideoPlayer(props: VideoPlayerProps) {
  let containerEl: HTMLDivElement | undefined
  let videoEl: HTMLVideoElement | undefined
  let seekBarEl: HTMLDivElement | undefined
  let fileInputEl: HTMLInputElement | undefined

  let hlsInstance: Hls | null = null
  let activeSessionId: string | null = null
  let playbackSeq = 0
  let hideControlsTimer: ReturnType<typeof setTimeout> | undefined
  let osdTimer: ReturnType<typeof setTimeout> | undefined
  let directPendingSeek: { time: number; autoPlay: boolean } | null = null
  let hlsNetworkRetries = 0
  let startedProbeKey = ''
  const subCueCache = new Map<string, SubtitleCue[]>()

  // Cached media probe via Effect Atom
  const probeKey = createMemo(() =>
    props.path ? `${props.path}|${props.hash ?? ''}` : '',
  )
  const probeRes = useAtomValue(() => {
    const key = probeKey()
    return key ? mediaProbeAtom(key) : idleProbeAtom
  })
  const refreshProbe = useAtomRefresh(() => {
    const key = probeKey()
    return key ? mediaProbeAtom(key) : idleProbeAtom
  })

  const probeInfo = createMemo<MediaProbeInfo | null>(() =>
    probeKey() ? (resultData(probeRes()) ?? null) : null,
  )
  const probing = createMemo(
    () => Boolean(probeKey()) && resultIsInitialLoading(probeRes()),
  )
  const probeError = createMemo(() =>
    probeKey() ? resultError(probeRes()) : null,
  )

  // Core media state
  const [mode, setMode] = createSignal<PlaybackMode>('hls')
  const [streamOffset, setStreamOffset] = createSignal(0)
  const [playing, setPlaying] = createSignal(false)
  const [buffering, setBuffering] = createSignal(true)
  const [error, setError] = createSignal<string | null>(null)
  const [currentTime, setCurrentTime] = createSignal(0)
  const [duration, setDuration] = createSignal(0)
  const [bufferedEnd, setBufferedEnd] = createSignal(0)
  const [volume, setVolume] = createSignal(1)
  const [muted, setMuted] = createSignal(false)
  const [playbackRate, setPlaybackRate] = createSignal(1)
  const [isFullscreen, setIsFullscreen] = createSignal(false)

  // Audio tracks
  const [selectedAudioIndex, setSelectedAudioIndex] = createSignal(0)

  // Subtitles state
  const [localSubTracks, setLocalSubTracks] = createSignal<
    LocalSubtitleTrack[]
  >([])
  const [onlineSubKey, setOnlineSubKey] = createSignal('')
  const [onlineSubInputError, setOnlineSubInputError] = createSignal<
    string | null
  >(null)
  const [customImdbInput, setCustomImdbInput] = createSignal('')
  const [subSearchTypeOverride, setSubSearchTypeOverride] =
    createSignal<MediaType | null>(null)
  const [activeSubId, setActiveSubId] = createSignal<string | null>(null)
  const [lastSubId, setLastSubId] = createSignal<string | null>(null)
  const [cues, setCues] = createSignal<SubtitleCue[]>([])
  const [subLoading, setSubLoading] = createSignal(false)
  const [subError, setSubError] = createSignal<string | null>(null)
  const [subOffset, setSubOffset] = createSignal(0) // seconds; positive = later
  const [subSize, setSubSize] = createSignal<SubSize>('md')
  const [savingSubId, setSavingSubId] = createSignal<string | null>(null)
  const [savedSubIds, setSavedSubIds] = createSignal<Record<string, boolean>>(
    {},
  )

  const onlineSubsRes = useAtomValue(() => {
    const key = onlineSubKey()
    return key ? openSubsAtom(key) : idleOpenSubsAtom
  })
  const refreshOnlineSubs = useAtomRefresh(() => {
    const key = onlineSubKey()
    return key ? openSubsAtom(key) : idleOpenSubsAtom
  })
  const saveRemoteSub = useAtomSet(() => saveRemoteSubAtom, {
    mode: 'promise',
  })

  const onlineSubs = createMemo<OpenSubResult[]>(() =>
    onlineSubKey() ? (resultData(onlineSubsRes()) ?? []) : [],
  )
  const onlineSubLoading = createMemo(
    () => Boolean(onlineSubKey()) && resultIsFetching(onlineSubsRes()),
  )
  const onlineSubError = createMemo(() => {
    const inputErr = onlineSubInputError()
    if (inputErr) return inputErr
    if (!onlineSubKey()) return null
    const reqErr = resultError(onlineSubsRes())
    if (reqErr) return reqErr
    if (AsyncResult.isSuccess(onlineSubsRes()) && onlineSubs().length === 0) {
      return 'No OpenSubtitles found for this ID.'
    }
    return null
  })

  // Sequential download awareness (live 2s Effect Atom poll when hash is active)
  const activeDownloadHash = createMemo(
    () => props.hash || probeInfo()?.downloadHash || '',
  )
  const downloadRes = useAtomValue(() => {
    const hash = activeDownloadHash()
    return hash ? torrentDetailPollingAtom(hash) : idleTorrentDetailAtom
  })
  const downloadInfo = createMemo<DownloadItem | null>(() =>
    activeDownloadHash() ? (resultData(downloadRes())?.torrent ?? null) : null,
  )

  // UI & Controls visibility
  const [controlsVisible, setControlsVisible] = createSignal(true)
  const [controlsHovered, setControlsHovered] = createSignal(false)
  const [activePopover, setActivePopover] = createSignal<PopoverKind>(null)
  const [showHotkeys, setShowHotkeys] = createSignal(false)
  const [osdMessage, setOsdMessage] = createSignal<string | null>(null)

  // Seek bar scrubbing & hover preview
  const [isScrubbing, setIsScrubbing] = createSignal(false)
  const [scrubTime, setScrubTime] = createSignal(0)
  const [hoverTime, setHoverTime] = createSignal<number | null>(null)
  const [hoverPercent, setHoverPercent] = createSignal(0)

  // Derived values
  const displayTitle = createMemo(() => {
    if (props.title && props.title.trim()) return props.title.trim()
    const probed = probeInfo()
    if (probed?.fileName) return probed.fileName
    return fileNameFromPath(props.path)
  })

  const directStreamUrl = createMemo(
    () => `/api/media/direct?path=${encodeURIComponent(props.path)}`,
  )

  const downloadProgress = createMemo(() => {
    const dl = downloadInfo()
    if (dl) return clamp(dl.progress, 0, 1)
    const probe = probeInfo()
    if (probe?.isDownloading && typeof probe.downloadProgress === 'number') {
      return clamp(probe.downloadProgress, 0, 1)
    }
    return null
  })

  const isActivelyDownloading = createMemo(() => {
    const dl = downloadInfo()
    if (dl) return dl.progress < 1
    const probe = probeInfo()
    return Boolean(probe?.isDownloading && (probe.downloadProgress ?? 0) < 1)
  })

  const audioTracks = createMemo<AudioTrackInfo[]>(
    () => probeInfo()?.audioTracks ?? [],
  )

  const embeddedAndSidecarSubs = createMemo<SubtitleTrackInfo[]>(
    () => probeInfo()?.subtitleTracks ?? [],
  )

  const onlineAsTrackInfo = createMemo<SubtitleTrackInfo[]>(() =>
    onlineSubs().map((sub) => ({
      id: `online:${sub.id}`,
      source: 'opensubtitles' as const,
      language: sub.lang,
      label: sub.label,
      url: sub.url,
    })),
  )

  const allSelectableSubTracks = createMemo<SubtitleTrackInfo[]>(() => {
    const base = embeddedAndSidecarSubs().filter((t) => !t.isImageBased)
    return [...base, ...localSubTracks(), ...onlineAsTrackInfo()]
  })

  const effectiveImdbId = createMemo(
    () => customImdbInput().trim() || props.imdbId?.trim() || '',
  )

  const subSearchType = createMemo<MediaType>(
    () => subSearchTypeOverride() ?? props.type ?? 'movie',
  )

  const displayedTime = createMemo(() =>
    isScrubbing() ? scrubTime() : currentTime(),
  )

  const playedPercent = createMemo(() => {
    const dur = duration()
    if (dur <= 0) return 0
    return clamp((displayedTime() / dur) * 100, 0, 100)
  })

  const bufferedPercent = createMemo(() => {
    const dur = duration()
    if (dur <= 0) return 0
    return clamp((bufferedEnd() / dur) * 100, 0, 100)
  })

  const activeCues = createMemo(() => {
    if (!activeSubId()) return []
    const list = cues()
    if (list.length === 0) return []
    const t = currentTime() - subOffset()
    const visible: SubtitleCue[] = []
    for (let i = 0; i < list.length; i++) {
      const cue = list[i]
      if (cue.start > t) break
      if (cue.end >= t) visible.push(cue)
    }
    return visible
  })

  const uiVisible = createMemo(
    () =>
      controlsVisible() ||
      !playing() ||
      activePopover() !== null ||
      showHotkeys() ||
      controlsHovered() ||
      error() !== null,
  )

  const subTextSizeClass = createMemo(() => {
    const sz = subSize()
    if (sz === 'sm') return 'text-sm sm:text-base'
    if (sz === 'lg') return 'text-xl sm:text-3xl'
    return 'text-base sm:text-xl'
  })

  /* ---------- Helpers ---------- */

  function showOsd(message: string) {
    setOsdMessage(message)
    if (osdTimer) clearTimeout(osdTimer)
    osdTimer = setTimeout(() => {
      setOsdMessage(null)
    }, 1600)
  }

  function bumpControlsActivity() {
    setControlsVisible(true)
    if (hideControlsTimer) clearTimeout(hideControlsTimer)
    hideControlsTimer = setTimeout(() => {
      if (
        playing() &&
        !controlsHovered() &&
        activePopover() === null &&
        !showHotkeys()
      ) {
        setControlsVisible(false)
      }
    }, 3000)
  }

  function destroyHls() {
    if (hlsInstance) {
      hlsInstance.destroy()
      hlsInstance = null
    }
  }

  async function startHlsSession(
    mediaPath: string,
    startTime: number,
    audioIndex: number,
    autoPlay: boolean,
  ) {
    const seq = ++playbackSeq
    setBuffering(true)
    setError(null)
    hlsNetworkRetries = 0
    directPendingSeek = null

    try {
      const data = await Effect.runPromise(
        Effect.gen(function* () {
          const api = yield* OnionApi
          return yield* api.startHls({
            path: mediaPath,
            audioIndex,
            startTime: Math.max(0, Math.floor(startTime)),
            replaceSessionId: activeSessionId ?? undefined,
          })
        }).pipe(Effect.provide(OnionApi.layer)),
      )
      if (seq !== playbackSeq) return

      activeSessionId = data.sessionId
      setStreamOffset(data.startTime)
      setCurrentTime(data.startTime)
      setBufferedEnd(data.startTime)
      if (data.duration > 0 && duration() <= 0) {
        setDuration(data.duration)
      }

      const el = videoEl
      if (!el) return

      destroyHls()
      el.removeAttribute('src')

      const { default: HlsLib } = await import('hls.js')
      if (seq !== playbackSeq) return

      if (HlsLib.isSupported()) {
        const hls = new HlsLib({
          enableWorker: true,
          lowLatencyMode: false,
          maxBufferLength: 60,
          maxMaxBufferLength: 120,
          backBufferLength: 30,
          startPosition: 0,
        })
        hlsInstance = hls

        hls.on(HlsLib.Events.MANIFEST_PARSED, () => {
          if (seq !== playbackSeq || !videoEl) return
          videoEl.playbackRate = playbackRate()
          videoEl.volume = volume()
          videoEl.muted = muted()
          setBuffering(false)
          if (autoPlay) {
            void videoEl.play().catch(() => {
              setPlaying(false)
            })
          }
        })

        hls.on(HlsLib.Events.ERROR, (_event, errData) => {
          if (seq !== playbackSeq) return
          if (!errData.fatal) return

          if (errData.type === HlsLib.ErrorTypes.NETWORK_ERROR) {
            if (hlsNetworkRetries < 2) {
              hlsNetworkRetries++
              hls.startLoad()
              return
            }
            setError('HLS network error while loading segments.')
            setBuffering(false)
          } else if (errData.type === HlsLib.ErrorTypes.MEDIA_ERROR) {
            hls.recoverMediaError()
          } else {
            destroyHls()
            setError(`Playback error: ${errData.details || 'fatal HLS error'}`)
            setBuffering(false)
          }
        })

        hls.loadSource(data.playlistUrl)
        hls.attachMedia(el)
      } else if (el.canPlayType('application/vnd.apple.mpegurl')) {
        el.src = data.playlistUrl
        el.load()
        el.playbackRate = playbackRate()
        el.volume = volume()
        el.muted = muted()
        if (autoPlay) {
          void el.play().catch(() => {
            setPlaying(false)
          })
        }
      } else {
        showOsd('HLS unsupported — using Direct Stream')
        startDirectPlayback(mediaPath, startTime, autoPlay)
      }
    } catch (err) {
      if (seq !== playbackSeq) return
      const msg =
        err instanceof Error ? err.message : 'Failed to start HLS stream'
      setError(msg)
      setBuffering(false)
    }
  }

  function startDirectPlayback(
    mediaPath: string,
    startTime: number,
    autoPlay: boolean,
  ) {
    playbackSeq++
    destroyHls()
    activeSessionId = null
    setMode('direct')
    setStreamOffset(0)
    setError(null)
    setBuffering(true)

    const el = videoEl
    if (!el) return

    directPendingSeek = { time: Math.max(0, startTime), autoPlay }
    el.src = `/api/media/direct?path=${encodeURIComponent(mediaPath)}`
    el.load()
    el.playbackRate = playbackRate()
    el.volume = volume()
    el.muted = muted()
  }

  function switchMode(nextMode: PlaybackMode) {
    if (nextMode === mode()) return
    const targetTime = currentTime()
    const shouldPlay = playing()
    setMode(nextMode)

    if (nextMode === 'direct') {
      showOsd('Mode: Direct Stream')
      startDirectPlayback(props.path, targetTime, shouldPlay)
    } else {
      showOsd('Mode: HLS (Codec Safe)')
      void startHlsSession(
        props.path,
        targetTime,
        selectedAudioIndex(),
        shouldPlay,
      )
    }
  }

  function togglePlay() {
    const el = videoEl
    if (!el) return
    bumpControlsActivity()
    if (el.paused) {
      void el.play().catch(() => {
        setPlaying(false)
      })
    } else {
      el.pause()
    }
  }

  function seekTo(targetSeconds: number, announce?: string) {
    const el = videoEl
    if (!el) return
    const dur = duration()
    const clamped =
      dur > 0 ? clamp(targetSeconds, 0, Math.max(0, dur - 0.1)) : Math.max(0, targetSeconds)

    bumpControlsActivity()
    if (announce) {
      showOsd(announce)
    }

    if (mode() === 'direct') {
      el.currentTime = clamped
      setCurrentTime(clamped)
      return
    }

    // HLS mode: instant seek if inside current playlist/buffered window
    const offset = streamOffset()
    let windowEnd = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0
    if (el.seekable.length > 0) {
      windowEnd = Math.max(windowEnd, el.seekable.end(el.seekable.length - 1))
    }

    if (clamped >= offset && windowEnd > 0 && clamped <= offset + windowEnd) {
      el.currentTime = Math.max(0, clamped - offset)
      setCurrentTime(clamped)
    } else {
      const shouldPlay = !el.paused || playing()
      setCurrentTime(clamped)
      void startHlsSession(props.path, clamped, selectedAudioIndex(), shouldPlay)
    }
  }

  function seekRelative(deltaSeconds: number) {
    const next = currentTime() + deltaSeconds
    const sign = deltaSeconds >= 0 ? '+' : '−'
    seekTo(
      next,
      `${sign}${Math.abs(deltaSeconds)}s (${formatDuration(Math.max(0, next))})`,
    )
  }

  function setVolumeLevel(nextVol: number, showToast = false) {
    const el = videoEl
    const clamped = clamp(Math.round(nextVol * 100) / 100, 0, 1)
    setVolume(clamped)
    if (clamped > 0 && muted()) {
      setMuted(false)
      if (el) el.muted = false
    }
    if (el) el.volume = clamped
    if (showToast) {
      showOsd(`Volume: ${Math.round(clamped * 100)}%`)
    }
  }

  function toggleMute() {
    const el = videoEl
    const next = !muted()
    setMuted(next)
    if (el) el.muted = next
    showOsd(next ? 'Muted' : `Volume: ${Math.round(volume() * 100)}%`)
  }

  function setSpeed(nextRate: number) {
    const clamped = clamp(Math.round(nextRate * 100) / 100, 0.5, 2.5)
    setPlaybackRate(clamped)
    if (videoEl) videoEl.playbackRate = clamped
    showOsd(`Speed: ${clamped}x`)
  }

  function toggleFullscreen() {
    if (isServer || !containerEl) return
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {})
    } else {
      void containerEl.requestFullscreen().catch(() => {})
    }
  }

  function selectAudioTrack(track: AudioTrackInfo) {
    const targetTime = currentTime()
    const shouldPlay = playing()
    setSelectedAudioIndex(track.index)
    showOsd(`Audio: ${track.label}`)

    if (mode() === 'direct') {
      setMode('hls')
    }
    void startHlsSession(props.path, targetTime, track.index, shouldPlay)
  }

  function cycleAudioTrack() {
    const tracks = audioTracks()
    if (tracks.length <= 1) {
      showOsd(
        tracks[0] ? `Audio: ${tracks[0].label} (only track)` : 'No audio tracks',
      )
      return
    }
    const idx = tracks.findIndex((t) => t.index === selectedAudioIndex())
    const next = tracks[(idx + 1) % tracks.length]
    if (next) selectAudioTrack(next)
  }

  async function selectSubtitleTrack(track: SubtitleTrackInfo | null) {
    if (!track) {
      setActiveSubId(null)
      setCues([])
      setSubError(null)
      showOsd('Subtitles: Off')
      return
    }

    if (track.isImageBased) {
      showOsd('Image subtitles unsupported — pick .srt / online')
      return
    }

    setActiveSubId(track.id)
    setLastSubId(track.id)
    setSubError(null)

    // Local in-memory file track or cached cues?
    const localMatch = localSubTracks().find((t) => t.id === track.id)
    if (localMatch) {
      setCues(localMatch.cues)
      showOsd(`Subtitles: ${localMatch.label}`)
      return
    }

    const cached = subCueCache.get(track.id)
    if (cached) {
      setCues(cached)
      showOsd(`Subtitles: ${track.label}`)
      return
    }

    setSubLoading(true)
    try {
      let url = ''
      if (track.source === 'embedded' && typeof track.subIndex === 'number') {
        url = `/api/media/sub?path=${encodeURIComponent(props.path)}&subIndex=${track.subIndex}`
      } else if (track.source === 'sidecar' && track.path) {
        url = `/api/media/sub?subPath=${encodeURIComponent(track.path)}`
      } else if (track.source === 'opensubtitles' && track.url) {
        url = `/api/media/sub?remoteUrl=${encodeURIComponent(track.url)}`
      } else {
        throw new Error('Subtitle source is missing')
      }

      const res = await fetch(url)
      if (!res.ok) {
        throw new Error(`Failed to load subtitles (${res.status})`)
      }
      const vttText = await res.text()
      if (activeSubId() !== track.id) return

      const parsed = parseSubtitles(vttText)
      subCueCache.set(track.id, parsed)
      setCues(parsed)
      showOsd(`Subtitles: ${track.label}`)
    } catch (err) {
      if (activeSubId() !== track.id) return
      const msg =
        err instanceof Error ? err.message : 'Could not load subtitle track'
      setSubError(msg)
      setCues([])
      showOsd('Subtitle load failed')
    } finally {
      if (activeSubId() === track.id) {
        setSubLoading(false)
      }
    }
  }

  function cycleSubtitleTrack() {
    const tracks = allSelectableSubTracks()
    if (tracks.length === 0) {
      showOsd('No text subtitles available')
      return
    }
    const current = activeSubId()
    if (!current) {
      void selectSubtitleTrack(tracks[0])
      return
    }
    const idx = tracks.findIndex((t) => t.id === current)
    if (idx === -1 || idx === tracks.length - 1) {
      void selectSubtitleTrack(null)
    } else {
      void selectSubtitleTrack(tracks[idx + 1])
    }
  }

  function toggleSubtitles() {
    if (activeSubId()) {
      setActiveSubId(null)
      showOsd('Subtitles: Off')
      return
    }
    const tracks = allSelectableSubTracks()
    const targetId = lastSubId()
    const target =
      (targetId ? tracks.find((t) => t.id === targetId) : undefined) ?? tracks[0]
    if (target) {
      void selectSubtitleTrack(target)
    } else {
      showOsd('No subtitles loaded')
    }
  }

  function adjustSubOffset(deltaSec: number) {
    const next = Math.round((subOffset() + deltaSec) * 1000) / 1000
    setSubOffset(next)
    showOsd(`Sub delay: ${formatDelayMs(next)}`)
  }

  async function handleLocalSubFile(file: File | undefined) {
    if (!file) return
    try {
      const text = await file.text()
      const parsed = parseSubtitles(text)
      if (parsed.length === 0) {
        setSubError('Could not parse any cues from that file.')
        return
      }
      const id = `local:${Date.now()}:${file.name}`
      const track: LocalSubtitleTrack = {
        id,
        source: 'sidecar',
        language: 'local',
        label: `${file.name} (Local)`,
        cues: parsed,
      }
      setLocalSubTracks((prev) => [...prev, track])
      await selectSubtitleTrack(track)
    } catch {
      setSubError('Failed to read local subtitle file.')
    }
  }

  function triggerOnlineSubtitles(
    type: MediaType,
    imdbId: string,
    force = false,
  ) {
    const trimmed = imdbId.trim()
    if (!trimmed) {
      setOnlineSubInputError('Enter an IMDB ID (e.g. tt1160419)')
      return
    }
    setOnlineSubInputError(null)
    const nextKey = `${type}|${trimmed}`
    if (onlineSubKey() === nextKey) {
      if (force) refreshOnlineSubs()
    } else {
      setOnlineSubKey(nextKey)
    }
  }

  async function saveOnlineSubToDisk(sub: OpenSubResult) {
    setSavingSubId(sub.id)
    try {
      await saveRemoteSub({
        videoPath: props.path,
        remoteUrl: sub.url,
        lang: sub.lang,
      })
      setSavedSubIds((prev) => ({ ...prev, [sub.id]: true }))
      showOsd(`Saved subtitle (${sub.lang}) to disk`)
    } catch {
      showOsd('Failed to save subtitle to disk')
    } finally {
      setSavingSubId(null)
    }
  }

  /* ---------- Seek Bar Pointer Handling ---------- */

  function timeFromClientX(clientX: number): { time: number; percent: number } {
    if (!seekBarEl) return { time: 0, percent: 0 }
    const rect = seekBarEl.getBoundingClientRect()
    const pct = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1)
    return { time: pct * duration(), percent: pct * 100 }
  }

  function handleSeekPointerDown(e: PointerEvent) {
    if (!seekBarEl || duration() <= 0) return
    e.preventDefault()
    seekBarEl.setPointerCapture(e.pointerId)
    const { time, percent } = timeFromClientX(e.clientX)
    setIsScrubbing(true)
    setScrubTime(time)
    setHoverTime(time)
    setHoverPercent(percent)
    bumpControlsActivity()
  }

  function handleSeekPointerMove(e: PointerEvent) {
    if (duration() <= 0) return
    const { time, percent } = timeFromClientX(e.clientX)
    setHoverTime(time)
    setHoverPercent(percent)
    if (isScrubbing()) {
      setScrubTime(time)
    }
  }

  function handleSeekPointerUp(e: PointerEvent) {
    if (!isScrubbing()) return
    if (seekBarEl?.hasPointerCapture(e.pointerId)) {
      seekBarEl.releasePointerCapture(e.pointerId)
    }
    const { time } = timeFromClientX(e.clientX)
    setIsScrubbing(false)
    seekTo(time)
  }

  /* ---------- Reactive Effects (Solid 2.0 two-arg form) ---------- */

  // 1. Reset playback state & cleanup whenever `props.path` changes
  createEffect(
    () => props.path,
    (path) => {
      if (isServer || !path) return

      playbackSeq++
      startedProbeKey = ''
      destroyHls()
      activeSessionId = null
      subCueCache.clear()

      setBuffering(true)
      setError(null)
      setCurrentTime(0)
      setDuration(0)
      setBufferedEnd(0)
      setStreamOffset(0)
      setMode('hls')
      setSelectedAudioIndex(0)
      setActiveSubId(null)
      setLastSubId(null)
      setCues([])
      setSubOffset(0)
      setOnlineSubKey('')
      setOnlineSubInputError(null)
      setLocalSubTracks([])
      setSavedSubIds({})

      return () => {
        playbackSeq++
        startedProbeKey = ''
        destroyHls()
        if (videoEl) {
          videoEl.pause()
          videoEl.removeAttribute('src')
          videoEl.load()
        }
      }
    },
  )

  // 2. Start HLS playback once cached/fresh media probe settles
  createEffect(
    () => ({
      key: probeKey(),
      path: props.path,
      info: probeInfo(),
      err: probeError(),
    }),
    ({ key, path, info, err }) => {
      if (isServer || !path || !key) return

      if (info) {
        if (startedProbeKey !== key) {
          startedProbeKey = key
          if (info.duration > 0) setDuration(info.duration)
          const initialAudio = info.audioTracks[0]?.index ?? 0
          setSelectedAudioIndex(initialAudio)
          void startHlsSession(path, 0, initialAudio, true)
        } else if (info.duration > 0 && duration() <= 0) {
          setDuration(info.duration)
        }
      } else if (err) {
        setBuffering(false)
        setError(err)
      }
    },
  )

  // 3. Auto-load OpenSubtitles when Subtitles popover opens with a known props IMDB ID
  createEffect(
    () => ({
      popover: activePopover(),
      imdbId: props.imdbId?.trim() || '',
      type: subSearchType(),
    }),
    ({ popover, imdbId, type }) => {
      if (isServer) return
      if (popover === 'subtitles' && imdbId && !customImdbInput().trim()) {
        triggerOnlineSubtitles(type, imdbId, false)
      }
    },
  )

  // 4. Global keyboard hotkeys + fullscreen change + cleanup (onSettled)
  onSettled(() => {
    if (isServer) return

    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement))
      bumpControlsActivity()
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }

      const key = e.key

      if (key === 'Escape') {
        if (showHotkeys()) {
          e.preventDefault()
          setShowHotkeys(false)
          return
        }
        if (activePopover() !== null) {
          e.preventDefault()
          setActivePopover(null)
          return
        }
        return
      }

      if (key === '?') {
        e.preventDefault()
        setShowHotkeys((v) => !v)
        bumpControlsActivity()
        return
      }

      if (key === ' ' || key === 'k' || key === 'K') {
        e.preventDefault()
        togglePlay()
        showOsd(videoEl?.paused ? 'Paused' : 'Playing')
        return
      }

      if (key === 'ArrowLeft') {
        e.preventDefault()
        seekRelative(-5)
        return
      }

      if (key === 'ArrowRight') {
        e.preventDefault()
        seekRelative(5)
        return
      }

      if (key === 'j' || key === 'J') {
        e.preventDefault()
        seekRelative(-10)
        return
      }

      if (key === 'l' || key === 'L') {
        e.preventDefault()
        seekRelative(10)
        return
      }

      if (key === 'ArrowUp') {
        e.preventDefault()
        setVolumeLevel(volume() + 0.05, true)
        bumpControlsActivity()
        return
      }

      if (key === 'ArrowDown') {
        e.preventDefault()
        setVolumeLevel(volume() - 0.05, true)
        bumpControlsActivity()
        return
      }

      if (key === 'm' || key === 'M') {
        e.preventDefault()
        toggleMute()
        bumpControlsActivity()
        return
      }

      if (key === 'f' || key === 'F') {
        e.preventDefault()
        toggleFullscreen()
        return
      }

      if (key === 'a' || key === 'A') {
        e.preventDefault()
        cycleAudioTrack()
        bumpControlsActivity()
        return
      }

      if (key === 'c' || key === 'C') {
        e.preventDefault()
        cycleSubtitleTrack()
        bumpControlsActivity()
        return
      }

      if (key === 'v' || key === 'V') {
        e.preventDefault()
        toggleSubtitles()
        bumpControlsActivity()
        return
      }

      if (key === 'g' || key === 'G') {
        e.preventDefault()
        adjustSubOffset(-0.1)
        bumpControlsActivity()
        return
      }

      if (key === 'h' || key === 'H') {
        e.preventDefault()
        adjustSubOffset(0.1)
        bumpControlsActivity()
        return
      }

      if (key === '[') {
        e.preventDefault()
        setSpeed(playbackRate() - 0.25)
        bumpControlsActivity()
        return
      }

      if (key === ']') {
        e.preventDefault()
        setSpeed(playbackRate() + 0.25)
        bumpControlsActivity()
        return
      }

      if (key >= '0' && key <= '9') {
        const dur = duration()
        if (dur > 0) {
          e.preventDefault()
          const pct = Number(key) * 10
          const targetTime = (pct / 100) * dur
          seekTo(targetTime, `Jump: ${pct}% (${formatDuration(targetTime)})`)
        }
      }
    }

    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('fullscreenchange', onFullscreenChange)

    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('fullscreenchange', onFullscreenChange)
      if (hideControlsTimer) clearTimeout(hideControlsTimer)
      if (osdTimer) clearTimeout(osdTimer)
      destroyHls()
    }
  })

  /* ---------- Render ---------- */

  return (
    <div
      ref={(el) => {
        containerEl = el
      }}
      tabindex={0}
      class={cn(
        'relative flex h-screen w-screen select-none items-center justify-center overflow-hidden bg-black text-zinc-100 outline-none',
        !uiVisible() && 'cursor-none',
      )}
      onMouseMove={() => bumpControlsActivity()}
      onPointerDown={() => bumpControlsActivity()}
    >
      {/* Video Element */}
      <video
        ref={(el) => {
          videoEl = el
        }}
        playsinline
        class="h-full w-full bg-black object-contain"
        onClick={() => {
          if (showHotkeys()) {
            setShowHotkeys(false)
            return
          }
          if (activePopover() !== null) {
            setActivePopover(null)
            return
          }
          togglePlay()
        }}
        onDblClick={() => toggleFullscreen()}
        onLoadedMetadata={() => {
          const el = videoEl
          if (!el) return
          if (
            mode() === 'direct' &&
            Number.isFinite(el.duration) &&
            el.duration > 0
          ) {
            setDuration(el.duration)
          } else if (
            duration() <= 0 &&
            Number.isFinite(el.duration) &&
            el.duration > 0
          ) {
            setDuration(streamOffset() + el.duration)
          }

          if (mode() === 'direct' && directPendingSeek) {
            const pending = directPendingSeek
            directPendingSeek = null
            if (pending.time > 0) {
              el.currentTime = pending.time
              setCurrentTime(pending.time)
            }
            setBuffering(false)
            if (pending.autoPlay) {
              void el.play().catch(() => setPlaying(false))
            }
          }
        }}
        onTimeUpdate={() => {
          const el = videoEl
          if (!el || isScrubbing()) return
          const offset = mode() === 'hls' ? streamOffset() : 0
          setCurrentTime(offset + el.currentTime)
        }}
        onProgress={() => {
          const el = videoEl
          if (!el || el.buffered.length === 0) return
          const offset = mode() === 'hls' ? streamOffset() : 0
          const end = el.buffered.end(el.buffered.length - 1)
          setBufferedEnd(offset + end)
        }}
        onPlay={() => {
          setPlaying(true)
          bumpControlsActivity()
        }}
        onPause={() => {
          setPlaying(false)
          setControlsVisible(true)
        }}
        onWaiting={() => setBuffering(true)}
        onPlaying={() => {
          setBuffering(false)
          setPlaying(true)
        }}
        onCanPlay={() => setBuffering(false)}
        onVolumeChange={() => {
          const el = videoEl
          if (!el) return
          setVolume(el.volume)
          setMuted(el.muted)
        }}
        onEnded={() => {
          setPlaying(false)
          setControlsVisible(true)
        }}
        onError={() => {
          if (mode() === 'direct') {
            setBuffering(false)
            setError(
              'Direct stream could not be decoded by this browser. Try HLS mode instead.',
            )
          }
        }}
      />

      {/* Hidden local subtitle file picker */}
      <input
        ref={(el) => {
          fileInputEl = el
        }}
        type="file"
        accept=".srt,.vtt,text/vtt,application/x-subrip"
        class="hidden"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0]
          void handleLocalSubFile(file)
          e.currentTarget.value = ''
        }}
      />

      {/* Top Overlay Bar */}
      <div
        class={cn(
          'pointer-events-none absolute inset-x-0 top-0 z-20 bg-gradient-to-b from-black/85 via-black/45 to-transparent px-5 pt-4 pb-12 transition-opacity duration-200',
          uiVisible() ? 'opacity-100' : 'opacity-0',
        )}
        onMouseEnter={() => setControlsHovered(true)}
        onMouseLeave={() => setControlsHovered(false)}
      >
        <div
          class={cn(
            'flex items-center justify-between gap-4',
            uiVisible() ? 'pointer-events-auto' : 'pointer-events-none',
          )}
        >
          {/* Left: Back Link + Title */}
          <div class="flex min-w-0 items-center gap-3">
            <Show when={props.backLink}>{props.backLink}</Show>
            <div class="min-w-0">
              <h1 class="truncate text-sm font-medium tracking-tight text-zinc-100 sm:text-base">
                {displayTitle()}
              </h1>
              <Show when={probeInfo()}>
                {(info) => (
                  <p class="truncate text-xs text-zinc-400">
                    {info().width > 0 && info().height > 0
                      ? `${info().width}×${info().height}`
                      : ''}
                    {info().videoCodec
                      ? `${info().width > 0 ? ' · ' : ''}${info().videoCodec.toUpperCase()}`
                      : ''}
                    {mode() === 'hls' ? ' · HLS' : ' · Direct'}
                  </p>
                )}
              </Show>
            </div>
          </div>

          {/* Right: Live Sequential Download Badge + Direct URL / mpv */}
          <div class="flex shrink-0 items-center gap-2">
            <Show when={isActivelyDownloading()}>
              <div class="flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-950/70 px-3 py-1 text-xs font-medium text-emerald-300 backdrop-blur-sm">
                <span class="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                <span class="tabular-nums">
                  Downloading {((downloadProgress() ?? 0) * 100).toFixed(1)}%
                  <Show when={(downloadInfo()?.dlspeed ?? 0) > 0}>
                    {` · ${formatSpeed(downloadInfo()!.dlspeed)}`}
                  </Show>
                </span>
              </div>
            </Show>

            <a
              href={directStreamUrl()}
              target="_blank"
              rel="noopener noreferrer"
              title="Open direct HTTP range stream (VLC / mpv)"
              class="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950/75 px-2.5 py-1.5 text-xs font-medium text-zinc-300 backdrop-blur-sm transition-colors hover:border-zinc-700 hover:bg-zinc-900 hover:text-white"
            >
              <span>Direct URL / mpv</span>
              <ExternalLinkIcon class="h-3.5 w-3.5 text-zinc-400" />
            </a>
          </div>
        </div>
      </div>

      {/* OSD Toast Indicator */}
      <Show when={osdMessage()}>
        {(msg) => (
          <div class="pointer-events-none absolute top-16 right-5 z-30 rounded-lg border border-white/10 bg-zinc-950/85 px-3.5 py-2 text-xs font-medium tracking-wide text-zinc-100 shadow-2xl backdrop-blur-md">
            {msg()}
          </div>
        )}
      </Show>

      {/* Center Loading / Buffering Spinner */}
      <Show when={(probing() || buffering()) && !error()}>
        <div class="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-3">
          <div class="h-10 w-10 animate-spin rounded-full border-2 border-zinc-700 border-t-white" />
          <Show when={probing()}>
            <span class="rounded-full bg-black/70 px-3 py-1 text-xs text-zinc-300 backdrop-blur-sm">
              Probing media…
            </span>
          </Show>
        </div>
      </Show>

      {/* Error Overlay */}
      <Show when={error()}>
        {(errMsg) => (
          <div class="absolute inset-0 z-30 flex items-center justify-center bg-black/80 p-6 backdrop-blur-sm">
            <div class="w-full max-w-md rounded-xl border border-zinc-800 bg-zinc-950 p-6 shadow-2xl">
              <h2 class="text-sm font-semibold text-red-400">
                Playback Error
              </h2>
              <p class="mt-2 text-sm leading-relaxed text-zinc-300">
                {errMsg()}
              </p>
              <div class="mt-5 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  class="rounded-lg bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition-colors hover:bg-white"
                  onClick={() => {
                    if (!probeInfo() && probeError()) {
                      setError(null)
                      setBuffering(true)
                      refreshProbe()
                    } else if (mode() === 'hls') {
                      void startHlsSession(
                        props.path,
                        currentTime(),
                        selectedAudioIndex(),
                        true,
                      )
                    } else {
                      startDirectPlayback(props.path, currentTime(), true)
                    }
                  }}
                >
                  Retry
                </button>
                <button
                  type="button"
                  class="rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-800"
                  onClick={() =>
                    switchMode(mode() === 'hls' ? 'direct' : 'hls')
                  }
                >
                  {mode() === 'hls'
                    ? 'Try Direct Stream'
                    : 'Try HLS (Codec Safe)'}
                </button>
                <a
                  href={directStreamUrl()}
                  target="_blank"
                  rel="noopener noreferrer"
                  class="rounded-lg border border-zinc-800 px-3.5 py-2 text-xs font-medium text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
                >
                  Open Direct URL
                </a>
              </div>
            </div>
          </div>
        )}
      </Show>

      {/* Custom Subtitle Renderer */}
      <Show when={activeCues().length > 0}>
        <div
          class={cn(
            'pointer-events-none absolute inset-x-0 z-20 flex flex-col items-center gap-1.5 px-6 text-center transition-all duration-200',
            uiVisible() ? 'bottom-24' : 'bottom-8',
          )}
        >
          <For each={activeCues()}>
            {(cue) => (
              <div
                class={cn(
                  'max-w-4xl rounded-md bg-black/75 px-3.5 py-1.5 leading-snug font-medium text-white shadow-lg backdrop-blur-[2px]',
                  subTextSizeClass(),
                )}
                style={{
                  'text-shadow': '0 1px 3px rgba(0, 0, 0, 0.95)',
                }}
              >
                <For each={cue.lines}>
                  {(line) => <div class="whitespace-pre-wrap">{line}</div>}
                </For>
              </div>
            )}
          </For>
        </div>
      </Show>

      {/* Bottom Controls Overlay */}
      <div
        class={cn(
          'pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/90 via-black/55 to-transparent px-5 pt-14 pb-4 transition-opacity duration-200',
          uiVisible() ? 'opacity-100' : 'opacity-0',
        )}
        onMouseEnter={() => setControlsHovered(true)}
        onMouseLeave={() => setControlsHovered(false)}
      >
        <div
          class={cn(
            'mx-auto flex w-full flex-col gap-2',
            uiVisible() ? 'pointer-events-auto' : 'pointer-events-none',
          )}
        >
          {/* Seek Bar */}
          <div
            ref={(el) => {
              seekBarEl = el
            }}
            role="slider"
            aria-label="Seek timeline"
            aria-valuemin={0}
            aria-valuemax={Math.floor(duration())}
            aria-valuenow={Math.floor(displayedTime())}
            class="group relative flex h-6 cursor-pointer items-center"
            onPointerDown={(e) => handleSeekPointerDown(e)}
            onPointerMove={(e) => handleSeekPointerMove(e)}
            onPointerUp={(e) => handleSeekPointerUp(e)}
            onMouseLeave={() => {
              if (!isScrubbing()) setHoverTime(null)
            }}
          >
            {/* Hover Time Tooltip */}
            <Show when={hoverTime() !== null && duration() > 0}>
              <div
                class="pointer-events-none absolute -top-7 -translate-x-1/2 rounded bg-zinc-950/95 px-2 py-0.5 text-[11px] font-medium tabular-nums text-zinc-100 ring-1 ring-white/15"
                style={{ left: `${clamp(hoverPercent(), 3, 97)}%` }}
              >
                {formatDuration(hoverTime() ?? 0)}
              </div>
            </Show>

            {/* Track Rail */}
            <div class="relative h-1 w-full overflow-hidden rounded-full bg-white/15 transition-all duration-150 group-hover:h-1.5">
              {/* Sequential Download Progress Layer */}
              <Show when={downloadProgress() !== null && (downloadProgress() ?? 0) < 1}>
                <div
                  class="absolute inset-y-0 left-0 bg-emerald-500/40 transition-[width] duration-500"
                  style={{ width: `${(downloadProgress() ?? 0) * 100}%` }}
                />
              </Show>

              {/* Buffered Range */}
              <div
                class="absolute inset-y-0 left-0 bg-white/30"
                style={{ width: `${bufferedPercent()}%` }}
              />

              {/* Played Progress */}
              <div
                class="absolute inset-y-0 left-0 bg-white"
                style={{ width: `${playedPercent()}%` }}
              />
            </div>

            {/* Scrubber Thumb */}
            <div
              class={cn(
                'pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-md transition-transform duration-150',
                isScrubbing()
                  ? 'scale-110'
                  : 'scale-0 group-hover:scale-100',
              )}
              style={{ left: `${playedPercent()}%` }}
            />
          </div>

          {/* Bottom Control Buttons Row */}
          <div class="relative flex items-center justify-between gap-3">
            {/* Left Controls */}
            <div class="flex items-center gap-1.5 sm:gap-2">
              {/* Play / Pause */}
              <button
                type="button"
                aria-label={playing() ? 'Pause' : 'Play'}
                title="Play / Pause (Space)"
                class="flex h-9 w-9 items-center justify-center rounded-lg text-zinc-100 transition-colors hover:bg-white/10"
                onClick={() => togglePlay()}
              >
                <Show when={playing()} fallback={<PlayIcon class="h-5 w-5" />}>
                  <PauseIcon class="h-5 w-5" />
                </Show>
              </button>

              {/* Skip -10s / +10s */}
              <button
                type="button"
                aria-label="Seek back 10 seconds"
                title="Back 10s (J)"
                class="hidden h-8 w-8 items-center justify-center rounded-lg text-zinc-300 transition-colors hover:bg-white/10 hover:text-white sm:flex"
                onClick={() => seekRelative(-10)}
              >
                <SkipBackIcon class="h-4 w-4" />
              </button>
              <button
                type="button"
                aria-label="Seek forward 10 seconds"
                title="Forward 10s (L)"
                class="hidden h-8 w-8 items-center justify-center rounded-lg text-zinc-300 transition-colors hover:bg-white/10 hover:text-white sm:flex"
                onClick={() => seekRelative(10)}
              >
                <SkipForwardIcon class="h-4 w-4" />
              </button>

              {/* Mute + Volume Slider */}
              <div class="group/vol flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label={muted() ? 'Unmute' : 'Mute'}
                  title="Mute (M)"
                  class="flex h-9 w-9 items-center justify-center rounded-lg text-zinc-200 transition-colors hover:bg-white/10 hover:text-white"
                  onClick={() => toggleMute()}
                >
                  <Show
                    when={!muted() && volume() > 0}
                    fallback={<VolumeMuteIcon class="h-5 w-5" />}
                  >
                    <Show
                      when={volume() >= 0.5}
                      fallback={<VolumeLowIcon class="h-5 w-5" />}
                    >
                      <VolumeHighIcon class="h-5 w-5" />
                    </Show>
                  </Show>
                </button>
                <input
                  type="range"
                  aria-label="Volume"
                  min="0"
                  max="1"
                  step="0.02"
                  value={muted() ? 0 : volume()}
                  class="h-1 w-16 cursor-pointer accent-white sm:w-20"
                  onInput={(e) => {
                    const next = Number.parseFloat(e.currentTarget.value)
                    if (Number.isFinite(next)) setVolumeLevel(next, false)
                  }}
                />
              </div>

              {/* Time Display */}
              <div class="ml-1 text-xs font-medium tabular-nums text-zinc-300 sm:text-sm">
                <span class="text-zinc-100">
                  {formatDuration(displayedTime())}
                </span>
                <span class="mx-1 text-zinc-500">/</span>
                <span class="text-zinc-400">{formatDuration(duration())}</span>
              </div>
            </div>

            {/* Right Controls */}
            <div class="flex items-center gap-1 sm:gap-1.5">
              {/* Speed indicator pill if != 1x */}
              <Show when={playbackRate() !== 1}>
                <button
                  type="button"
                  title="Reset speed to 1x"
                  class="rounded-md bg-white/10 px-2 py-1 text-xs font-semibold tabular-nums text-zinc-100 transition-colors hover:bg-white/20"
                  onClick={() => setSpeed(1)}
                >
                  {playbackRate()}x
                </button>
              </Show>

              {/* Audio Track Popover Trigger */}
              <div class="relative">
                <button
                  type="button"
                  aria-label="Audio tracks"
                  title="Audio tracks (A)"
                  class={cn(
                    'flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors',
                    activePopover() === 'audio'
                      ? 'bg-white/15 text-white'
                      : 'text-zinc-300 hover:bg-white/10 hover:text-white',
                  )}
                  onClick={() =>
                    setActivePopover((p) => (p === 'audio' ? null : 'audio'))
                  }
                >
                  <AudioTracksIcon class="h-4 w-4" />
                  <span class="hidden md:inline">Audio</span>
                </button>

                <Show when={activePopover() === 'audio'}>
                  <div class="absolute right-0 bottom-full mb-3 w-72 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950/95 p-2 shadow-2xl backdrop-blur-md">
                    <div class="flex items-center justify-between px-2.5 py-1.5">
                      <span class="text-xs font-semibold tracking-wide text-zinc-400 uppercase">
                        Audio Tracks
                      </span>
                      <span class="text-[11px] text-zinc-500">Key: A</span>
                    </div>
                    <Show
                      when={audioTracks().length > 0}
                      fallback={
                        <div class="px-2.5 py-3 text-xs text-zinc-500">
                          No audio tracks detected.
                        </div>
                      }
                    >
                      <div class="mt-1 max-h-60 space-y-0.5 overflow-y-auto">
                        <For each={audioTracks()}>
                          {(track) => (
                            <button
                              type="button"
                              class={cn(
                                'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors',
                                selectedAudioIndex() === track.index
                                  ? 'bg-white/12 text-white'
                                  : 'text-zinc-300 hover:bg-white/8 hover:text-white',
                              )}
                              onClick={() => {
                                selectAudioTrack(track)
                                setActivePopover(null)
                              }}
                            >
                              <div class="min-w-0">
                                <div class="truncate font-medium">
                                  {track.label}
                                </div>
                                <div class="mt-0.5 text-[11px] text-zinc-400">
                                  {track.codec.toUpperCase()} · {track.channels}
                                  ch
                                  {track.language
                                    ? ` · ${track.language.toUpperCase()}`
                                    : ''}
                                </div>
                              </div>
                              <Show when={selectedAudioIndex() === track.index}>
                                <CheckIcon class="h-4 w-4 shrink-0 text-white" />
                              </Show>
                            </button>
                          )}
                        </For>
                      </div>
                    </Show>
                  </div>
                </Show>
              </div>

              {/* Subtitles Popover Trigger */}
              <div class="relative">
                <button
                  type="button"
                  aria-label="Subtitles"
                  title="Subtitles (C / V)"
                  class={cn(
                    'flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors',
                    activePopover() === 'subtitles'
                      ? 'bg-white/15 text-white'
                      : activeSubId()
                        ? 'text-white hover:bg-white/10'
                        : 'text-zinc-300 hover:bg-white/10 hover:text-white',
                  )}
                  onClick={() =>
                    setActivePopover((p) =>
                      p === 'subtitles' ? null : 'subtitles',
                    )
                  }
                >
                  <SubtitlesIcon class="h-4 w-4" />
                  <span class="hidden md:inline">CC</span>
                  <Show when={activeSubId()}>
                    <span class="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  </Show>
                </button>

                <Show when={activePopover() === 'subtitles'}>
                  <div class="absolute right-0 bottom-full mb-3 flex max-h-[75vh] w-80 flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950/95 shadow-2xl backdrop-blur-md sm:w-96">
                    {/* Popover Header */}
                    <div class="flex items-center justify-between border-b border-zinc-800/80 px-3.5 py-2.5">
                      <span class="text-xs font-semibold tracking-wide text-zinc-300 uppercase">
                        Subtitles
                      </span>
                      <button
                        type="button"
                        class="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] font-medium text-zinc-200 transition-colors hover:border-zinc-700 hover:bg-zinc-800"
                        onClick={() => fileInputEl?.click()}
                      >
                        <UploadIcon class="h-3 w-3" />
                        <span>Load .srt / .vtt</span>
                      </button>
                    </div>

                    <div class="flex-1 space-y-3 overflow-y-auto p-3">
                      {/* Timing Offset & Font Size */}
                      <div class="grid grid-cols-2 gap-2 rounded-lg border border-zinc-800/80 bg-zinc-900/60 p-2">
                        <div>
                          <div class="text-[10px] font-medium tracking-wide text-zinc-400 uppercase">
                            Delay (G / H)
                          </div>
                          <div class="mt-1 flex items-center gap-1">
                            <button
                              type="button"
                              class="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] font-medium text-zinc-200 hover:bg-zinc-700"
                              onClick={() => adjustSubOffset(-0.1)}
                            >
                              −0.1s
                            </button>
                            <button
                              type="button"
                              title="Reset delay to 0ms"
                              class="flex-1 text-center text-[11px] font-semibold tabular-nums text-zinc-100 hover:underline"
                              onClick={() => {
                                setSubOffset(0)
                                showOsd('Sub delay: 0ms')
                              }}
                            >
                              {formatDelayMs(subOffset())}
                            </button>
                            <button
                              type="button"
                              class="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] font-medium text-zinc-200 hover:bg-zinc-700"
                              onClick={() => adjustSubOffset(0.1)}
                            >
                              +0.1s
                            </button>
                          </div>
                        </div>

                        <div>
                          <div class="text-[10px] font-medium tracking-wide text-zinc-400 uppercase">
                            Size
                          </div>
                          <div class="mt-1 grid grid-cols-3 gap-1">
                            <For each={['sm', 'md', 'lg'] as const}>
                              {(sz) => (
                                <button
                                  type="button"
                                  class={cn(
                                    'rounded py-0.5 text-[11px] font-medium uppercase transition-colors',
                                    subSize() === sz
                                      ? 'bg-zinc-100 text-zinc-950'
                                      : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700',
                                  )}
                                  onClick={() => setSubSize(sz)}
                                >
                                  {sz === 'sm' ? 'S' : sz === 'md' ? 'M' : 'L'}
                                </button>
                              )}
                            </For>
                          </div>
                        </div>
                      </div>

                      <Show when={subLoading()}>
                        <div class="text-xs text-zinc-400">
                          Loading subtitle track…
                        </div>
                      </Show>
                      <Show when={subError()}>
                        {(msg) => (
                          <div class="rounded-md border border-red-500/30 bg-red-950/40 px-2.5 py-1.5 text-xs text-red-300">
                            {msg()}
                          </div>
                        )}
                      </Show>

                      {/* Embedded, Sidecar & Local Tracks */}
                      <div class="space-y-0.5">
                        <button
                          type="button"
                          class={cn(
                            'flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition-colors',
                            activeSubId() === null
                              ? 'bg-white/12 font-medium text-white'
                              : 'text-zinc-300 hover:bg-white/8 hover:text-white',
                          )}
                          onClick={() => void selectSubtitleTrack(null)}
                        >
                          <span>Off</span>
                          <Show when={activeSubId() === null}>
                            <CheckIcon class="h-4 w-4 text-white" />
                          </Show>
                        </button>

                        <For each={embeddedAndSidecarSubs()}>
                          {(track) => (
                            <button
                              type="button"
                              disabled={Boolean(track.isImageBased)}
                              class={cn(
                                'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors',
                                track.isImageBased
                                  ? 'cursor-not-allowed text-zinc-500'
                                  : activeSubId() === track.id
                                    ? 'bg-white/12 text-white'
                                    : 'text-zinc-300 hover:bg-white/8 hover:text-white',
                              )}
                              onClick={() => void selectSubtitleTrack(track)}
                            >
                              <div class="min-w-0">
                                <div class="truncate font-medium">
                                  {track.label}
                                  <Show when={track.isImageBased}>
                                    <span class="ml-1.5 text-[11px] font-normal text-amber-400/80">
                                      (Image sub — use .srt)
                                    </span>
                                  </Show>
                                </div>
                                <div class="text-[11px] text-zinc-500">
                                  {track.source === 'embedded'
                                    ? 'Embedded'
                                    : 'Sidecar'}
                                  {track.language
                                    ? ` · ${track.language.toUpperCase()}`
                                    : ''}
                                </div>
                              </div>
                              <Show when={activeSubId() === track.id}>
                                <CheckIcon class="h-4 w-4 shrink-0 text-white" />
                              </Show>
                            </button>
                          )}
                        </For>

                        <For each={localSubTracks()}>
                          {(track) => (
                            <button
                              type="button"
                              class={cn(
                                'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors',
                                activeSubId() === track.id
                                  ? 'bg-white/12 text-white'
                                  : 'text-zinc-300 hover:bg-white/8 hover:text-white',
                              )}
                              onClick={() => void selectSubtitleTrack(track)}
                            >
                              <div class="min-w-0">
                                <div class="truncate font-medium">
                                  {track.label}
                                </div>
                                <div class="text-[11px] text-zinc-500">
                                  Browser file · {track.cues.length} cues
                                </div>
                              </div>
                              <Show when={activeSubId() === track.id}>
                                <CheckIcon class="h-4 w-4 shrink-0 text-white" />
                              </Show>
                            </button>
                          )}
                        </For>
                      </div>

                      {/* Online Subtitles (OpenSubtitles) */}
                      <div class="border-t border-zinc-800/80 pt-3">
                        <div class="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
                          Online Subtitles
                        </div>

                        <form
                          class="mt-2 flex items-center gap-1.5"
                          onSubmit={(e) => {
                            e.preventDefault()
                            triggerOnlineSubtitles(
                              subSearchType(),
                              effectiveImdbId(),
                              true,
                            )
                          }}
                        >
                          <select
                            aria-label="Media type"
                            value={subSearchType()}
                            class="rounded-md border border-zinc-800 bg-zinc-900 px-1.5 py-1 text-[11px] text-zinc-200 outline-none focus:border-zinc-600"
                            onChange={(e) =>
                              setSubSearchTypeOverride(
                                e.currentTarget.value === 'series'
                                  ? 'series'
                                  : 'movie',
                              )
                            }
                          >
                            <option value="movie">Movie</option>
                            <option value="series">Series</option>
                          </select>
                          <input
                            type="text"
                            spellcheck="false"
                            autocomplete="off"
                            value={customImdbInput()}
                            placeholder={props.imdbId || 'IMDB ID (tt1160419)'}
                            class="min-w-0 flex-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-zinc-600"
                            onInput={(e) =>
                              setCustomImdbInput(e.currentTarget.value)
                            }
                          />
                          <button
                            type="submit"
                            disabled={onlineSubLoading()}
                            class="rounded-md bg-zinc-100 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 transition-colors hover:bg-white disabled:opacity-50"
                          >
                            {onlineSubLoading() ? '…' : 'Fetch'}
                          </button>
                        </form>

                        <Show when={onlineSubError()}>
                          {(msg) => (
                            <p class="mt-2 text-[11px] text-zinc-400">
                              {msg()}
                            </p>
                          )}
                        </Show>

                        <Show when={onlineSubs().length > 0}>
                          <div class="mt-2 max-h-44 space-y-1 overflow-y-auto">
                            <For each={onlineSubs()}>
                              {(sub) => (
                                <div
                                  class={cn(
                                    'flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs transition-colors',
                                    activeSubId() === `online:${sub.id}`
                                      ? 'bg-white/12 text-white'
                                      : 'text-zinc-300 hover:bg-white/8',
                                  )}
                                >
                                  <button
                                    type="button"
                                    class="min-w-0 flex-1 text-left"
                                    onClick={() =>
                                      void selectSubtitleTrack({
                                        id: `online:${sub.id}`,
                                        source: 'opensubtitles',
                                        language: sub.lang,
                                        label: sub.label,
                                        url: sub.url,
                                      })
                                    }
                                  >
                                    <div class="truncate font-medium">
                                      {sub.label}
                                    </div>
                                    <div class="text-[10px] text-zinc-500 uppercase">
                                      {sub.lang}
                                    </div>
                                  </button>

                                  <button
                                    type="button"
                                    disabled={
                                      savingSubId() === sub.id ||
                                      Boolean(savedSubIds()[sub.id])
                                    }
                                    class={cn(
                                      'shrink-0 rounded-md border px-2 py-1 text-[10px] font-medium transition-colors',
                                      savedSubIds()[sub.id]
                                        ? 'border-emerald-500/40 bg-emerald-950/50 text-emerald-300'
                                        : 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:border-zinc-600 hover:bg-zinc-800',
                                    )}
                                    onClick={() =>
                                      void saveOnlineSubToDisk(sub)
                                    }
                                  >
                                    {savedSubIds()[sub.id]
                                      ? 'Saved'
                                      : savingSubId() === sub.id
                                        ? 'Saving…'
                                        : 'Save'}
                                  </button>
                                </div>
                              )}
                            </For>
                          </div>
                        </Show>
                      </div>
                    </div>
                  </div>
                </Show>
              </div>

              {/* Settings Popover Trigger (Playback Engine + Speed) */}
              <div class="relative">
                <button
                  type="button"
                  aria-label="Player settings"
                  title="Settings (Engine & Speed)"
                  class={cn(
                    'flex h-9 w-9 items-center justify-center rounded-lg transition-colors',
                    activePopover() === 'settings'
                      ? 'bg-white/15 text-white'
                      : 'text-zinc-300 hover:bg-white/10 hover:text-white',
                  )}
                  onClick={() =>
                    setActivePopover((p) =>
                      p === 'settings' ? null : 'settings',
                    )
                  }
                >
                  <SettingsIcon class="h-4 w-4" />
                </button>

                <Show when={activePopover() === 'settings'}>
                  <div class="absolute right-0 bottom-full mb-3 w-72 rounded-xl border border-zinc-800 bg-zinc-950/95 p-3 shadow-2xl backdrop-blur-md">
                    {/* Playback Engine Toggle */}
                    <div>
                      <div class="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
                        Playback Engine
                      </div>
                      <div class="mt-2 grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          class={cn(
                            'rounded-lg border px-2.5 py-2 text-left text-xs transition-colors',
                            mode() === 'hls'
                              ? 'border-white/30 bg-white/12 text-white'
                              : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200',
                          )}
                          onClick={() => switchMode('hls')}
                        >
                          <div class="font-semibold">HLS</div>
                          <div class="mt-0.5 text-[10px] text-zinc-400">
                            Audio / Codec safe
                          </div>
                        </button>
                        <button
                          type="button"
                          class={cn(
                            'rounded-lg border px-2.5 py-2 text-left text-xs transition-colors',
                            mode() === 'direct'
                              ? 'border-white/30 bg-white/12 text-white'
                              : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200',
                          )}
                          onClick={() => switchMode('direct')}
                        >
                          <div class="font-semibold">Direct</div>
                          <div class="mt-0.5 text-[10px] text-zinc-400">
                            Zero-remux MP4
                          </div>
                        </button>
                      </div>
                    </div>

                    {/* Playback Speed */}
                    <div class="mt-3.5 border-t border-zinc-800/80 pt-3">
                      <div class="flex items-center justify-between">
                        <span class="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
                          Playback Speed
                        </span>
                        <span class="text-[11px] text-zinc-500">
                          Keys: [ / ]
                        </span>
                      </div>
                      <div class="mt-2 grid grid-cols-4 gap-1">
                        <For each={SPEED_OPTIONS}>
                          {(rate) => (
                            <button
                              type="button"
                              class={cn(
                                'rounded-md py-1.5 text-xs font-medium tabular-nums transition-colors',
                                playbackRate() === rate
                                  ? 'bg-zinc-100 text-zinc-950'
                                  : 'bg-zinc-900 text-zinc-300 hover:bg-zinc-800 hover:text-white',
                              )}
                              onClick={() => setSpeed(rate)}
                            >
                              {rate}x
                            </button>
                          )}
                        </For>
                      </div>
                    </div>
                  </div>
                </Show>
              </div>

              {/* Hotkeys Cheatsheet Trigger */}
              <button
                type="button"
                aria-label="Keyboard shortcuts"
                title="Keyboard shortcuts (?)"
                class={cn(
                  'hidden h-9 w-9 items-center justify-center rounded-lg transition-colors sm:flex',
                  showHotkeys()
                    ? 'bg-white/15 text-white'
                    : 'text-zinc-300 hover:bg-white/10 hover:text-white',
                )}
                onClick={() => setShowHotkeys((v) => !v)}
              >
                <KeyboardIcon class="h-4 w-4" />
              </button>

              {/* Fullscreen Toggle */}
              <button
                type="button"
                aria-label={
                  isFullscreen() ? 'Exit fullscreen' : 'Enter fullscreen'
                }
                title="Fullscreen (F)"
                class="flex h-9 w-9 items-center justify-center rounded-lg text-zinc-200 transition-colors hover:bg-white/10 hover:text-white"
                onClick={() => toggleFullscreen()}
              >
                <Show
                  when={isFullscreen()}
                  fallback={<FullscreenEnterIcon class="h-5 w-5" />}
                >
                  <FullscreenExitIcon class="h-5 w-5" />
                </Show>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Hotkeys Cheatsheet Overlay */}
      <Show when={showHotkeys()}>
        <div
          class="absolute inset-0 z-40 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => setShowHotkeys(false)}
        >
          <div
            class="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-950/95 p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div class="flex items-center justify-between border-b border-zinc-800/80 pb-3">
              <div>
                <h2 class="text-sm font-semibold text-zinc-100">
                  Keyboard Shortcuts
                </h2>
                <p class="text-xs text-zinc-400">mpv-style player controls</p>
              </div>
              <button
                type="button"
                aria-label="Close shortcuts"
                class="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
                onClick={() => setShowHotkeys(false)}
              >
                <CloseIcon class="h-4 w-4" />
              </button>
            </div>

            <div class="mt-3 divide-y divide-zinc-900">
              <For each={HOTKEY_LIST}>
                {(item) => (
                  <div class="flex items-center justify-between py-2 text-xs">
                    <span class="text-zinc-300">{item.desc}</span>
                    <kbd class="rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 font-mono text-[11px] font-medium text-zinc-100">
                      {item.keys}
                    </kbd>
                  </div>
                )}
              </For>
            </div>
          </div>
        </div>
      </Show>
    </div>
  )
}
