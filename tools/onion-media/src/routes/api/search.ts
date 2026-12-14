import { createFileRoute } from '@tanstack/solid-router'
import { Effect } from 'effect'
import { runApiJson } from '~/server/runtime'
import { CatalogService } from '~/server/services'

export const Route = createFileRoute('/api/search')({
  server: {
    handlers: {
      GET: ({ request }) =>
        runApiJson(
          Effect.gen(function* () {
            const url = new URL(request.url)
            const q = url.searchParams.get('q') ?? ''
            const rawType = url.searchParams.get('type') ?? 'all'
            const type: 'movie' | 'series' | 'all' =
              rawType === 'movie' || rawType === 'series' ? rawType : 'all'

            const catalog = yield* CatalogService
            const items = yield* catalog.search(q, type)
            return { items }
          }),
          { fallbackBody: { items: [] } },
        ),
    },
  },
})
