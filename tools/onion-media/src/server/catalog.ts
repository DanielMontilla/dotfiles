import type { CatalogDetail, CatalogItem, MediaType, SeriesEpisode } from '~/lib/types'

const CINEMETA_BASE = 'https://v3-cinemeta.strem.io'
const SEARCH_TTL_MS = 5 * 60 * 1000 // 5 minutes
const DETAIL_TTL_MS = 60 * 60 * 1000 // 1 hour
const MAX_CACHE_ENTRIES = 512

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
    if (oldestKey !== undefined) {
      cache.delete(oldestKey)
    }
  }
  cache.set(key, {
    expiresAt: Date.now() + ttlMs,
    value,
  })
}

async function fetchCinemetaJson<T>(url: string, ttlMs: number, timeoutMs = 10_000): Promise<T> {
  const cached = getCached<T>(url)
  if (cached !== undefined) return cached

  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) onion-media/1.0',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) {
    throw new Error(`Cinemeta HTTP ${res.status} for ${url}`)
  }
  const data = (await res.json()) as T
  setCached(url, data, ttlMs)
  return data
}

interface RawCinemetaVideo {
  id?: string
  season?: number | string
  episode?: number | string
  number?: number | string
  name?: string
  title?: string
  released?: string
  overview?: string
  description?: string
  thumbnail?: string
}

interface RawCinemetaMeta {
  id?: string
  imdb_id?: string
  type?: string
  name?: string
  title?: string
  year?: string | number
  releaseInfo?: string
  poster?: string
  background?: string
  description?: string
  imdbRating?: string | number
  genres?: string[]
  genre?: string[]
  runtime?: string
  cast?: string[]
  director?: string[] | string
  videos?: RawCinemetaVideo[]
}

function extractYear(raw: RawCinemetaMeta): string | undefined {
  const src = String(raw.year ?? raw.releaseInfo ?? '').trim()
  if (!src) return undefined
  const match = src.match(/\b(19\d{2}|20\d{2})\b/)
  return match ? match[1] : undefined
}

function normalizeCatalogItem(raw: RawCinemetaMeta, fallbackType: MediaType): CatalogItem | null {
  const id = String(raw.imdb_id || raw.id || '').trim()
  if (!id) return null

  const rawType = raw.type === 'series' ? 'series' : raw.type === 'movie' ? 'movie' : fallbackType
  const title = String(raw.name || raw.title || id).trim()
  const genres = Array.isArray(raw.genres)
    ? raw.genres.filter((g): g is string => typeof g === 'string' && g.trim().length > 0)
    : Array.isArray(raw.genre)
      ? raw.genre.filter((g): g is string => typeof g === 'string' && g.trim().length > 0)
      : undefined

  const rating =
    raw.imdbRating !== undefined && raw.imdbRating !== null && String(raw.imdbRating).trim() !== ''
      ? String(raw.imdbRating).trim()
      : undefined

  return {
    id,
    type: rawType,
    title,
    year: extractYear(raw),
    poster: raw.poster || undefined,
    background: raw.background || undefined,
    description: raw.description || undefined,
    imdbRating: rating,
    genres: genres && genres.length > 0 ? genres : undefined,
  }
}

function compareSeason(a: number, b: number): number {
  if (a === b) return 0
  if (a === 0) return 1 // Put Specials (season 0) after numbered seasons
  if (b === 0) return -1
  return a - b
}

export async function searchCatalog(
  query: string,
  type: 'movie' | 'series' | 'all' = 'all',
): Promise<CatalogItem[]> {
  const trimmed = query.trim()
  const types: MediaType[] = type === 'all' ? ['movie', 'series'] : [type]

  const requests = types.map(async (t): Promise<CatalogItem[]> => {
    const url = trimmed
      ? `${CINEMETA_BASE}/catalog/${t}/top/search=${encodeURIComponent(trimmed)}.json`
      : `${CINEMETA_BASE}/catalog/${t}/top.json`
    try {
      const data = await fetchCinemetaJson<{ metas?: RawCinemetaMeta[] }>(url, SEARCH_TTL_MS, 10_000)
      const metas = Array.isArray(data?.metas) ? data.metas : []
      const out: CatalogItem[] = []
      for (const m of metas) {
        const item = normalizeCatalogItem(m, t)
        if (item) out.push(item)
      }
      return out
    } catch {
      return []
    }
  })

  const lists = await Promise.all(requests)
  const seen = new Set<string>()
  const merged: CatalogItem[] = []
  const maxItems = 30

  if (lists.length === 2) {
    const [movies, series] = lists
    const maxLen = Math.max(movies.length, series.length)
    for (let i = 0; i < maxLen && merged.length < maxItems; i++) {
      for (const list of [movies, series]) {
        const item = list[i]
        if (item && !seen.has(item.id)) {
          seen.add(item.id)
          merged.push(item)
          if (merged.length >= maxItems) break
        }
      }
    }
  } else if (lists.length === 1) {
    for (const item of lists[0]) {
      if (!seen.has(item.id)) {
        seen.add(item.id)
        merged.push(item)
        if (merged.length >= maxItems) break
      }
    }
  }

  return merged
}

export async function getCatalogDetail(type: MediaType, id: string): Promise<CatalogDetail> {
  const cleanId = id.trim()
  const url = `${CINEMETA_BASE}/meta/${type}/${encodeURIComponent(cleanId)}.json`
  const data = await fetchCinemetaJson<{ meta?: RawCinemetaMeta }>(url, DETAIL_TTL_MS, 10_000)
  const meta = data?.meta
  if (!meta) {
    throw new Error(`Metadata not found for ${type}/${cleanId}`)
  }

  const base = normalizeCatalogItem(meta, type)
  if (!base) {
    throw new Error(`Invalid metadata for ${type}/${cleanId}`)
  }

  const director = Array.isArray(meta.director)
    ? meta.director.filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
    : typeof meta.director === 'string' && meta.director.trim()
      ? [meta.director.trim()]
      : undefined

  const cast = Array.isArray(meta.cast)
    ? meta.cast.filter((c): c is string => typeof c === 'string' && c.trim().length > 0).slice(0, 12)
    : undefined

  let seasons: number[] | undefined
  let episodes: SeriesEpisode[] | undefined

  if (Array.isArray(meta.videos) && meta.videos.length > 0) {
    const seasonSet = new Set<number>()
    const parsedEpisodes: SeriesEpisode[] = []

    for (const v of meta.videos) {
      const seasonNum = Number(v.season)
      const epNum = Number(v.episode ?? v.number)
      if (!Number.isFinite(seasonNum) || !Number.isFinite(epNum) || seasonNum < 0 || epNum < 0) {
        continue
      }
      seasonSet.add(seasonNum)
      const epId =
        typeof v.id === 'string' && v.id.trim()
          ? v.id.trim()
          : `${base.id}:${seasonNum}:${epNum}`
      parsedEpisodes.push({
        id: epId,
        season: seasonNum,
        episode: epNum,
        title: String(v.name || v.title || `Episode ${epNum}`).trim(),
        released: v.released || undefined,
        overview: v.overview || v.description || undefined,
        thumbnail: v.thumbnail || undefined,
      })
    }

    parsedEpisodes.sort((a, b) => {
      const sDiff = compareSeason(a.season, b.season)
      if (sDiff !== 0) return sDiff
      return a.episode - b.episode
    })

    seasons = Array.from(seasonSet).sort(compareSeason)
    episodes = parsedEpisodes
  }

  return {
    ...base,
    runtime: meta.runtime || undefined,
    cast: cast && cast.length > 0 ? cast : undefined,
    director: director && director.length > 0 ? director : undefined,
    seasons,
    episodes,
  }
}

export async function lookupCinemetaTitle(
  type: MediaType,
  imdbId: string,
): Promise<{ name: string; year: string }> {
  try {
    const detail = await getCatalogDetail(type, imdbId)
    return {
      name: detail.title,
      year: detail.year ?? '',
    }
  } catch {
    return { name: '', year: '' }
  }
}
