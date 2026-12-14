import { createFileRoute } from '@tanstack/solid-router'
import { Effect } from 'effect'
import { BadRequestError } from '~/server/errors'
import { parseJsonBody, runApiJson } from '~/server/runtime'
import { QbtService } from '~/server/services'

interface TorrentActionBody {
  action?: 'pause' | 'resume' | 'delete' | 'sequential' | 'toggleSeq' | 'filePrio'
  deleteFiles?: boolean
  indices?: number[]
  priority?: number
}

export const Route = createFileRoute('/api/downloads/$hash')({
  server: {
    handlers: {
      GET: ({ params }) =>
        runApiJson(
          Effect.gen(function* () {
            const hash = decodeURIComponent(params.hash)
            const qbt = yield* QbtService
            const [torrent, files] = yield* Effect.all(
              [qbt.getTorrentByHash(hash), qbt.getTorrentFiles(hash)] as const,
              { concurrency: 'unbounded' },
            )
            return { torrent, files }
          }),
          { fallbackBody: { torrent: null, files: [] } },
        ),
      POST: ({ request, params }) =>
        runApiJson(
          Effect.gen(function* () {
            const hash = decodeURIComponent(params.hash)
            const body = yield* parseJsonBody<TorrentActionBody>(request)
            const qbt = yield* QbtService

            switch (body?.action) {
              case 'pause':
                yield* qbt.pauseTorrent(hash)
                break
              case 'resume':
                yield* qbt.resumeTorrent(hash)
                break
              case 'delete':
                yield* qbt.deleteTorrent(hash, Boolean(body.deleteFiles))
                break
              case 'sequential':
              case 'toggleSeq':
                yield* qbt.toggleSequential(hash)
                break
              case 'filePrio': {
                const indices = Array.isArray(body.indices)
                  ? body.indices.filter(
                      (n): n is number => typeof n === 'number' && Number.isFinite(n),
                    )
                  : []
                const priority = typeof body.priority === 'number' ? body.priority : 1
                if (indices.length === 0) {
                  return yield* new BadRequestError({ message: 'Missing file indices' })
                }
                yield* qbt.setFilePriorities(hash, indices, priority)
                break
              }
              default:
                return yield* new BadRequestError({ message: 'Invalid torrent action' })
            }

            return { ok: true }
          }),
        ),
    },
  },
})
