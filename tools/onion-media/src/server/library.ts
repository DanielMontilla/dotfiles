import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {
  DiskStats,
  LibraryEntry,
  LibraryFile,
  MediaType,
  SidecarSubtitle,
} from '~/lib/types'
import {
  COMPLETE_DIR,
  INCOMPLETE_DIR,
  LIBRARY_MOVIES,
  LIBRARY_TV,
  MEDIA_ROOT,
  SUBTITLE_EXTS,
  VIDEO_EXTS,
} from './qbt'

const LIBRARY_DIR = path.join(MEDIA_ROOT, 'library')
const DOWNLOADS_DIR = path.join(MEDIA_ROOT, 'downloads')
const PROTECTED_DIRS = new Set([
  MEDIA_ROOT,
  LIBRARY_DIR,
  LIBRARY_MOVIES,
  LIBRARY_TV,
  DOWNLOADS_DIR,
  COMPLETE_DIR,
  INCOMPLETE_DIR,
])

const SERIES_HINT_RE = /\b(s\d{1,2}e\d{1,2}|season[\s._-]?\d{1,2}|\d{1,2}x\d{2})\b/i
const EPISODE_RE = /\b(s(\d{1,2})e(\d{1,2}))\b/i
const SAMPLE_RE = /(?:^|[\s._/-])sample(?:[\s._/-]|$)/i

export function validateMediaPath(inputPath: string): string {
  if (!inputPath || typeof inputPath !== 'string' || inputPath.includes('\0')) {
    throw new Error('Invalid media path')
  }

  const resolved = path.resolve(inputPath)
  if (resolved !== MEDIA_ROOT && !resolved.startsWith(MEDIA_ROOT + path.sep)) {
    throw new Error('Access denied: path outside media root')
  }

  // If path exists on disk, also guard against symlinks escaping MEDIA_ROOT
  try {
    const realTarget = fs.realpathSync(resolved)
    let realRoot = MEDIA_ROOT
    try {
      realRoot = fs.realpathSync(MEDIA_ROOT)
    } catch {
      // MEDIA_ROOT may not exist in dev
    }
    if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
      throw new Error('Access denied: symlink escapes media root')
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Access denied')) {
      throw err
    }
    // Non-existent path is allowed for path validation (e.g. target save path)
  }

  return resolved
}

function stableId(input: string): string {
  return crypto.createHash('sha1').update(input).digest('hex').slice(0, 16)
}

function parseTitleAndYear(rawName: string): { title: string; year?: string } {
  const withoutExt = rawName.replace(/\.[a-z0-9]{2,5}$/i, '')

  // Pattern 1: "Movie Title (2021)"
  const parenMatch = withoutExt.match(/^(.+?)\s*\(((?:19|20)\d{2})\)\s*$/)
  if (parenMatch) {
    return {
      title: parenMatch[1].replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim(),
      year: parenMatch[2],
    }
  }

  // Pattern 2: release style "Dune.2021.1080p.BluRay..."
  const normalized = withoutExt.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim()
  const yearMatch = normalized.match(/^(.+?)\s+((?:19|20)\d{2})(?:\s|$)/)
  if (yearMatch && yearMatch[1].trim().length >= 2) {
    return {
      title: yearMatch[1].replace(/[-–]+$/, '').trim(),
      year: yearMatch[2],
    }
  }

  return { title: normalized || rawName }
}

function extractVersionLabel(fileName: string, folderPath: string, filePath: string): string {
  const tokens: string[] = []

  // Episode indicator for TV shows
  const relPath = path.relative(folderPath, filePath)
  const epMatch = fileName.match(EPISODE_RE) || relPath.match(EPISODE_RE)
  if (epMatch) {
    tokens.push(`S${epMatch[2].padStart(2, '0')}E${epMatch[3].padStart(2, '0')}`)
  }

  // Explicit bracketed label e.g. "Movie - [Latino].mkv"
  const bracketMatch = fileName.match(/\[([^\]]{2,32})\]/)
  if (bracketMatch) {
    const inside = bracketMatch[1].trim()
    if (!/^(yts|rarbg|eztv|tgx|ettv|1080p|720p|2160p)$/i.test(inside)) {
      tokens.push(inside)
    }
  }

  // Resolution
  const resMatch = fileName.match(/\b(2160p|4k|1080p|720p|480p)\b/i)
  if (resMatch) {
    tokens.push(resMatch[1].toLowerCase() === '4k' ? '4K' : resMatch[1].toLowerCase())
  }

  // Audio / language
  if (/\b(dual[-._ ]?audio|dual|multi)\b/i.test(fileName)) {
    tokens.push('Dual')
  } else if (/\b(latino|latam|es[-._ ]?419|es[-._ ]?mx|lat)\b/i.test(fileName)) {
    tokens.push('Latino')
  } else if (/\b(castellano|espanol|español|spanish|esp)\b/i.test(fileName)) {
    tokens.push('Castellano')
  }

  // Source
  const srcMatch = fileName.match(/\b(blu-?ray|web-?dl|webrip|remux|hdtv)\b/i)
  if (srcMatch) {
    const s = srcMatch[1].toLowerCase()
    if (s.includes('blu')) tokens.push('BluRay')
    else if (s.includes('web-dl') || s.includes('webdl')) tokens.push('WEB-DL')
    else if (s.includes('webrip')) tokens.push('WEBRip')
    else tokens.push(srcMatch[1].toUpperCase())
  }

  // Codec
  if (/\b(hevc|h\.?265|x265)\b/i.test(fileName)) {
    tokens.push('HEVC')
  } else if (/\b(h\.?264|x264|avc)\b/i.test(fileName)) {
    tokens.push('H.264')
  } else if (/\bav1\b/i.test(fileName)) {
    tokens.push('AV1')
  }

  const deduped = Array.from(new Set(tokens))
  return deduped.length > 0 ? deduped.join(' · ') : 'Standard'
}

function detectSubLangAndLabel(fileName: string): { lang: string; label: string } {
  const lower = fileName.toLowerCase()
  const base = lower.replace(/\.(srt|vtt|ass|ssa|sub)$/i, '')

  if (/(?:[._-]|^)(es[-._ ]?419|es[-._ ]?mx|es[-._ ]?la|latino|latam|lat)(?:[._-]|$)/i.test(base)) {
    return { lang: 'es-419', label: 'Español (Latino)' }
  }
  if (/(?:[._-]|^)(es[-._ ]?es|castellano|espanol|spanish|spa|esp|es)(?:[._-]|$)/i.test(base)) {
    return { lang: 'es', label: 'Español' }
  }
  if (/(?:[._-]|^)(en[-._ ]?us|en[-._ ]?gb|english|eng|en)(?:[._-]|$)/i.test(base)) {
    return { lang: 'en', label: 'English' }
  }
  if (/(?:[._-]|^)(pt[-._ ]?br|portuguese|por|pt)(?:[._-]|$)/i.test(base)) {
    return { lang: 'pt', label: 'Português' }
  }
  if (/(?:[._-]|^)(french|fra|fre|fr)(?:[._-]|$)/i.test(base)) {
    return { lang: 'fr', label: 'Français' }
  }

  return { lang: 'und', label: path.basename(fileName, path.extname(fileName)) }
}

export function findSidecarSubtitles(videoPath: string): SidecarSubtitle[] {
  const dir = path.dirname(videoPath)
  const videoStem = path.basename(videoPath, path.extname(videoPath)).toLowerCase()
  const dirsToCheck = [dir]

  for (const subDirName of ['Subs', 'subs', 'Subtitles', 'subtitles']) {
    const candidateDir = path.join(dir, subDirName)
    try {
      if (fs.statSync(candidateDir).isDirectory()) {
        dirsToCheck.push(candidateDir)
      }
    } catch {
      // no subfolder
    }
  }

  const found: SidecarSubtitle[] = []
  const seen = new Set<string>()

  for (const checkDir of dirsToCheck) {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(checkDir, { withFileTypes: true })
    } catch {
      continue
    }

    const isRootDir = checkDir === dir
    // Count video files in same dir to know whether to attach all subs or prefer matching stem
    let siblingVideoCount = 0
    if (isRootDir) {
      for (const e of entries) {
        if (e.isFile() && VIDEO_EXTS.has(path.extname(e.name).toLowerCase())) {
          siblingVideoCount++
        }
      }
    }

    for (const entry of entries) {
      if (!entry.isFile()) continue
      const ext = path.extname(entry.name).toLowerCase()
      if (!SUBTITLE_EXTS.has(ext)) continue

      const fullPath = path.resolve(path.join(checkDir, entry.name))
      if (seen.has(fullPath)) continue

      const subStem = path.basename(entry.name, ext).toLowerCase()
      // If multiple videos share a directory (e.g. a season folder), match subs sharing the episode/file stem
      if (siblingVideoCount > 1 && isRootDir) {
        const videoEp = videoStem.match(EPISODE_RE)?.[1]?.toLowerCase()
        const subEp = subStem.match(EPISODE_RE)?.[1]?.toLowerCase()
        const matchesStem = subStem.startsWith(videoStem)
        const matchesEp = Boolean(videoEp && subEp && videoEp === subEp)
        if (!matchesStem && !matchesEp) continue
      }

      seen.add(fullPath)
      const { lang, label } = detectSubLangAndLabel(entry.name)
      const isForced = /\bforced\b/i.test(entry.name)
      const isSdh = /\b(sdh|hi|cc)\b/i.test(entry.name)
      const extra = [isForced ? 'Forced' : '', isSdh ? 'SDH' : ''].filter(Boolean).join(', ')

      found.push({
        path: fullPath,
        fileName: entry.name,
        lang,
        label: extra ? `${label} (${extra})` : label,
      })
    }
  }

  return found.sort((a, b) => a.label.localeCompare(b.label))
}

function collectVideosRecursive(dirPath: string, maxDepth = 4): string[] {
  const results: string[] = []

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
      if (entry.isDirectory()) {
        walk(full, depth + 1)
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase()
        if (VIDEO_EXTS.has(ext) && !SAMPLE_RE.test(entry.name)) {
          results.push(path.resolve(full))
        }
      }
    }
  }

  walk(dirPath, 0)
  return results
}

function buildLibraryFile(videoPath: string, folderPath: string): LibraryFile | null {
  try {
    const stat = fs.statSync(videoPath)
    if (!stat.isFile() || stat.size <= 0) return null
    const fileName = path.basename(videoPath)
    return {
      id: stableId(videoPath),
      path: videoPath,
      fileName,
      versionLabel: extractVersionLabel(fileName, folderPath, videoPath),
      sizeBytes: stat.size,
      mtimeMs: stat.mtimeMs,
      subtitles: findSidecarSubtitles(videoPath),
    }
  } catch {
    return null
  }
}

function scanSection(rootDir: string, defaultType: MediaType | 'auto'): LibraryEntry[] {
  let topEntries: fs.Dirent[]
  try {
    topEntries = fs.readdirSync(rootDir, { withFileTypes: true })
  } catch {
    return []
  }

  const entries: LibraryEntry[] = []

  for (const top of topEntries) {
    const full = path.resolve(path.join(rootDir, top.name))

    if (top.isDirectory()) {
      const videoPaths = collectVideosRecursive(full)
      if (videoPaths.length === 0) continue

      const files = videoPaths
        .map((vp) => buildLibraryFile(vp, full))
        .filter((f): f is LibraryFile => f !== null)
      if (files.length === 0) continue

      files.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }))

      const { title, year } = parseTitleAndYear(top.name)
      const inferredType: MediaType =
        defaultType === 'auto'
          ? SERIES_HINT_RE.test(top.name) || files.some((f) => SERIES_HINT_RE.test(f.fileName))
            ? 'series'
            : 'movie'
          : defaultType

      let totalSizeBytes = 0
      let latestMtimeMs = 0
      for (const f of files) {
        totalSizeBytes += f.sizeBytes
        if (f.mtimeMs > latestMtimeMs) latestMtimeMs = f.mtimeMs
      }

      entries.push({
        id: stableId(full),
        title,
        year,
        type: inferredType,
        folderPath: full,
        totalSizeBytes,
        latestMtimeMs,
        files,
      })
    } else if (top.isFile()) {
      const ext = path.extname(top.name).toLowerCase()
      if (!VIDEO_EXTS.has(ext) || SAMPLE_RE.test(top.name)) continue

      const file = buildLibraryFile(full, rootDir)
      if (!file) continue

      const { title, year } = parseTitleAndYear(top.name)
      const inferredType: MediaType =
        defaultType === 'auto'
          ? SERIES_HINT_RE.test(top.name)
            ? 'series'
            : 'movie'
          : defaultType

      entries.push({
        id: stableId(full),
        title,
        year,
        type: inferredType,
        folderPath: rootDir,
        totalSizeBytes: file.sizeBytes,
        latestMtimeMs: file.mtimeMs,
        files: [file],
      })
    }
  }

  return entries
}

export function scanLibrary(): LibraryEntry[] {
  const movieEntries = scanSection(LIBRARY_MOVIES, 'movie')
  const tvEntries = scanSection(LIBRARY_TV, 'series')
  const completeEntries = scanSection(COMPLETE_DIR, 'auto')

  const all = [...movieEntries, ...tvEntries, ...completeEntries]
  all.sort((a, b) => b.latestMtimeMs - a.latestMtimeMs)
  return all
}

export function deleteLibraryFile(filePath: string): void {
  const validated = validateMediaPath(filePath)
  const allowedBase =
    validated.startsWith(LIBRARY_DIR + path.sep) || validated.startsWith(DOWNLOADS_DIR + path.sep)
  if (!allowedBase || PROTECTED_DIRS.has(validated)) {
    throw new Error('Access denied: cannot delete outside library or downloads')
  }

  const stat = fs.statSync(validated)
  if (!stat.isFile()) {
    throw new Error('Target path is not a file')
  }

  fs.unlinkSync(validated)

  // Clean up empty parent directories up to (but never including) protected root folders
  let dir = path.dirname(validated)
  while (!PROTECTED_DIRS.has(dir) && dir.startsWith(MEDIA_ROOT + path.sep)) {
    try {
      const remaining = fs.readdirSync(dir)
      if (remaining.length > 0) break
      fs.rmdirSync(dir)
      dir = path.dirname(dir)
    } catch {
      break
    }
  }
}

export function getDiskStats(): DiskStats {
  const target = fs.existsSync(MEDIA_ROOT) ? MEDIA_ROOT : '/'
  try {
    const st = fs.statfsSync(target)
    const blockSize = Number(st.bsize)
    const totalBytes = Number(st.blocks) * blockSize
    const freeBytes = Number(st.bavail) * blockSize
    const usedBytes = Math.max(0, totalBytes - freeBytes)
    return { totalBytes, freeBytes, usedBytes }
  } catch {
    return { totalBytes: 0, freeBytes: 0, usedBytes: 0 }
  }
}
