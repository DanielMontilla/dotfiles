import fs from 'node:fs'
import type {
  AudioBucket,
  MediaType,
  OpenSubResult,
  ReleaseItem,
  SubtitleCounts,
} from '~/lib/types'
import { lookupCinemetaTitle } from './catalog'

const TORRENTIO_BASE =
  'https://torrentio.strem.fun/' +
  'providers=yts,eztv,rarbg,1337x,thepiratebay,kickasstorrents,torrentgalaxy,' +
  'magnetdl,nyaasi,cinecalidad,mejortorrent,wolfmax4k' +
  '|language=latino,spanish'

const PROWLARR_URL = (process.env.PROWLARR_URL || 'http://127.0.0.1:9696/prowlarr').replace(
  /\/+$/,
  '',
)
const PROWLARR_KEY_FILE = process.env.PROWLARR_KEY_FILE || '/var/lib/media-provision/prowlarr.key'
const OPENSUBS_BASE = 'https://opensubtitles-v3.strem.io'

const PUBLIC_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.tiny-vps.com:6969/announce',
  'udp://open.demonii.com:1337/announce',
  'udp://tracker.openbittorrent.com:6969/announce',
  'udp://tracker.moeking.me:6969/announce',
  'http://tracker.opentrackr.org:1337/announce',
]

const STREAM_CACHE_TTL_MS = 5 * 60 * 1000
const SUBS_CACHE_TTL_MS = 15 * 60 * 1000
const MAX_CACHE_ENTRIES = 512

const INFOHASH_RE = /^[0-9a-f]{40}$/i
const BTIH_RE = /btih:([0-9a-fA-F]{40})/i

const CAM_RE = /\b(cam|camrip|hdcam|hdts|hd-ts|telesync|telecine|dvdscr|screener|workprint)\b/i
const AV1_RE = /\bav1\b/i
const HEVC_RE = /\b(hevc|h\.?265|x265|10[-._ ]?bit)\b/i
const H264_RE = /\b(h\.?264|x264|avc)\b/i
const UHD_RE = /\b(2160p|4k|uhd)\b/i
const RES_RE = /\b(2160p|1080p|720p|480p|4k)\b/i
const SOURCE_RE =
  /\b(bluray|blu-ray|web-dl|webdl|webrip|hdtv|dvdrip|brrip|bdrip|hdrip|microhd)\b/i

const LATINO_RE =
  /\b(latino|latam|es[-._ ]?419|es[-._ ]?mx|es[-._ ]?la|spa[-._ ]?mx|spa[-._ ]?la|spa[-._ ]?lat|lat)\b/i
const CASTELLANO_RE = /\b(castellano|espanol|español|spanish|spa|esp|es[-._ ]?es)\b/i
const DUAL_RE =
  /(dual[-._ ]?audio|\bdual\b|\bmulti\b|es[-._ /]?en|en[-._ /]?es|ingles.*castellano|castellano.*ingles|ingles.*latino|latino.*ingles)/i
const EMBED_SUBS_RE = /(\+subs?|multisub|subtitul|\bsubs\b)/i
const LATINO_SUB_RE = /(latino|latam|latin|es[-._ ]?419|mx|ar|co|cl)/i

const SEED_RE = /👤\s*(\d+)/
const SIZE_RE = /💾\s*(\d+(?:\.\d+)?)\s*(TB|GB|MB|KB)/i
const PROVIDER_RE = /⚙️\s*([^\n]+)/

const SIZE_MULT: Record<string, number> = {
  KB: 1024,
  MB: 1024 ** 2,
  GB: 1024 ** 3,
  TB: 1024 ** 4,
}

const OTHER_LANG_FLAGS = [
  '🇷🇺',
  '🇫🇷',
  '🇩🇪',
  '🇮🇹',
  '🇵🇹',
  '🇧🇷',
  '🇵🇱',
  '🇹🇷',
  '🇮🇳',
  '🇸🇦',
  '🇨🇳',
  '🇰🇷',
  '🇺🇦',
  '🇳🇱',
  '🇸🇪',
  '🇨🇿',
  '🇭🇺',
  '🇷🇴',
  '🇬🇷',
]

interface CacheEntry<T> {
  expiresAt: number
  value: T
}

const cache = new Map<string, CacheEntry<unknown>>()

function getCached<T>(key: string): T | undefined {
  const hit = cache.get(key)
  if (!hit) return undefined
  if (Date.now() > hit.expiresAt) {
    cache.delete(key)
    return undefined
  }
  return hit.value as T
}

function setCached<T>(key: string, value: T, ttlMs: number): void {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value
    if (oldestKey !== undefined) cache.delete(oldestKey)
  }
  cache.set(key, { expiresAt: Date.now() + ttlMs, value })
}

async function fetchJson<T>(
  url: string,
  ttlMs: number,
  timeoutMs = 10_000,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  const cached = getCached<T>(url)
  if (cached !== undefined) return cached

  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) onion-media/1.0',
      Accept: 'application/json',
      ...extraHeaders,
    },
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`)
  }
  const data = (await res.json()) as T
  setCached(url, data, ttlMs)
  return data
}

function formatSizeLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`
  return `${Math.round(bytes / 1024)} KB`
}

function readProwlarrApiKey(): string | null {
  const envKey = process.env.PROWLARR_API_KEY?.trim()
  if (envKey) return envKey
  try {
    const val = fs.readFileSync(PROWLARR_KEY_FILE, 'utf-8').trim()
    return val || null
  } catch {
    return null
  }
}

function buildMagnet(infoHash: string, displayName: string, extraTrackers: string[] = []): string {
  const seen = new Set<string>()
  const trackers: string[] = []
  for (const raw of [...extraTrackers, ...PUBLIC_TRACKERS]) {
    const tr = raw.startsWith('tracker:') ? raw.slice('tracker:'.length) : raw
    if (tr && !seen.has(tr) && (tr.startsWith('udp://') || tr.startsWith('http://') || tr.startsWith('https://'))) {
      seen.add(tr)
      trackers.push(tr)
    }
  }
  const dn = displayName.replace(/\s+/g, ' ').trim().slice(0, 140) || infoHash
  const parts = [`xt=urn:btih:${infoHash}`, `dn=${encodeURIComponent(dn)}`]
  for (const tr of trackers) {
    parts.push(`tr=${encodeURIComponent(tr)}`)
  }
  return `magnet:?${parts.join('&')}`
}

function titleMatchesQuery(
  releaseTitle: string,
  wantName: string,
  seasonEp: [number, number] | null,
): boolean {
  const normRel = releaseTitle.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  const tokens = wantName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2)

  if (tokens.length > 0) {
    let hits = 0
    for (const t of tokens) {
      if (normRel.includes(t)) hits++
    }
    if (hits < Math.max(1, Math.floor((tokens.length + 1) / 2))) {
      return false
    }
  }

  if (seasonEp !== null) {
    const [sNum, eNum] = seasonEp
    const epRe = new RegExp(`(?:s0*${sNum}\\s*e0*${eNum}\\b|\\b0*${sNum}x0*${eNum}\\b)`, 'i')
    if (!epRe.test(releaseTitle)) return false
  }

  return true
}

interface RawStream {
  name?: string
  title?: string
  infoHash?: string
  fileIdx?: number
  sources?: string[]
  behaviorHints?: {
    filename?: string
    bingeGroup?: string
  }
}

interface RawProwlarrResult {
  indexer?: string
  title?: string
  infoHash?: string
  magnetUrl?: string
  guid?: string
  downloadUrl?: string
  seeders?: number
  size?: number
}

interface RawOpenSub {
  id?: string
  lang?: string
  url?: string
  subtitleFileName?: string
  releaseGroup?: string
}

async function fetchTorrentioStreams(type: MediaType, mediaId: string): Promise<RawStream[]> {
  const encodedId = encodeURIComponent(mediaId).replace(/%3A/gi, ':')
  const url = `${TORRENTIO_BASE}/stream/${type}/${encodedId}.json`
  try {
    const data = await fetchJson<{ streams?: RawStream[] }>(url, STREAM_CACHE_TTL_MS, 10_000)
    return Array.isArray(data?.streams) ? data.streams : []
  } catch {
    return []
  }
}

async function fetchProwlarrStreams(type: MediaType, mediaId: string): Promise<RawStream[]> {
  const apiKey = readProwlarrApiKey()
  if (!apiKey) return []

  const parts = mediaId.split(':')
  const imdbId = parts[0]
  let seasonEp: [number, number] | null = null
  if (type === 'series' && parts.length >= 3 && /^\d+$/.test(parts[1]) && /^\d+$/.test(parts[2])) {
    seasonEp = [Number(parts[1]), Number(parts[2])]
  }

  const { name, year } = await lookupCinemetaTitle(type, imdbId)
  if (!name) return []

  const query =
    seasonEp !== null
      ? `${name} S${String(seasonEp[0]).padStart(2, '0')}E${String(seasonEp[1]).padStart(2, '0')}`
      : `${name} ${year}`.trim()
  const cat = seasonEp !== null ? '5000' : '2000'

  const params = new URLSearchParams({ query, categories: cat, type: 'search' })
  const url = `${PROWLARR_URL}/api/v1/search?${params.toString()}`

  let results: RawProwlarrResult[]
  try {
    const data = await fetchJson<RawProwlarrResult[]>(url, STREAM_CACHE_TTL_MS, 9_000, {
      'X-Api-Key': apiKey,
    })
    results = Array.isArray(data) ? data : []
  } catch {
    return []
  }

  const out: RawStream[] = []
  for (const it of results) {
    if (!it || typeof it !== 'object') continue
    const indexer = String(it.indexer || 'Prowlarr').trim()
    if (indexer.toLowerCase().includes('torrentio')) continue

    const relTitle = String(it.title || '').trim()
    if (!relTitle || !titleMatchesQuery(relTitle, name, seasonEp)) continue

    let ih = String(it.infoHash || '').trim().toLowerCase()
    const magnet = String(it.magnetUrl || '').trim()
    if (!ih) {
      for (const cand of [magnet, String(it.guid || ''), String(it.downloadUrl || '')]) {
        const m = cand.match(BTIH_RE)
        if (m) {
          ih = m[1].toLowerCase()
          break
        }
      }
    }
    if (!INFOHASH_RE.test(ih)) continue

    const seeders = Math.max(0, Number(it.seeders) || 0)
    const sizeBytes = Math.max(0, Number(it.size) || 0)
    const sizeStr = formatSizeLabel(sizeBytes)
    const statsParts = [`👤 ${seeders}`]
    if (sizeStr) statsParts.push(`💾 ${sizeStr}`)
    statsParts.push(`⚙️ Prowlarr/${indexer}`)

    const extraSources: string[] = []
    if (magnet.startsWith('magnet:?')) {
      try {
        const parsed = new URL(magnet)
        for (const tr of parsed.searchParams.getAll('tr')) {
          if (tr) extraSources.push(`tracker:${tr}`)
        }
      } catch {
        // ignore malformed magnet URL
      }
    }

    out.push({
      name: 'Prowlarr',
      title: `${relTitle}\n${statsParts.join(' ')}`,
      infoHash: ih,
      sources: extraSources,
    })
  }

  return out
}

async function fetchRawOpenSubs(type: MediaType, mediaId: string): Promise<RawOpenSub[]> {
  const encodedId = encodeURIComponent(mediaId).replace(/%3A/gi, ':')
  const url = `${OPENSUBS_BASE}/subtitles/${type}/${encodedId}.json`
  try {
    const data = await fetchJson<{ subtitles?: RawOpenSub[] }>(url, SUBS_CACHE_TTL_MS, 8_000)
    return Array.isArray(data?.subtitles) ? data.subtitles : []
  } catch {
    return []
  }
}

function summarizeSubtitles(subs: RawOpenSub[]): SubtitleCounts {
  let esLat = 0
  let es = 0
  let en = 0
  for (const s of subs) {
    const lang = String(s.lang || '').toLowerCase()
    const meta = `${s.subtitleFileName || ''} ${s.releaseGroup || ''}`
    if (['spa', 'es', 'spn', 'es-419', 'es-es'].includes(lang)) {
      es++
      if (LATINO_SUB_RE.test(meta) || lang === 'es-419') {
        esLat++
      }
    } else if (['eng', 'en'].includes(lang)) {
      en++
    }
  }
  return { esLat, es, en }
}

function normalizeSource(raw: string | undefined): string {
  if (!raw) return 'WEB'
  const lower = raw.toLowerCase()
  if (lower === 'blu-ray' || lower === 'bluray') return 'BLURAY'
  if (lower === 'web-dl' || lower === 'webdl') return 'WEBDL'
  if (lower === 'webrip') return 'WEBRIP'
  return raw.toUpperCase()
}

function normalizeResolution(resMatch: string | undefined, isUhd: boolean): string {
  if (isUhd) return '2160p'
  if (!resMatch) return 'HD'
  const lower = resMatch.toLowerCase()
  if (lower === '4k' || lower === '2160p') return '2160p'
  if (lower === '1080p') return '1080p'
  if (lower === '720p') return '720p'
  if (lower === '480p') return '480p'
  return 'HD'
}

interface ClassifiedRelease {
  item: ReleaseItem
  trackers: string[]
  dualBonus: number
}

function classifyStream(
  raw: RawStream,
  subSummary: SubtitleCounts,
): ClassifiedRelease | null {
  const infoHash = String(raw.infoHash || '').trim().toLowerCase()
  if (!infoHash || infoHash.length < 32) return null

  const rawName = raw.name || ''
  const rawTitle = raw.title || ''
  const filename = raw.behaviorHints?.filename || ''
  const binge = raw.behaviorHints?.bingeGroup || ''
  const combined = `${rawName}\n${rawTitle}\n${filename}\n${binge}`

  const lines = rawTitle
    .split(/\r?\n/)
    .map((ln) => ln.trim())
    .filter(Boolean)
  if (lines.length === 0) return null

  const statsIdx = lines.findIndex((ln) => ln.includes('👤') || ln.includes('💾'))
  const splitAt = statsIdx >= 0 ? statsIdx : lines.length
  const titleLines = lines.slice(0, splitAt)
  const statsLine = statsIdx >= 0 ? lines[statsIdx] : ''
  const flagsLine = statsIdx >= 0 ? lines.slice(statsIdx + 1).join(' ') : ''

  let release = ''
  for (const cand of titleLines) {
    if (!['downloads', 'download', 'movies', 'series', 'peliculas'].includes(cand.toLowerCase())) {
      release = cand
      break
    }
  }
  if (!release) {
    release = filename || titleLines[0] || infoHash
  }

  const isCam = CAM_RE.test(combined)
  const resMatch = (rawName.match(RES_RE) || release.match(RES_RE))?.[1]
  const isUhd =
    (resMatch ? ['4k', '2160p'].includes(resMatch.toLowerCase()) : false) || UHD_RE.test(rawName)
  const resolution = normalizeResolution(resMatch, isUhd)

  let sizeBytes = 0
  let sizeLabel = ''
  const sizeMatch = statsLine.match(SIZE_RE)
  if (sizeMatch) {
    const val = Number.parseFloat(sizeMatch[1])
    const unit = sizeMatch[2].toUpperCase()
    const mult = SIZE_MULT[unit] || 1
    sizeBytes = Math.round(val * mult)
    sizeLabel = `${sizeMatch[1]} ${unit}`
  }

  const seedMatch = statsLine.match(SEED_RE)
  const seeders = seedMatch ? Number.parseInt(seedMatch[1], 10) : 0

  const provMatch = statsLine.match(PROVIDER_RE)
  const provider = provMatch ? provMatch[1].trim() : 'Torrentio'

  let codec: ReleaseItem['codec'] = 'other'
  if (AV1_RE.test(combined)) {
    codec = 'av1'
  } else if (HEVC_RE.test(combined)) {
    codec = 'hevc'
  } else if (H264_RE.test(combined)) {
    codec = 'h264'
  }

  const srcMatch = combined.match(SOURCE_RE)
  const source = normalizeSource(srcMatch?.[1])

  const hasMx = flagsLine.includes('🇲🇽') || LATINO_RE.test(release)
  const hasEs = flagsLine.includes('🇪🇸') || CASTELLANO_RE.test(release)
  const hasEnFlag = flagsLine.includes('🇬🇧') || flagsLine.includes('🇺🇸')
  const hasDual = flagsLine.toLowerCase().includes('dual audio') || DUAL_RE.test(release)
  const hasMulti = flagsLine.toLowerCase().includes('multi audio')
  const hasOtherFlag = OTHER_LANG_FLAGS.some((fl) => flagsLine.includes(fl))

  let audioBucket: AudioBucket
  let audioBadge: string
  let dualBonus = 0

  if (hasMx && hasEs && (hasEnFlag || hasDual || hasMulti)) {
    audioBucket = 'dual'
    audioBadge = 'MULTI'
    dualBonus = 3
  } else if (hasMx && (hasEnFlag || hasDual || hasMulti)) {
    audioBucket = 'dual'
    audioBadge = 'LAT+EN DUAL'
    dualBonus = 2
  } else if (hasEs && (hasEnFlag || hasDual || hasMulti)) {
    audioBucket = 'dual'
    audioBadge = 'ESP+EN DUAL'
    dualBonus = 1
  } else if (hasMx) {
    audioBucket = 'lat'
    audioBadge = 'LATINO'
  } else if (hasEs) {
    audioBucket = 'esp'
    audioBadge = 'CASTELLANO'
  } else if (hasOtherFlag && !hasEnFlag) {
    return null
  } else {
    audioBucket = 'en'
    audioBadge = 'ENGLISH'
  }

  const hasEmbeddedSubs = EMBED_SUBS_RE.test(release)
  const trackers = Array.isArray(raw.sources) ? raw.sources : []
  const magnet = buildMagnet(infoHash, release, trackers)
  const fileIdx =
    typeof raw.fileIdx === 'number' && Number.isFinite(raw.fileIdx) ? raw.fileIdx : undefined

  return {
    item: {
      id: fileIdx !== undefined ? `${infoHash}:${fileIdx}` : infoHash,
      infoHash,
      magnet,
      title: release,
      provider,
      resolution,
      codec,
      source,
      audioBucket,
      audioBadge,
      seeders,
      sizeBytes,
      sizeLabel,
      hasEmbeddedSubs,
      subSummary,
      isCam,
      isUhd,
      fileIdx,
    },
    trackers,
    dualBonus,
  }
}

function resolutionRank(res: string): number {
  switch (res) {
    case '1080p':
      return 4
    case '2160p':
    case '4K':
      return 3
    case '720p':
      return 2
    case 'HD':
      return 2
    case '480p':
      return 1
    default:
      return 1
  }
}

function codecRank(codec: ReleaseItem['codec']): number {
  switch (codec) {
    case 'h264':
      return 3
    case 'other':
      return 2
    case 'hevc':
      return 1
    case 'av1':
      return 0
  }
}

function metadataRichness(c: ClassifiedRelease): number {
  let score = 0
  if (c.item.seeders > 0) score += 10
  if (c.item.sizeBytes > 0) score += 5
  if (c.item.audioBucket === 'dual') score += 6
  else if (c.item.audioBucket === 'lat' || c.item.audioBucket === 'esp') score += 4
  if (c.item.fileIdx !== undefined) score += 3
  if (c.item.codec !== 'other') score += 2
  if (c.item.source !== 'WEB') score += 1
  return score
}

export async function getReleases(
  type: MediaType,
  id: string,
): Promise<{ releases: ReleaseItem[]; subSummary: SubtitleCounts }> {
  const [torrentioStreams, prowlarrStreams, rawSubs] = await Promise.all([
    fetchTorrentioStreams(type, id),
    fetchProwlarrStreams(type, id),
    fetchRawOpenSubs(type, id),
  ])

  const subSummary = summarizeSubtitles(rawSubs)
  const byHash = new Map<string, ClassifiedRelease>()

  for (const raw of [...torrentioStreams, ...prowlarrStreams]) {
    const classified = classifyStream(raw, subSummary)
    if (!classified) continue

    const key = classified.item.infoHash
    const existing = byHash.get(key)
    if (!existing) {
      byHash.set(key, classified)
      continue
    }

    // Merge metadata keeping the richer entry while combining trackers and max seeders
    const mergedTrackers = Array.from(new Set([...existing.trackers, ...classified.trackers]))
    const existingRich = metadataRichness(existing)
    const candidateRich = metadataRichness(classified)
    const winner = candidateRich > existingRich ? classified : existing
    const loser = winner === classified ? existing : classified

    const mergedSeeders = Math.max(winner.item.seeders, loser.item.seeders)
    const mergedSizeBytes = winner.item.sizeBytes || loser.item.sizeBytes
    const mergedSizeLabel = winner.item.sizeLabel || loser.item.sizeLabel
    const mergedFileIdx = winner.item.fileIdx ?? loser.item.fileIdx

    winner.trackers = mergedTrackers
    winner.item = {
      ...winner.item,
      seeders: mergedSeeders,
      sizeBytes: mergedSizeBytes,
      sizeLabel: mergedSizeLabel,
      fileIdx: mergedFileIdx,
      hasEmbeddedSubs: winner.item.hasEmbeddedSubs || loser.item.hasEmbeddedSubs,
      magnet: buildMagnet(winner.item.infoHash, winner.item.title, mergedTrackers),
    }
    byHash.set(key, winner)
  }

  const list = Array.from(byHash.values())
  list.sort((a, b) => {
    const aSeeded = a.item.seeders > 0 ? 1 : 0
    const bSeeded = b.item.seeders > 0 ? 1 : 0
    if (bSeeded !== aSeeded) return bSeeded - aSeeded

    const aClean = a.item.isCam ? 0 : 1
    const bClean = b.item.isCam ? 0 : 1
    if (bClean !== aClean) return bClean - aClean

    const resDiff = resolutionRank(b.item.resolution) - resolutionRank(a.item.resolution)
    if (resDiff !== 0) return resDiff

    const codecDiff = codecRank(b.item.codec) - codecRank(a.item.codec)
    if (codecDiff !== 0) return codecDiff

    if (b.dualBonus !== a.dualBonus) return b.dualBonus - a.dualBonus

    return b.item.seeders - a.item.seeders
  })

  return {
    releases: list.map((c) => c.item),
    subSummary,
  }
}

export async function searchOpenSubtitles(
  type: MediaType,
  id: string,
): Promise<OpenSubResult[]> {
  const subs = await fetchRawOpenSubs(type, id)
  const esLat: OpenSubResult[] = []
  const esOther: OpenSubResult[] = []
  const en: OpenSubResult[] = []

  const seenUrls = new Set<string>()
  let idx = 0

  for (const s of subs) {
    idx++
    const url = String(s.url || '').trim()
    if (!url || seenUrls.has(url)) continue
    seenUrls.add(url)

    const langRaw = String(s.lang || '').toLowerCase()
    const fileName = String(s.subtitleFileName || '').trim()
    const releaseGroup = String(s.releaseGroup || '').trim()
    const meta = `${fileName} ${releaseGroup}`.trim()
    const subId = String(s.id || `${langRaw || 'sub'}-${idx}`)

    if (['spa', 'es', 'spn', 'es-419', 'es-es'].includes(langRaw)) {
      if (LATINO_SUB_RE.test(meta) || langRaw === 'es-419') {
        if (esLat.length < 8) {
          esLat.push({
            id: subId,
            lang: 'es-419',
            label: meta ? `Español (Latino) · ${meta}` : `Español (Latino) #${esLat.length + 1}`,
            url,
          })
        }
      } else if (esOther.length < 8) {
        esOther.push({
          id: subId,
          lang: 'es',
          label: meta ? `Español · ${meta}` : `Español #${esOther.length + 1}`,
          url,
        })
      }
    } else if (['eng', 'en'].includes(langRaw)) {
      if (en.length < 8) {
        en.push({
          id: subId,
          lang: 'en',
          label: meta ? `English · ${meta}` : `English #${en.length + 1}`,
          url,
        })
      }
    }
  }

  return [...esLat, ...esOther, ...en].slice(0, 24)
}
