import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { createFileRoute } from '@tanstack/solid-router'
import { Effect } from 'effect'
import { BadRequestError, MediaError } from '~/server/errors'
import { runApiResponse } from '~/server/runtime'
import { LibraryService } from '~/server/services'

function mimeForVideo(filePath: string): string {
  const cleaned = filePath.endsWith('.!qB') ? filePath.slice(0, -4) : filePath
  const ext = path.extname(cleaned).toLowerCase()
  switch (ext) {
    case '.mp4':
    case '.m4v':
      return 'video/mp4'
    case '.webm':
      return 'video/webm'
    case '.mkv':
      return 'video/x-matroska'
    case '.mov':
      return 'video/quicktime'
    case '.avi':
      return 'video/x-msvideo'
    case '.ts':
    case '.m2ts':
      return 'video/mp2t'
    default:
      return 'application/octet-stream'
  }
}

const handleDirectStream = Effect.fn('MediaDirect.stream')(function* (
  request: Request,
  headOnly: boolean,
) {
  const url = new URL(request.url)
  const rawPath = url.searchParams.get('path')
  if (!rawPath) {
    return yield* new BadRequestError({ message: 'Missing path parameter' })
  }

  const library = yield* LibraryService
  const validated = yield* library.validatePath(rawPath)

  const stat = yield* Effect.try({
    try: () => fs.statSync(validated),
    catch: () => new MediaError({ message: 'File not found', status: 404 }),
  })

  if (!stat.isFile()) {
    return yield* new BadRequestError({ message: 'Not a file' })
  }

  const fileSize = stat.size
  const contentType = mimeForVideo(validated)
  const rangeHeader = request.headers.get('range')

  if (rangeHeader) {
    const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/)
    if (!match) {
      return new Response('Invalid Range header', {
        status: 416,
        headers: { 'Content-Range': `bytes */${fileSize}` },
      })
    }

    let start: number
    let end: number

    if (match[1] === '' && match[2] !== '') {
      // Suffix byte range: bytes=-500
      const suffix = Number.parseInt(match[2], 10)
      start = Math.max(0, fileSize - suffix)
      end = fileSize - 1
    } else {
      start = match[1] ? Number.parseInt(match[1], 10) : 0
      end = match[2] ? Math.min(Number.parseInt(match[2], 10), fileSize - 1) : fileSize - 1
    }

    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      start > end ||
      start >= fileSize
    ) {
      return new Response('Range Not Satisfiable', {
        status: 416,
        headers: { 'Content-Range': `bytes */${fileSize}` },
      })
    }

    const chunkSize = end - start + 1
    const headers = {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(chunkSize),
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
    }

    if (headOnly) {
      return new Response(null, { status: 206, headers })
    }

    const webStream = yield* Effect.try({
      try: () => Readable.toWeb(fs.createReadStream(validated, { start, end })) as ReadableStream,
      catch: () => new MediaError({ message: 'Failed to open media stream', status: 500 }),
    })
    return new Response(webStream, { status: 206, headers })
  }

  const headers = {
    'Accept-Ranges': 'bytes',
    'Content-Length': String(fileSize),
    'Content-Type': contentType,
    'Cache-Control': 'no-cache',
  }

  if (headOnly) {
    return new Response(null, { status: 200, headers })
  }

  const webStream = yield* Effect.try({
    try: () => Readable.toWeb(fs.createReadStream(validated)) as ReadableStream,
    catch: () => new MediaError({ message: 'Failed to open media stream', status: 500 }),
  })
  return new Response(webStream, { status: 200, headers })
})

export const Route = createFileRoute('/api/media/direct')({
  server: {
    handlers: {
      GET: ({ request }) => runApiResponse(handleDirectStream(request, false)),
      HEAD: ({ request }) => runApiResponse(handleDirectStream(request, true)),
    },
  },
})
