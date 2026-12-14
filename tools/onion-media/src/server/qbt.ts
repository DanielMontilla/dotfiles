import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type {
  AddDownloadInput,
  AddDownloadResult,
  DownloadItem,
  DownloadStatus,
  TorrentFileItem,
} from '~/lib/types'
import { formatSpeed } from '~/lib/utils'

export const QBT_URL = (process.env.QBT_URL || 'http://10.200.10.2:8080').replace(/\/+$/, '')
export const MEDIA_ROOT = path.resolve(process.env.MEDIA_ROOT || '/mnt/media')
export const INCOMPLETE_DIR = path.join(MEDIA_ROOT, 'downloads/incomplete')
export const COMPLETE_DIR = path.join(MEDIA_ROOT, 'downloads/complete')
export const LIBRARY_MOVIES = path.join(MEDIA_ROOT, 'library/movies')
export const LIBRARY_TV = path.join(MEDIA_ROOT, 'library/tv')

export const VIDEO_EXTS = new Set(['.mkv', '.mp4', '.m4v', '.webm', '.avi', '.mov', '.ts', '.m2ts'])
export const SUBTITLE_EXTS = new Set(['.srt', '.vtt', '.ass', '.ssa', '.sub'])

const SAMPLE_RE = /(?:^|[\s._/-])sample(?:[\s._/-]|$)/i

// Lightweight non-blocking ffprobe duration cache so 2s download polling stays instant
// while still using real video duration/bitrate whenever headers are available on disk.
const durationCache = new Map<string, { duration: number | null; probedAt: number; pending: boolean }>()
let cachedFfprobeBin: string | null | undefined

function findFfprobeBin(): string | null {
  if (cachedFfprobeBin !== undefined) return cachedFfprobeBin
  const envBin = process.env.FFPROBE_BIN
  if (envBin && fs.existsSync(envBin)) {
    cachedFfprobeBin = envBin
    return envBin
  }
  const pathDirs = (process.env.PATH || '').split(':')
  for (const dir of pathDirs) {
    if (!dir) continue
    const cand = path.join(dir, 'ffprobe')
    if (fs.existsSync(cand)) {
      cachedFfprobeBin = cand
      return cand
    }
  }
  try {
    const entries = fs.readdirSync('/nix/store')
    const preferred = entries.filter((e) => e.includes('jellyfin-ffmpeg') && e.endsWith('-bin'))
    const fallback = entries.filter((e) => e.includes('ffmpeg') && e.endsWith('-bin'))
    for (const dir of [...preferred, ...fallback]) {
      const cand = path.join('/nix/store', dir, 'bin', 'ffprobe')
      if (fs.existsSync(cand)) {
        cachedFfprobeBin = cand
        return cand
      }
    }
  } catch {
    // ignore
  }
  cachedFfprobeBin = null
  return null
}

function getCachedVideoDuration(playablePath: string | null): number | null {
  if (!playablePath) return null
  const now = Date.now()
  const existing = durationCache.get(playablePath)
  if (existing) {
    if (existing.duration && existing.duration > 60) return existing.duration
    // Retry failed probes at most once every 20s (file may still be downloading headers)
    if (existing.pending || now - existing.probedAt < 20_000) return existing.duration
  }

  const bin = findFfprobeBin()
  if (!bin) return null

  durationCache.set(playablePath, {
    duration: existing?.duration ?? null,
    probedAt: now,
    pending: true,
  })

  execFile(
    bin,
    [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      playablePath,
    ],
    { timeout: 4_000 },
    (err, stdout) => {
      const parsed = !err ? Number.parseFloat(String(stdout || '').trim()) : NaN
      const valid = Number.isFinite(parsed) && parsed > 60 ? parsed : null
      durationCache.set(playablePath, {
        duration: valid,
        probedAt: Date.now(),
        pending: false,
      })
      if (durationCache.size > 200) {
        const oldestKey = durationCache.keys().next().value
        if (oldestKey) durationCache.delete(oldestKey)
      }
    },
  )

  return existing?.duration ?? null
}

function computeWatchability(
  raw: RawQbtTorrent,
  status: DownloadStatus,
  playablePath: string | null,
): {
  estimatedBitrateBps: number
  speedRatio: number
  watchable: boolean
  watchableReason: string
} {
  const size = Number(raw.size || raw.total_size || 0)
  const progress = Number.isFinite(raw.progress) ? raw.progress : 0
  const dlspeed = Number(raw.dlspeed || 0)
  const eta = Number.isFinite(raw.eta) ? raw.eta : 8640000
  const seqDl = Boolean(raw.seq_dl)
  const playableReady = playablePath !== null

  const probedDuration = getCachedVideoDuration(playablePath)
  const isTv =
    (raw.category || '').toLowerCase() === 'tv' ||
    /\bS\d{1,2}E\d{1,2}\b/i.test(raw.name || '')
  const assumedDuration = probedDuration ?? (isTv ? 2_700 : 6_600) // 45m TV / 110m movie fallback

  let estimatedBitrateBps = size > 0 ? size / assumedDuration : 750 * 1024
  // Clamp heuristic bitrates to realistic video bounds when duration isn't probed yet
  if (!probedDuration) {
    estimatedBitrateBps = Math.max(180 * 1024, Math.min(12 * 1024 * 1024, estimatedBitrateBps))
  }
  estimatedBitrateBps = Math.round(estimatedBitrateBps)

  const speedRatio =
    estimatedBitrateBps > 0 && dlspeed > 0
      ? Number((dlspeed / estimatedBitrateBps).toFixed(2))
      : 0

  if ((progress >= 0.999 || status === 'completed' || status === 'seeding') && playableReady) {
    return {
      estimatedBitrateBps,
      speedRatio,
      watchable: true,
      watchableReason: 'Download complete — ready to watch without buffering',
    }
  }

  if (!playableReady) {
    return {
      estimatedBitrateBps,
      speedRatio,
      watchable: false,
      watchableReason: 'Waiting for initial video pieces to arrive on disk',
    }
  }

  if (!seqDl) {
    return {
      estimatedBitrateBps,
      speedRatio,
      watchable: false,
      watchableReason: 'Enable SEQ mode to stream smoothly while downloading',
    }
  }

  const remainingPlaybackSec = assumedDuration * Math.max(0.05, 1 - progress)
  const beatsBitrate = speedRatio >= 1.15
  const finishesAhead = progress >= 0.05 && eta > 0 && eta < remainingPlaybackSec * 0.85

  if (dlspeed > 0 && (beatsBitrate || finishesAhead)) {
    const ratioStr = `${speedRatio.toFixed(1)}×`
    const basis = probedDuration ? 'video bitrate' : 'est. bitrate'
    return {
      estimatedBitrateBps,
      speedRatio,
      watchable: true,
      watchableReason: `Downloading at ${ratioStr} playback speed (${formatSpeed(dlspeed)} vs ~${formatSpeed(estimatedBitrateBps)} ${basis})`,
    }
  }

  if (dlspeed <= 0) {
    return {
      estimatedBitrateBps,
      speedRatio: 0,
      watchable: false,
      watchableReason: `Download paused or stalled (needs ~${formatSpeed(estimatedBitrateBps)} for smooth playback)`,
    }
  }

  return {
    estimatedBitrateBps,
    speedRatio,
    watchable: false,
    watchableReason: `Downloading slower than playback (${speedRatio.toFixed(1)}× · ${formatSpeed(dlspeed)} vs ~${formatSpeed(estimatedBitrateBps)}) — may buffer`,
  }
}

interface RawQbtTorrent {
  hash: string
  name: string
  state: string
  progress: number
  size: number
  total_size?: number
  downloaded: number
  completed?: number
  dlspeed: number
  upspeed: number
  eta: number
  num_seeds: number
  num_leechs: number
  seq_dl: boolean
  f_l_piece_prio: boolean
  save_path: string
  content_path: string
  category: string
  tags: string
  added_on: number
}

interface RawQbtFile {
  index?: number
  name: string
  size: number
  progress: number
  priority: number
}

let qbtSessionCookie: string | null = null

async function ensureQbtAuth(): Promise<void> {
  const user = process.env.QBT_USER
  const pass = process.env.QBT_PASS
  if (!user || !pass || qbtSessionCookie) return

  const body = new URLSearchParams({ username: user, password: pass })
  const res = await fetch(`${QBT_URL}/api/v2/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(8_000),
  })
  const setCookie = res.headers.get('set-cookie')
  if (setCookie) {
    qbtSessionCookie = setCookie.split(';')[0]
  }
}

async function qbtFetch(
  endpoint: string,
  init: RequestInit = {},
  timeoutMs = 10_000,
): Promise<Response> {
  await ensureQbtAuth()

  const headers = new Headers(init.headers)
  if (qbtSessionCookie) {
    headers.set('Cookie', qbtSessionCookie)
  }

  let res = await fetch(`${QBT_URL}${endpoint}`, {
    ...init,
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  })

  if (res.status === 403 && process.env.QBT_USER && process.env.QBT_PASS) {
    qbtSessionCookie = null
    await ensureQbtAuth()
    if (qbtSessionCookie) {
      headers.set('Cookie', qbtSessionCookie)
      res = await fetch(`${QBT_URL}${endpoint}`, {
        ...init,
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      })
    }
  }

  return res
}

function sanitizeSegment(input: string): string {
  const cleaned = input
    .replace(/[/\\:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 120)
  return cleaned || 'Unknown'
}

function sanitizeTag(input: string): string {
  return input.replace(/[,;\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 64)
}

function base32ToHex(b32: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const ch of b32.toUpperCase()) {
    const val = alphabet.indexOf(ch)
    if (val === -1) return ''
    bits += val.toString(2).padStart(5, '0')
  }
  let hex = ''
  for (let i = 0; i + 4 <= bits.length; i += 4) {
    hex += Number.parseInt(bits.slice(i, i + 4), 2).toString(16)
  }
  return hex.slice(0, 40)
}

export function extractInfoHash(magnet: string): string {
  const hexMatch = magnet.match(/btih:([0-9a-fA-F]{40})/i)
  if (hexMatch) return hexMatch[1].toLowerCase()

  const b32Match = magnet.match(/btih:([A-Z2-7]{32})/i)
  if (b32Match) return base32ToHex(b32Match[1])

  return ''
}

function isInsideMediaRoot(p: string): boolean {
  if (!p || p.includes('\0')) return false
  const resolved = path.resolve(p)
  return resolved === MEDIA_ROOT || resolved.startsWith(MEDIA_ROOT + path.sep)
}

function stripIncompleteExt(filePath: string): string {
  return filePath.endsWith('.!qB') ? filePath.slice(0, -4) : filePath
}

export function isVideoFilename(filePath: string): boolean {
  const ext = path.extname(stripIncompleteExt(filePath)).toLowerCase()
  return VIDEO_EXTS.has(ext)
}

export function isSubtitleFilename(filePath: string): boolean {
  const ext = path.extname(stripIncompleteExt(filePath)).toLowerCase()
  return SUBTITLE_EXTS.has(ext)
}

function checkExistingVideoFile(candidate: string): { path: string; size: number } | null {
  if (!isInsideMediaRoot(candidate)) return null
  if (!isVideoFilename(candidate)) return null
  try {
    const stat = fs.statSync(candidate)
    if (stat.isFile() && stat.size > 0) {
      return { path: path.resolve(candidate), size: stat.size }
    }
  } catch {
    // not present on disk
  }
  return null
}

function findLargestVideoInDir(dirPath: string, maxDepth = 3): string | null {
  if (!isInsideMediaRoot(dirPath)) return null

  const best: {
    nonSample: { path: string; size: number } | null
    any: { path: string; size: number } | null
  } = {
    nonSample: null,
    any: null,
  }

  function walk(current: string, depth: number): void {
    if (depth > maxDepth) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (!isInsideMediaRoot(full)) continue
      if (entry.isDirectory()) {
        walk(full, depth + 1)
      } else if (entry.isFile() && isVideoFilename(entry.name)) {
        try {
          const st = fs.statSync(full)
          if (st.size <= 0) continue
          const cand = { path: path.resolve(full), size: st.size }
          if (!best.any || cand.size > best.any.size) {
            best.any = cand
          }
          if (!SAMPLE_RE.test(entry.name)) {
            if (!best.nonSample || cand.size > best.nonSample.size) {
              best.nonSample = cand
            }
          }
        } catch {
          // skip unreadable file
        }
      }
    }
  }

  walk(dirPath, 0)
  return best.nonSample?.path ?? best.any?.path ?? null
}

function resolveCandidatePathOrDir(candidate: string): string | null {
  if (!candidate || !isInsideMediaRoot(candidate)) return null

  const direct = checkExistingVideoFile(candidate) || checkExistingVideoFile(`${candidate}.!qB`)
  if (direct) return direct.path

  try {
    const stat = fs.statSync(candidate)
    if (stat.isDirectory()) {
      return findLargestVideoInDir(candidate)
    }
  } catch {
    // not present
  }

  return null
}

export function resolvePlayablePath(
  torrent: RawQbtTorrent,
  files?: RawQbtFile[],
): string | null {
  // 1. If we have the qBT file list, inspect video files largest-first (non-sample preferred)
  if (files && files.length > 0) {
    const videoFiles = files
      .filter((f) => isVideoFilename(f.name))
      .sort((a, b) => {
        const aSample = SAMPLE_RE.test(a.name) ? 1 : 0
        const bSample = SAMPLE_RE.test(b.name) ? 1 : 0
        if (aSample !== bSample) return aSample - bSample
        return (b.size || 0) - (a.size || 0)
      })

    for (const file of videoFiles) {
      const candidates = [
        torrent.save_path ? path.join(torrent.save_path, file.name) : '',
        torrent.save_path ? path.join(torrent.save_path, `${file.name}.!qB`) : '',
        path.join(INCOMPLETE_DIR, file.name),
        path.join(INCOMPLETE_DIR, `${file.name}.!qB`),
        torrent.content_path && files.length === 1 ? torrent.content_path : '',
        torrent.content_path && files.length === 1 ? `${torrent.content_path}.!qB` : '',
      ].filter(Boolean)

      for (const cand of candidates) {
        const hit = checkExistingVideoFile(cand)
        if (hit) return hit.path
      }
    }
  }

  // 2. Check torrent.content_path directly (file or directory)
  if (torrent.content_path) {
    const hit = resolveCandidatePathOrDir(torrent.content_path)
    if (hit) return hit
  }

  // 3. Check TempPath (/mnt/media/downloads/incomplete/<name>) and save_path/<name>
  if (torrent.name) {
    const fromIncomplete = resolveCandidatePathOrDir(path.join(INCOMPLETE_DIR, torrent.name))
    if (fromIncomplete) return fromIncomplete

    if (torrent.save_path) {
      const fromSave = resolveCandidatePathOrDir(path.join(torrent.save_path, torrent.name))
      if (fromSave) return fromSave
    }
  }

  return null
}

function mapQbtState(state: string): DownloadStatus {
  switch (state) {
    case 'error':
    case 'missingFiles':
      return 'error'
    case 'metaDL':
    case 'forcedMetaDL':
      return 'metadata'
    case 'checkingDL':
    case 'checkingUP':
    case 'checkingResumeData':
    case 'moving':
    case 'allocating':
      return 'checking'
    case 'downloading':
    case 'forcedDL':
      return 'downloading'
    case 'stalledDL':
    case 'queuedDL':
      return 'stalled'
    case 'pausedDL':
    case 'stoppedDL':
      return 'paused'
    case 'uploading':
    case 'forcedUP':
    case 'stalledUP':
    case 'queuedUP':
      return 'seeding'
    case 'pausedUP':
    case 'stoppedUP':
      return 'completed'
    default:
      return 'downloading'
  }
}

function mapTorrent(raw: RawQbtTorrent, playablePath: string | null): DownloadItem {
  const tags = raw.tags
    ? raw.tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
    : []

  const status = mapQbtState(raw.state)
  const watchability = computeWatchability(raw, status, playablePath)

  return {
    hash: raw.hash,
    name: raw.name,
    state: raw.state,
    status,
    progress: Number.isFinite(raw.progress) ? raw.progress : 0,
    size: Number(raw.size || raw.total_size || 0),
    downloaded: Number(raw.downloaded || raw.completed || 0),
    dlspeed: Number(raw.dlspeed || 0),
    upspeed: Number(raw.upspeed || 0),
    eta: Number.isFinite(raw.eta) ? raw.eta : 8640000,
    numSeeds: Number(raw.num_seeds || 0),
    numLeechs: Number(raw.num_leechs || 0),
    seqDl: Boolean(raw.seq_dl),
    fLPiecePrio: Boolean(raw.f_l_piece_prio),
    savePath: raw.save_path || '',
    contentPath: raw.content_path || '',
    category: raw.category || '',
    tags,
    addedOn: Number(raw.added_on || 0),
    playablePath,
    playableReady: playablePath !== null,
    estimatedBitrateBps: watchability.estimatedBitrateBps,
    speedRatio: watchability.speedRatio,
    watchable: watchability.watchable,
    watchableReason: watchability.watchableReason,
  }
}

async function fetchRawFiles(hash: string): Promise<RawQbtFile[]> {
  try {
    const res = await qbtFetch(`/api/v2/torrents/files?hash=${encodeURIComponent(hash)}`, {}, 8_000)
    if (!res.ok) return []
    const data = (await res.json()) as RawQbtFile[]
    return Array.isArray(data) ? data : []
  } catch {
    return []
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIdx = 0

  async function worker(): Promise<void> {
    while (nextIdx < items.length) {
      const idx = nextIdx++
      results[idx] = await fn(items[idx])
    }
  }

  const count = Math.min(concurrency, items.length)
  await Promise.all(Array.from({ length: count }, () => worker()))
  return results
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function addDownload(input: AddDownloadInput): Promise<AddDownloadResult> {
  const magnet = (input.magnet || '').trim()
  if (!magnet) {
    throw new Error('Magnet link is required')
  }

  const cleanTitle = sanitizeSegment(input.title || 'Untitled')
  const cleanYear = input.year ? String(input.year).match(/\b(19\d{2}|20\d{2})\b/)?.[1] : undefined
  const folderName = cleanYear ? `${cleanTitle} (${cleanYear})` : cleanTitle

  let savePath: string
  if (input.type === 'series') {
    const baseDir = path.join(LIBRARY_TV, folderName)
    if (input.season !== undefined && Number.isFinite(Number(input.season))) {
      const sNum = Math.max(0, Math.floor(Number(input.season)))
      savePath = path.join(baseDir, `Season ${String(sNum).padStart(2, '0')}`)
    } else {
      savePath = baseDir
    }
  } else {
    savePath = path.join(LIBRARY_MOVIES, folderName)
  }

  try {
    fs.mkdirSync(savePath, { recursive: true })
  } catch {
    // qBittorrent will also create savepath on its side if writable
  }

  const tagParts = ['onion-media']
  if (input.versionLabel && input.versionLabel.trim()) {
    tagParts.push(`version:${sanitizeTag(input.versionLabel)}`)
  }

  const form = new FormData()
  form.set('urls', magnet)
  form.set('savepath', savePath)
  form.set('category', input.type === 'series' ? 'tv' : 'movies')
  form.set('tags', tagParts.join(','))
  form.set('sequentialDownload', 'true')
  form.set('firstLastPiecePrio', 'true')
  form.set('paused', input.paused ? 'true' : 'false')

  const res = await qbtFetch('/api/v2/torrents/add', {
    method: 'POST',
    body: form,
  })
  const text = (await res.text()).trim()
  if (!res.ok) {
    throw new Error(`qBittorrent add failed (HTTP ${res.status}): ${text || res.statusText}`)
  }

  const hash = extractInfoHash(magnet)

  // Verify sequentialDownload and firstLastPiecePrio are enabled (never blindly toggle!)
  if (hash) {
    await sleep(350)
    try {
      const infoRes = await qbtFetch(
        `/api/v2/torrents/info?hashes=${encodeURIComponent(hash)}`,
        {},
        6_000,
      )
      if (infoRes.ok) {
        const list = (await infoRes.json()) as RawQbtTorrent[]
        const torrent = Array.isArray(list) ? list[0] : undefined
        if (torrent) {
          if (torrent.seq_dl === false) {
            await postForm('/api/v2/torrents/toggleSequentialDownload', { hashes: hash })
          }
          if (torrent.f_l_piece_prio === false) {
            await postForm('/api/v2/torrents/toggleFirstLastPiecePrio', { hashes: hash })
          }
        }
      }
    } catch {
      // non-fatal verification check
    }
  }

  return {
    ok: true,
    hash,
    savePath,
    message: text === 'Ok.' ? 'Added to qBittorrent with sequential download enabled' : text || undefined,
  }
}

async function postForm(endpoint: string, params: Record<string, string>): Promise<Response> {
  const body = new URLSearchParams(params)
  return qbtFetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  })
}

export async function listDownloads(): Promise<DownloadItem[]> {
  const res = await qbtFetch('/api/v2/torrents/info?sort=added_on&reverse=true')
  if (!res.ok) {
    throw new Error(`qBittorrent info failed: HTTP ${res.status}`)
  }
  const rawList = (await res.json()) as RawQbtTorrent[]
  if (!Array.isArray(rawList)) return []

  return mapWithConcurrency(rawList, 6, async (raw) => {
    // Try direct disk check first; if not found (e.g., TempPath incomplete multi-file), fetch files from qBT
    let playablePath = resolvePlayablePath(raw)
    if (!playablePath && raw.state !== 'metaDL' && raw.state !== 'forcedMetaDL') {
      const files = await fetchRawFiles(raw.hash)
      if (files.length > 0) {
        playablePath = resolvePlayablePath(raw, files)
      }
    }
    return mapTorrent(raw, playablePath)
  })
}

export async function getTorrentByHash(hash: string): Promise<DownloadItem | null> {
  const cleanHash = hash.trim().toLowerCase()
  if (!cleanHash) return null

  const res = await qbtFetch(`/api/v2/torrents/info?hashes=${encodeURIComponent(cleanHash)}`)
  if (!res.ok) {
    throw new Error(`qBittorrent info failed: HTTP ${res.status}`)
  }
  const rawList = (await res.json()) as RawQbtTorrent[]
  const raw = Array.isArray(rawList) ? rawList[0] : undefined
  if (!raw) return null

  const files = await fetchRawFiles(raw.hash)
  const playablePath = resolvePlayablePath(raw, files)
  return mapTorrent(raw, playablePath)
}

export async function getTorrentFiles(hash: string): Promise<TorrentFileItem[]> {
  const rawFiles = await fetchRawFiles(hash.trim().toLowerCase())
  return rawFiles.map((f, idx) => ({
    index: typeof f.index === 'number' ? f.index : idx,
    name: f.name,
    size: Number(f.size || 0),
    progress: Number.isFinite(f.progress) ? f.progress : 0,
    priority: Number.isFinite(f.priority) ? f.priority : 1,
    isVideo: isVideoFilename(f.name),
    isSubtitle: isSubtitleFilename(f.name),
  }))
}

export async function setFilePriorities(
  hash: string,
  indices: number[],
  priority: number,
): Promise<void> {
  const cleanHash = hash.trim().toLowerCase()
  if (!cleanHash || indices.length === 0) return

  const res = await postForm('/api/v2/torrents/filePrio', {
    hash: cleanHash,
    id: indices.map((i) => String(Math.floor(i))).join('|'),
    priority: String(Math.floor(priority)),
  })
  if (!res.ok) {
    throw new Error(`Failed to set file priority: HTTP ${res.status}`)
  }
}

export async function pauseTorrent(hash: string): Promise<void> {
  const cleanHash = hash.trim().toLowerCase()
  let res = await postForm('/api/v2/torrents/stop', { hashes: cleanHash })
  if (res.status === 404) {
    res = await postForm('/api/v2/torrents/pause', { hashes: cleanHash })
  }
  if (!res.ok) {
    throw new Error(`Failed to pause torrent: HTTP ${res.status}`)
  }
}

export async function resumeTorrent(hash: string): Promise<void> {
  const cleanHash = hash.trim().toLowerCase()
  let res = await postForm('/api/v2/torrents/start', { hashes: cleanHash })
  if (res.status === 404) {
    res = await postForm('/api/v2/torrents/resume', { hashes: cleanHash })
  }
  if (!res.ok) {
    throw new Error(`Failed to resume torrent: HTTP ${res.status}`)
  }
}

export async function deleteTorrent(hash: string, deleteFiles: boolean): Promise<void> {
  const cleanHash = hash.trim().toLowerCase()
  const res = await postForm('/api/v2/torrents/delete', {
    hashes: cleanHash,
    deleteFiles: deleteFiles ? 'true' : 'false',
  })
  if (!res.ok) {
    throw new Error(`Failed to delete torrent: HTTP ${res.status}`)
  }
}

export async function toggleSequential(hash: string): Promise<void> {
  const cleanHash = hash.trim().toLowerCase()
  const res = await postForm('/api/v2/torrents/toggleSequentialDownload', { hashes: cleanHash })
  if (!res.ok) {
    throw new Error(`Failed to toggle sequential download: HTTP ${res.status}`)
  }
}
