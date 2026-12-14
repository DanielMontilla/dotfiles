import { type ChildProcess, execFile, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import type { AudioTrackInfo, MediaProbeInfo, SubtitleTrackInfo } from '~/lib/types'
import { findSidecarSubtitles, validateMediaPath } from './library'
import { getTorrentByHash } from './qbt'

const execFileAsync = promisify(execFile)

const HLS_ROOT = '/tmp/onion-media-hls'
const SUBS_CACHE_ROOT = '/tmp/onion-media-subs'
const SESSION_IDLE_MS = 90_000
const REAPER_INTERVAL_MS = 30_000
const MAX_CONCURRENT_SESSIONS = 4

const IMAGE_SUB_CODECS = new Set([
  'hdmv_pgs_subtitle',
  'dvd_subtitle',
  'dvb_subtitle',
  'xsub',
  'pgssub',
])

const LANG_NAMES: Record<string, string> = {
  spa: 'Español',
  es: 'Español',
  'es-419': 'Español (Latino)',
  'es-mx': 'Español (Latino)',
  eng: 'English',
  en: 'English',
  fra: 'Français',
  fre: 'Français',
  fr: 'Français',
  deu: 'Deutsch',
  ger: 'Deutsch',
  de: 'Deutsch',
  ita: 'Italiano',
  it: 'Italiano',
  por: 'Português',
  pt: 'Português',
  jpn: 'Japanese',
  ja: 'Japanese',
  kor: 'Korean',
  ko: 'Korean',
  zho: 'Chinese',
  chi: 'Chinese',
  rus: 'Russian',
  und: 'Unknown',
}

interface BinaryCache {
  ffmpeg?: string
  ffprobe?: string
}

const binCache: BinaryCache = {}

function isExecutable(p: string): boolean {
  try {
    fs.accessSync(p, fs.constants.X_OK)
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

export function resolveMediaBinary(name: 'ffmpeg' | 'ffprobe'): string {
  const cached = binCache[name]
  if (cached) return cached

  const envVar = name === 'ffmpeg' ? process.env.FFMPEG_BIN : process.env.FFPROBE_BIN
  if (envVar && isExecutable(envVar)) {
    binCache[name] = envVar
    return envVar
  }

  // 1. Search PATH + standard system bin directories
  const pathDirs = [
    ...(process.env.PATH ? process.env.PATH.split(path.delimiter) : []),
    '/run/current-system/sw/bin',
    '/usr/local/bin',
    '/usr/bin',
  ]
  for (const dir of pathDirs) {
    if (!dir) continue
    const candidate = path.join(dir, name)
    if (isExecutable(candidate)) {
      binCache[name] = candidate
      return candidate
    }
  }

  // 2. Scan /nix/store for *ffmpeg* packages, preferring jellyfin-ffmpeg (VA-API support)
  try {
    const storeEntries = fs.readdirSync('/nix/store')
    const ffmpegDirs = storeEntries.filter((entry) => entry.toLowerCase().includes('ffmpeg'))
    ffmpegDirs.sort((a, b) => {
      const aJelly = a.toLowerCase().includes('jellyfin-ffmpeg') ? 0 : 1
      const bJelly = b.toLowerCase().includes('jellyfin-ffmpeg') ? 0 : 1
      if (aJelly !== bJelly) return aJelly - bJelly
      return b.localeCompare(a)
    })

    for (const dir of ffmpegDirs) {
      const candidate = path.join('/nix/store', dir, 'bin', name)
      if (isExecutable(candidate)) {
        binCache[name] = candidate
        return candidate
      }
    }
  } catch {
    // /nix/store unavailable
  }

  // Fallback to bare binary name so spawn/execFile throws a clear error
  return name
}

function formatLanguage(code: string | undefined): string {
  if (!code) return 'Unknown'
  const lower = code.trim().toLowerCase()
  return LANG_NAMES[lower] || code.toUpperCase()
}

function formatChannels(channels: number): string {
  if (channels === 1) return 'Mono'
  if (channels === 2) return 'Stereo'
  if (channels === 6) return '5.1'
  if (channels === 8) return '7.1'
  return channels > 0 ? `${channels}ch` : ''
}

interface RawFfprobeStream {
  index: number
  codec_type?: string
  codec_name?: string
  width?: number
  height?: number
  channels?: number
  duration?: string
  disposition?: {
    attached_pic?: number
    forced?: number
  }
  tags?: {
    language?: string
    title?: string
    LANGUAGE?: string
    TITLE?: string
  }
}

interface RawFfprobeOutput {
  format?: {
    duration?: string
  }
  streams?: RawFfprobeStream[]
}

interface ProbeCacheEntry {
  expiresAt: number
  mtimeMs: number
  size: number
  info: MediaProbeInfo
}

const probeCache = new Map<string, ProbeCacheEntry>()

export async function probeMedia(filePath: string, hash?: string): Promise<MediaProbeInfo> {
  const validated = validateMediaPath(filePath)
  const stat = fs.statSync(validated)
  if (!stat.isFile()) {
    throw new Error('Media path is not a file')
  }

  const cached = probeCache.get(validated)
  let baseInfo: MediaProbeInfo

  if (
    cached &&
    Date.now() < cached.expiresAt &&
    cached.mtimeMs === stat.mtimeMs &&
    cached.size === stat.size
  ) {
    baseInfo = { ...cached.info }
  } else {
    const ffprobeBin = resolveMediaBinary('ffprobe')
    const { stdout } = await execFileAsync(
      ffprobeBin,
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', validated],
      { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 },
    )

    const parsed = JSON.parse(stdout || '{}') as RawFfprobeOutput
    const streams = Array.isArray(parsed.streams) ? parsed.streams : []

    const videoStream =
      streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic) ||
      streams.find((s) => s.codec_type === 'video')

    const formatDuration = Number.parseFloat(parsed.format?.duration || '0')
    const streamDuration = Number.parseFloat(videoStream?.duration || '0')
    const duration =
      Number.isFinite(formatDuration) && formatDuration > 0
        ? formatDuration
        : Number.isFinite(streamDuration) && streamDuration > 0
          ? streamDuration
          : 0

    const videoCodec = String(videoStream?.codec_name || 'unknown').toLowerCase()
    const width = Number(videoStream?.width || 0)
    const height = Number(videoStream?.height || 0)

    const audioTracks: AudioTrackInfo[] = []
    let audioIdx = 0
    for (const s of streams) {
      if (s.codec_type !== 'audio') continue
      const lang = String(s.tags?.language || s.tags?.LANGUAGE || 'und').trim()
      const title = String(s.tags?.title || s.tags?.TITLE || '').trim()
      const codec = String(s.codec_name || 'unknown').toLowerCase()
      const channels = Number(s.channels || 2)

      const parts: string[] = []
      const langLabel = formatLanguage(lang)
      if (title && !title.toLowerCase().includes(langLabel.toLowerCase())) {
        parts.push(lang !== 'und' ? `${langLabel} (${title})` : title)
      } else if (title) {
        parts.push(title)
      } else {
        parts.push(langLabel)
      }
      const chLabel = formatChannels(channels)
      if (chLabel) parts.push(chLabel)
      parts.push(codec.toUpperCase())

      audioTracks.push({
        index: audioIdx,
        streamIndex: s.index,
        codec,
        language: lang,
        title,
        channels,
        label: parts.join(' · '),
      })
      audioIdx++
    }

    const subtitleTracks: SubtitleTrackInfo[] = []
    let subIdx = 0
    for (const s of streams) {
      if (s.codec_type !== 'subtitle') continue
      const lang = String(s.tags?.language || s.tags?.LANGUAGE || 'und').trim()
      const title = String(s.tags?.title || s.tags?.TITLE || '').trim()
      const codec = String(s.codec_name || '').toLowerCase()
      const isImageBased = IMAGE_SUB_CODECS.has(codec)
      const langLabel = formatLanguage(lang)
      const forcedTag = s.disposition?.forced ? ' (Forced)' : ''
      const baseLabel =
        title && !title.toLowerCase().includes(langLabel.toLowerCase())
          ? lang !== 'und'
            ? `${langLabel} · ${title}`
            : title
          : title || langLabel

      subtitleTracks.push({
        id: `embedded-${subIdx}`,
        source: 'embedded',
        language: lang,
        label: `${baseLabel}${forcedTag}${isImageBased ? ' [Image]' : ''}`,
        streamIndex: s.index,
        subIndex: subIdx,
        isImageBased,
      })
      subIdx++
    }

    const sidecars = findSidecarSubtitles(validated)
    for (let i = 0; i < sidecars.length; i++) {
      const sc = sidecars[i]
      subtitleTracks.push({
        id: `sidecar-${i}`,
        source: 'sidecar',
        language: sc.lang,
        label: `${sc.label} (File)`,
        path: sc.path,
      })
    }

    baseInfo = {
      path: validated,
      fileName: path.basename(validated),
      duration,
      videoCodec,
      width,
      height,
      canDirectCopyVideo: videoCodec === 'h264',
      audioTracks,
      subtitleTracks,
      isDownloading: false,
    }

    probeCache.set(validated, {
      expiresAt: Date.now() + 30_000,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      info: baseInfo,
    })
  }

  if (hash && hash.trim()) {
    try {
      const torrent = await getTorrentByHash(hash.trim())
      if (torrent) {
        const active =
          torrent.progress < 0.999 &&
          torrent.status !== 'completed' &&
          torrent.status !== 'seeding'
        baseInfo.isDownloading = active
        baseInfo.downloadHash = torrent.hash
        baseInfo.downloadProgress = torrent.progress
      }
    } catch {
      // qBT unreachable; keep probe info usable
    }
  }

  return baseInfo
}

// --- On-Demand HLS Session Manager ---

interface HlsSession {
  id: string
  filePath: string
  dir: string
  proc: ChildProcess
  audioIndex: number
  startTime: number
  duration: number
  createdAt: number
  lastAccess: number
  exited: boolean
  exitCode: number | null
  stderrTail: string
}

interface GlobalHlsState {
  sessions: Map<string, HlsSession>
  reaperStarted: boolean
}

const globalStateKey = '__onionMediaHlsState__'
const globalObj = globalThis as Record<string, unknown>
if (!globalObj[globalStateKey]) {
  globalObj[globalStateKey] = {
    sessions: new Map<string, HlsSession>(),
    reaperStarted: false,
  } satisfies GlobalHlsState
}
const hlsState = globalObj[globalStateKey] as GlobalHlsState

function destroyHlsSession(sessionId: string): void {
  const session = hlsState.sessions.get(sessionId)
  if (!session) return
  hlsState.sessions.delete(sessionId)

  if (!session.exited) {
    try {
      session.proc.kill('SIGTERM')
    } catch {
      // already exited
    }
    setTimeout(() => {
      if (!session.exited) {
        try {
          session.proc.kill('SIGKILL')
        } catch {
          // ignore
        }
      }
    }, 2_000).unref()
  }

  try {
    fs.rmSync(session.dir, { recursive: true, force: true })
  } catch {
    // ignore cleanup error
  }
}

function ensureReaperStarted(): void {
  if (hlsState.reaperStarted) return
  hlsState.reaperStarted = true

  // Clean up orphaned session folders from prior server restarts
  try {
    fs.mkdirSync(HLS_ROOT, { recursive: true })
    const now = Date.now()
    for (const entry of fs.readdirSync(HLS_ROOT)) {
      if (hlsState.sessions.has(entry)) continue
      const full = path.join(HLS_ROOT, entry)
      try {
        const st = fs.statSync(full)
        if (now - st.mtimeMs > 5 * 60_000) {
          fs.rmSync(full, { recursive: true, force: true })
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }

  const timer = setInterval(() => {
    const now = Date.now()
    for (const [id, session] of hlsState.sessions.entries()) {
      if (now - session.lastAccess > SESSION_IDLE_MS) {
        destroyHlsSession(id)
      }
    }
  }, REAPER_INTERVAL_MS)
  timer.unref()
}

function canUseVaapiForCodec(videoCodec: string): boolean {
  // Intel Ivy Bridge (i965) hardware decode supports mpeg2video/vc1/wmv3 reliably
  // (h264 is already direct-copied, HEVC/AV1 need software x264 on Ivy Bridge)
  if (!['mpeg2video', 'vc1', 'wmv3'].includes(videoCodec)) return false
  try {
    fs.accessSync('/dev/dri/renderD128', fs.constants.R_OK | fs.constants.W_OK)
    return true
  } catch {
    return false
  }
}

export interface StartHlsInput {
  path: string
  audioIndex?: number
  startTime?: number
  replaceSessionId?: string
}

export interface StartHlsResult {
  sessionId: string
  playlistUrl: string
  startTime: number
  duration: number
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function startHlsSession(input: StartHlsInput): Promise<StartHlsResult> {
  ensureReaperStarted()

  const validated = validateMediaPath(input.path)
  if (!fs.existsSync(validated)) {
    throw new Error('Media file not found on disk')
  }

  if (input.replaceSessionId && hlsState.sessions.has(input.replaceSessionId)) {
    destroyHlsSession(input.replaceSessionId)
  }

  // Cap concurrent ffmpeg sessions to avoid overloading host CPU
  while (hlsState.sessions.size >= MAX_CONCURRENT_SESSIONS) {
    let oldestId: string | null = null
    let oldestAccess = Number.POSITIVE_INFINITY
    for (const [id, s] of hlsState.sessions.entries()) {
      if (s.lastAccess < oldestAccess) {
        oldestAccess = s.lastAccess
        oldestId = id
      }
    }
    if (oldestId) {
      destroyHlsSession(oldestId)
    } else {
      break
    }
  }

  const probe = await probeMedia(validated)
  const safeStartTime = Math.max(0, Number.isFinite(Number(input.startTime)) ? Number(input.startTime) : 0)
  const requestedAudio = Math.max(0, Math.floor(Number(input.audioIndex) || 0))
  const audioIndex =
    probe.audioTracks.length > 0 ? Math.min(requestedAudio, probe.audioTracks.length - 1) : 0

  const sessionId = crypto.randomBytes(10).toString('hex')
  const sessionDir = path.join(HLS_ROOT, sessionId)
  fs.mkdirSync(sessionDir, { recursive: true })

  const playlistPath = path.join(sessionDir, 'index.m3u8')
  const segmentPattern = path.join(sessionDir, 'seg_%05d.ts')
  const firstSegmentPath = path.join(sessionDir, 'seg_00000.ts')

  const args: string[] = [
    '-hide_banner',
    '-loglevel',
    'warning',
    '-fflags',
    '+genpts+discardcorrupt',
    '-err_detect',
    'ignore_err',
  ]

  const useVaapi = canUseVaapiForCodec(probe.videoCodec)
  if (useVaapi) {
    args.push('-vaapi_device', '/dev/dri/renderD128')
  }

  if (safeStartTime > 0) {
    args.push('-ss', safeStartTime.toFixed(3))
  }

  args.push('-i', validated)
  args.push('-map', '0:v:0')
  args.push('-map', `0:a:${audioIndex}?`)

  if (probe.videoCodec === 'h264') {
    args.push('-c:v', 'copy')
  } else if (useVaapi) {
    args.push(
      '-vf',
      "format=nv12,hwupload,scale_vaapi=w='min(1920,iw)':h=-2",
      '-c:v',
      'h264_vaapi',
      '-qp',
      '23',
    )
  } else {
    args.push(
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '23',
      '-pix_fmt',
      'yuv420p',
      '-vf',
      "scale='min(1920,iw)':-2",
    )
  }

  args.push(
    '-c:a',
    'aac',
    '-ac',
    '2',
    '-b:a',
    '192k',
    '-sn',
    '-dn',
    '-f',
    'hls',
    '-hls_time',
    '4',
    '-hls_list_size',
    '0',
    '-hls_flags',
    'append_list+independent_segments',
    '-hls_segment_filename',
    segmentPattern,
    playlistPath,
  )

  const ffmpegBin = resolveMediaBinary('ffmpeg')
  const proc = spawn(ffmpegBin, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
  })

  const session: HlsSession = {
    id: sessionId,
    filePath: validated,
    dir: sessionDir,
    proc,
    audioIndex,
    startTime: safeStartTime,
    duration: probe.duration,
    createdAt: Date.now(),
    lastAccess: Date.now(),
    exited: false,
    exitCode: null,
    stderrTail: '',
  }

  proc.stderr?.on('data', (chunk: Buffer) => {
    const str = chunk.toString('utf-8')
    session.stderrTail = (session.stderrTail + str).slice(-2000)
  })

  proc.on('exit', (code) => {
    session.exited = true
    session.exitCode = code
  })

  proc.on('error', (err) => {
    session.exited = true
    session.exitCode = -1
    session.stderrTail = `${session.stderrTail}\n${err.message}`.slice(-2000)
  })

  hlsState.sessions.set(sessionId, session)

  // Wait up to 12 seconds for index.m3u8 and seg_00000.ts to be generated
  const deadline = Date.now() + 12_000
  while (Date.now() < deadline) {
    try {
      const m3u8Exists = fs.existsSync(playlistPath) && fs.statSync(playlistPath).size > 0
      const segExists = fs.existsSync(firstSegmentPath) && fs.statSync(firstSegmentPath).size > 0
      if (m3u8Exists && segExists) {
        session.lastAccess = Date.now()
        return {
          sessionId,
          playlistUrl: `/api/media/hls/${sessionId}/index.m3u8`,
          startTime: safeStartTime,
          duration: probe.duration,
        }
      }
    } catch {
      // keep waiting
    }

    if (session.exited && session.exitCode !== 0) {
      const detail = session.stderrTail.trim() || `ffmpeg exited with code ${session.exitCode}`
      destroyHlsSession(sessionId)
      throw new Error(`HLS transcoding failed: ${detail}`)
    }

    await sleep(150)
  }

  // One final check in case playlist finished right at deadline
  if (fs.existsSync(playlistPath) && fs.statSync(playlistPath).size > 0) {
    session.lastAccess = Date.now()
    return {
      sessionId,
      playlistUrl: `/api/media/hls/${sessionId}/index.m3u8`,
      startTime: safeStartTime,
      duration: probe.duration,
    }
  }

  const detail = session.stderrTail.trim() || 'Timed out waiting for first HLS segment'
  destroyHlsSession(sessionId)
  throw new Error(`HLS startup timeout: ${detail}`)
}

export function getHlsFile(
  sessionId: string,
  fileName: string,
): { filePath: string; contentType: string; isPlaylist: boolean } | null {
  if (!/^[a-f0-9]{12,40}$/i.test(sessionId)) return null
  if (!/^(index\.m3u8|seg_\d{5}\.ts)$/.test(fileName)) return null

  const session = hlsState.sessions.get(sessionId)
  if (!session) return null

  session.lastAccess = Date.now()
  const fullPath = path.join(session.dir, fileName)
  if (!fs.existsSync(fullPath)) return null

  const isPlaylist = fileName.endsWith('.m3u8')
  return {
    filePath: fullPath,
    contentType: isPlaylist ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
    isPlaylist,
  }
}

// --- Subtitles ---

export function convertSrtToVtt(srtText: string): string {
  const cleaned = srtText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (/^\s*WEBVTT\b/.test(cleaned)) {
    return cleaned.trimStart()
  }

  // Convert SRT timestamp lines: "00:01:23,456 --> 00:01:25,789" -> "00:01:23.456 --> 00:01:25.789"
  const converted = cleaned.replace(
    /(\d{1,2}:\d{2}:\d{2}),(\d{3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}),(\d{3})/g,
    (_, startTime, startMs, endTime, endMs) => {
      const padStart = startTime.length === 7 ? `0${startTime}` : startTime
      const padEnd = endTime.length === 7 ? `0${endTime}` : endTime
      return `${padStart}.${startMs} --> ${padEnd}.${endMs}`
    },
  )

  return `WEBVTT\n\n${converted.trim()}\n`
}

function decodeSubtitleBuffer(buf: Buffer): string {
  const raw = buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b ? zlib.gunzipSync(buf) : buf
  const utf8 = raw.toString('utf-8')
  // If UTF-8 produced replacement characters, fall back to Windows-1252/Latin-1 (common for Spanish SRTs)
  if (utf8.includes('\uFFFD')) {
    return raw.toString('latin1')
  }
  return utf8
}

export async function extractSubtitleVtt(filePath: string, subIndex: number): Promise<string> {
  const validated = validateMediaPath(filePath)
  const safeIndex = Math.max(0, Math.floor(subIndex))
  const stat = fs.statSync(validated)

  fs.mkdirSync(SUBS_CACHE_ROOT, { recursive: true })
  const cacheKey = crypto
    .createHash('sha1')
    .update(`${validated}:${stat.mtimeMs}:${stat.size}:${safeIndex}`)
    .digest('hex')
  const cachePath = path.join(SUBS_CACHE_ROOT, `${cacheKey}.vtt`)

  if (fs.existsSync(cachePath)) {
    return fs.readFileSync(cachePath, 'utf-8')
  }

  const ffmpegBin = resolveMediaBinary('ffmpeg')
  const { stdout } = await execFileAsync(
    ffmpegBin,
    ['-v', 'error', '-i', validated, '-map', `0:s:${safeIndex}`, '-f', 'webvtt', 'pipe:1'],
    { timeout: 30_000, maxBuffer: 10 * 1024 * 1024 },
  )

  const vtt = stdout || 'WEBVTT\n\n'
  try {
    fs.writeFileSync(cachePath, vtt, 'utf-8')
  } catch {
    // ignore cache write error
  }
  return vtt
}

export async function readLocalSubtitleVtt(subPath: string): Promise<string> {
  const validated = validateMediaPath(subPath)
  const ext = path.extname(validated).toLowerCase()

  if (ext === '.ass' || ext === '.ssa') {
    const ffmpegBin = resolveMediaBinary('ffmpeg')
    const { stdout } = await execFileAsync(
      ffmpegBin,
      ['-v', 'error', '-i', validated, '-f', 'webvtt', 'pipe:1'],
      { timeout: 15_000, maxBuffer: 10 * 1024 * 1024 },
    )
    return stdout || 'WEBVTT\n\n'
  }

  const buf = fs.readFileSync(validated)
  const text = decodeSubtitleBuffer(buf)
  return convertSrtToVtt(text)
}

function assertHttpUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http(s) subtitle URLs are allowed')
  }
  return parsed
}

export async function fetchRemoteSubtitleVtt(remoteUrl: string): Promise<string> {
  const parsed = assertHttpUrl(remoteUrl)
  const res = await fetch(parsed.toString(), {
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) onion-media/1.0',
    },
    signal: AbortSignal.timeout(12_000),
  })
  if (!res.ok) {
    throw new Error(`Failed to fetch remote subtitle: HTTP ${res.status}`)
  }
  const buf = Buffer.from(await res.arrayBuffer())
  const text = decodeSubtitleBuffer(buf)
  return convertSrtToVtt(text)
}

export async function saveRemoteSubtitle(
  videoPath: string,
  remoteUrl: string,
  lang: string,
): Promise<string> {
  const validatedVideo = validateMediaPath(videoPath)
  const parsed = assertHttpUrl(remoteUrl)

  const res = await fetch(parsed.toString(), {
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) onion-media/1.0',
    },
    signal: AbortSignal.timeout(12_000),
  })
  if (!res.ok) {
    throw new Error(`Failed to fetch remote subtitle: HTTP ${res.status}`)
  }

  const buf = Buffer.from(await res.arrayBuffer())
  const text = decodeSubtitleBuffer(buf)

  const cleanLang =
    lang
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '')
      .slice(0, 16) || 'sub'

  const dir = path.dirname(validatedVideo)
  const baseName = path.basename(validatedVideo, path.extname(validatedVideo))
  const targetPath = validateMediaPath(path.join(dir, `${baseName}.${cleanLang}.srt`))

  fs.writeFileSync(targetPath, text, 'utf-8')
  return targetPath
}
