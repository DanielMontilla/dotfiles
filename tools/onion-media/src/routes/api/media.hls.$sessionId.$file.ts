import fs from 'node:fs'
import { Readable } from 'node:stream'
import { createFileRoute } from '@tanstack/solid-router'
import { Effect } from 'effect'
import { MediaError } from '~/server/errors'
import { runApiResponse } from '~/server/runtime'
import { MediaService } from '~/server/services'

export const Route = createFileRoute('/api/media/hls/$sessionId/$file')({
  server: {
    handlers: {
      GET: ({ params }) =>
        runApiResponse(
          Effect.gen(function* () {
            const media = yield* MediaService
            const hit = yield* media.readHlsFile(params.sessionId, params.file)

            if (hit.isPlaylist && hit.data) {
              return new Response(new Uint8Array(hit.data), {
                status: 200,
                headers: {
                  'Content-Type': hit.contentType,
                  'Cache-Control': 'no-cache, no-store, must-revalidate',
                  'Content-Length': String(hit.data.byteLength),
                },
              })
            }

            const webStream = yield* Effect.try({
              try: () => Readable.toWeb(fs.createReadStream(hit.filePath)) as ReadableStream,
              catch: () =>
                new MediaError({
                  message: 'HLS resource unavailable',
                  status: 404,
                }),
            })

            return new Response(webStream, {
              status: 200,
              headers: {
                'Content-Type': hit.contentType,
                'Cache-Control': 'public, max-age=30',
                'Content-Length': String(hit.size),
              },
            })
          }),
          { plainTextError: true },
        ),
    },
  },
})
