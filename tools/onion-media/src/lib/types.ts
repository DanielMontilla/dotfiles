export type MediaType = 'movie' | 'series'

export interface CatalogItem {
  id: string // IMDB id, e.g. tt1160419
  type: MediaType
  title: string
  year?: string
  poster?: string
  background?: string
  description?: string
  imdbRating?: string
  genres?: string[]
}

export interface SeriesEpisode {
  id: string // e.g. tt0903747:1:1
  season: number
  episode: number
  title: string
  released?: string
  overview?: string
  thumbnail?: string
}

export interface CatalogDetail extends CatalogItem {
  runtime?: string
  cast?: string[]
  director?: string[]
  seasons?: number[]
  episodes?: SeriesEpisode[]
}

export type AudioBucket = 'dual' | 'lat' | 'esp' | 'en'

export interface SubtitleCounts {
  esLat: number
  es: number
  en: number
}

export interface ReleaseItem {
  id: string
  infoHash: string
  magnet: string
  title: string
  provider: string
  resolution: string
  codec: 'h264' | 'hevc' | 'av1' | 'other'
  source: string
  audioBucket: AudioBucket
  audioBadge: string
  seeders: number
  sizeBytes: number
  sizeLabel: string
  hasEmbeddedSubs: boolean
  subSummary: SubtitleCounts
  isCam: boolean
  isUhd: boolean
  fileIdx?: number
}

export type DownloadStatus =
  | 'downloading'
  | 'paused'
  | 'seeding'
  | 'completed'
  | 'checking'
  | 'stalled'
  | 'metadata'
  | 'error'

export interface DownloadItem {
  hash: string
  name: string
  state: string
  status: DownloadStatus
  progress: number // 0..1
  size: number
  downloaded: number
  dlspeed: number
  upspeed: number
  eta: number
  numSeeds: number
  numLeechs: number
  seqDl: boolean
  fLPiecePrio: boolean
  savePath: string
  contentPath: string
  category: string
  tags: string[]
  addedOn: number
  playablePath: string | null
  playableReady: boolean
  estimatedBitrateBps: number
  speedRatio: number
  watchable: boolean
  watchableReason: string
}

export interface TorrentFileItem {
  index: number
  name: string
  size: number
  progress: number
  priority: number // 0 = skip, 1 = normal, 6 = high, 7 = max
  isVideo: boolean
  isSubtitle: boolean
}

export interface DiskStats {
  totalBytes: number
  freeBytes: number
  usedBytes: number
}

export interface SidecarSubtitle {
  path: string
  fileName: string
  label: string
  lang: string
}

export interface LibraryFile {
  id: string
  path: string
  fileName: string
  versionLabel: string
  sizeBytes: number
  mtimeMs: number
  subtitles: SidecarSubtitle[]
}

export interface LibraryEntry {
  id: string
  title: string
  year?: string
  type: MediaType
  folderPath: string
  totalSizeBytes: number
  latestMtimeMs: number
  files: LibraryFile[]
}

export interface AudioTrackInfo {
  index: number // 0-based audio stream index (-map 0:a:<index>)
  streamIndex: number // global ffprobe stream index
  codec: string
  language: string
  title: string
  channels: number
  label: string
}

export interface SubtitleTrackInfo {
  id: string
  source: 'embedded' | 'sidecar' | 'opensubtitles'
  language: string
  label: string
  streamIndex?: number
  subIndex?: number
  path?: string
  url?: string
  isImageBased?: boolean
}

export interface MediaProbeInfo {
  path: string
  fileName: string
  duration: number
  videoCodec: string
  width: number
  height: number
  canDirectCopyVideo: boolean
  audioTracks: AudioTrackInfo[]
  subtitleTracks: SubtitleTrackInfo[]
  isDownloading: boolean
  downloadHash?: string
  downloadProgress?: number
}

export interface AddDownloadInput {
  magnet: string
  title: string
  year?: string
  type: MediaType
  season?: number
  versionLabel?: string
  paused?: boolean
}

export interface AddDownloadResult {
  ok: boolean
  hash: string
  savePath: string
  message?: string
}

export interface OpenSubResult {
  id: string
  lang: string
  label: string
  url: string
}
