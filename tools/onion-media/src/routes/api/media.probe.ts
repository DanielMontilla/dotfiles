import { createFileRoute } from '@tanstack/solid-router'
import { Effect } from 'effect'
import { BadRequestError } from '~/server/errors'
import { runApiJson } from '~/server/runtime'
import { MediaService } from '~/server/services'

export const Route = createFileRoute('/api/media/probe')({
  server: {
    handlers: {
      GET: ({ request }) =>
        runApiJson(
          Effect.gen(function* () {
            const url = new URL(request.url)
            const filePath = url.searchParams.get('path')
            const hash = url.searchParams.get('hash') || undefined

            if (!filePath) {
              return yield* new BadRequestError({ message: 'Missing path parameter' })
            }

            const media = yield* MediaService
            return yield* media.probe(filePath, hash)
          }),
        ),
    },
  },
})
