import { createFileRoute } from '@tanstack/solid-router'
import { Effect } from 'effect'
import { BadRequestError } from '~/server/errors'
import { getDiskStats } from '~/server/library'
import { parseJsonBody, runApiJson } from '~/server/runtime'
import { LibraryService } from '~/server/services'

export const Route = createFileRoute('/api/library')({
  server: {
    handlers: {
      GET: () =>
        runApiJson(
          Effect.gen(function* () {
            const library = yield* LibraryService
            const entries = yield* library.scan()
            const disk = yield* library.getDiskStats()
            return { entries, disk }
          }),
          { fallbackBody: () => ({ entries: [], disk: getDiskStats() }) },
        ),
      DELETE: ({ request }) =>
        runApiJson(
          Effect.gen(function* () {
            const url = new URL(request.url)
            let filePath = url.searchParams.get('path')

            if (!filePath) {
              const body = yield* parseJsonBody<{ path?: string }>(request).pipe(
                Effect.catchTag('BadRequestError', () => Effect.succeed({} as { path?: string })),
              )
              filePath = typeof body?.path === 'string' ? body.path : null
            }

            if (!filePath || !filePath.trim()) {
              return yield* new BadRequestError({ message: 'Missing file path' })
            }

            const library = yield* LibraryService
            yield* library.deleteFile(filePath)
            return { ok: true }
          }),
        ),
    },
  },
})
