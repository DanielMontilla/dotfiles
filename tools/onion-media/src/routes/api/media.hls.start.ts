import { createFileRoute } from '@tanstack/solid-router'
import { Effect } from 'effect'
import { BadRequestError } from '~/server/errors'
import { parseJsonBody, runApiJson } from '~/server/runtime'
import { MediaService } from '~/server/services'

interface StartHlsBody {
  path?: string
  audioIndex?: number
  startTime?: number
  replaceSessionId?: string
}

export const Route = createFileRoute('/api/media/hls/start')({
  server: {
    handlers: {
      POST: ({ request }) =>
        runApiJson(
          Effect.gen(function* () {
            const body = yield* parseJsonBody<StartHlsBody>(request)
            if (!body?.path || typeof body.path !== 'string') {
              return yield* new BadRequestError({ message: 'Missing path' })
            }

            const media = yield* MediaService
            return yield* media.startHls({
              path: body.path,
              audioIndex: typeof body.audioIndex === 'number' ? body.audioIndex : 0,
              startTime: typeof body.startTime === 'number' ? body.startTime : 0,
              replaceSessionId:
                typeof body.replaceSessionId === 'string' ? body.replaceSessionId : undefined,
            })
          }),
        ),
    },
  },
})
