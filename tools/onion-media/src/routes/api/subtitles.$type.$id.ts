import { createFileRoute } from '@tanstack/solid-router'
import { Effect } from 'effect'
import type { MediaType } from '~/lib/types'
import { BadRequestError } from '~/server/errors'
import { runApiJson } from '~/server/runtime'
import { IndexerService } from '~/server/services'

export const Route = createFileRoute('/api/subtitles/$type/$id')({
  server: {
    handlers: {
      GET: ({ params }) =>
        runApiJson(
          Effect.gen(function* () {
            const rawType = params.type
            if (rawType !== 'movie' && rawType !== 'series') {
              return yield* new BadRequestError({ message: 'Invalid media type' })
            }
            const type: MediaType = rawType
            const id = decodeURIComponent(params.id)
            const indexers = yield* IndexerService
            const subtitles = yield* indexers.searchOpenSubtitles(type, id)
            return { subtitles }
          }),
          { fallbackBody: { subtitles: [] } },
        ),
    },
  },
})
