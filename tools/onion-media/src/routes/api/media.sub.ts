import { createFileRoute } from '@tanstack/solid-router'
import { Effect } from 'effect'
import { BadRequestError } from '~/server/errors'
import { parseJsonBody, runApiJson, runApiResponse } from '~/server/runtime'
import { MediaService } from '~/server/services'

interface SaveSubtitleBody {
  videoPath?: string
  remoteUrl?: string
  lang?: string
}

export const Route = createFileRoute('/api/media/sub')({
  server: {
    handlers: {
      GET: ({ request }) =>
        runApiResponse(
          Effect.gen(function* () {
            const url = new URL(request.url)
            const videoPath = url.searchParams.get('path')
            const subIndexRaw = url.searchParams.get('subIndex')
            const subPath = url.searchParams.get('subPath')
            const remoteUrl = url.searchParams.get('remoteUrl')

            const media = yield* MediaService
            let vtt: string

            if (videoPath && subIndexRaw !== null) {
              const subIndex = Number.parseInt(subIndexRaw, 10)
              if (!Number.isFinite(subIndex) || subIndex < 0) {
                return yield* new BadRequestError({ message: 'Invalid subIndex' })
              }
              vtt = yield* media.extractSubtitleVtt(videoPath, subIndex)
            } else if (subPath) {
              vtt = yield* media.readSidecarVtt(subPath)
            } else if (remoteUrl) {
              vtt = yield* media.fetchRemoteVtt(remoteUrl)
            } else {
              return yield* new BadRequestError({
                message: 'Provide path+subIndex, subPath, or remoteUrl',
              })
            }

            return new Response(vtt, {
              status: 200,
              headers: {
                'Content-Type': 'text/vtt; charset=utf-8',
                'Cache-Control': 'public, max-age=3600',
              },
            })
          }),
        ),
      POST: ({ request }) =>
        runApiJson(
          Effect.gen(function* () {
            const body = yield* parseJsonBody<SaveSubtitleBody>(request)
            if (!body?.videoPath || !body?.remoteUrl) {
              return yield* new BadRequestError({ message: 'Missing videoPath or remoteUrl' })
            }

            const media = yield* MediaService
            const savedPath = yield* media.saveRemoteSubtitle(
              body.videoPath,
              body.remoteUrl,
              typeof body.lang === 'string' && body.lang.trim() ? body.lang : 'sub',
            )
            return { ok: true, savedPath }
          }),
        ),
    },
  },
})
