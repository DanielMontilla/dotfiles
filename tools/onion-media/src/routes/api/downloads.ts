import { createFileRoute } from '@tanstack/solid-router'
import { Effect } from 'effect'
import type { AddDownloadInput } from '~/lib/types'
import { BadRequestError } from '~/server/errors'
import { getDiskStats } from '~/server/library'
import { parseJsonBody, runApiJson } from '~/server/runtime'
import { LibraryService, QbtService } from '~/server/services'

export const Route = createFileRoute('/api/downloads')({
  server: {
    handlers: {
      GET: () =>
        runApiJson(
          Effect.gen(function* () {
            const qbt = yield* QbtService
            const library = yield* LibraryService
            const [downloads, disk] = yield* Effect.all(
              [qbt.listDownloads(), library.getDiskStats()] as const,
              { concurrency: 'unbounded' },
            )
            return { downloads, disk }
          }),
          { fallbackBody: () => ({ downloads: [], disk: getDiskStats() }) },
        ),
      POST: ({ request }) =>
        runApiJson(
          Effect.gen(function* () {
            const body = yield* parseJsonBody<Partial<AddDownloadInput>>(request)
            if (!body || typeof body.magnet !== 'string' || !body.magnet.trim()) {
              return yield* new BadRequestError({ message: 'Missing magnet link' })
            }
            const input: AddDownloadInput = {
              magnet: body.magnet,
              title: typeof body.title === 'string' && body.title.trim() ? body.title : 'Untitled',
              year: typeof body.year === 'string' ? body.year : undefined,
              type: body.type === 'series' ? 'series' : 'movie',
              season: typeof body.season === 'number' ? body.season : undefined,
              versionLabel: typeof body.versionLabel === 'string' ? body.versionLabel : undefined,
              paused: Boolean(body.paused),
            }
            const qbt = yield* QbtService
            return yield* qbt.addDownload(input)
          }),
        ),
    },
  },
})
