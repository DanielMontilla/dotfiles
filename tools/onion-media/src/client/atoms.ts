import { Cause, Effect, Option } from 'effect'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import type { AddDownloadInput, MediaType } from '~/lib/types'
import {
  ApiRequestError,
  OnionApi,
  type SaveRemoteSubInput,
  type TorrentActionInput,
} from '~/client/api'

/**
 * Shared Effect Atom runtime wired with the typed OnionApi Effect service.
 * Provides TanStack-Query-style SWR caching, idle TTL garbage collection,
 * shared polling, and reactivity-key cache invalidation on mutations.
 */
export const apiRuntime = Atom.runtime(OnionApi.layer)

export const REACTIVITY_KEYS = {
  downloads: 'downloads',
  library: 'library',
  torrent: (hash: string) => `torrent:${hash}`,
} as const

// ---------------------------------------------------------------------------
// Cached Query Atoms (SWR + Idle TTL + Keyed Families)
// ---------------------------------------------------------------------------

/** Key format: `${type}|${trimmedQuery}` where type is 'all' | 'movie' | 'series' */
export const searchAtom = Atom.family((key: string) => {
  const sep = key.indexOf('|')
  const rawType = sep === -1 ? 'all' : key.slice(0, sep)
  const type = (
    rawType === 'movie' || rawType === 'series' ? rawType : 'all'
  ) as 'all' | MediaType
  const query = sep === -1 ? key : key.slice(sep + 1)

  return apiRuntime
    .atom(
      Effect.gen(function* () {
        const api = yield* OnionApi
        return yield* api.search(query, type)
      }),
    )
    .pipe(
      Atom.setIdleTTL('5 minutes'),
      Atom.swr({
        staleTime: '2 minutes',
        revalidateOnMount: true,
        revalidateOnFocus: false,
      }),
    )
})

/** Key format: `${type}|${id}` */
export const metaAtom = Atom.family((key: string) => {
  const sep = key.indexOf('|')
  const type = (sep === -1 ? 'movie' : key.slice(0, sep)) as MediaType
  const id = sep === -1 ? key : key.slice(sep + 1)

  return apiRuntime
    .atom(
      Effect.gen(function* () {
        const api = yield* OnionApi
        return yield* api.getMeta(type, id)
      }),
    )
    .pipe(
      Atom.setIdleTTL('30 minutes'),
      Atom.swr({
        staleTime: '15 minutes',
        revalidateOnMount: false,
        revalidateOnFocus: false,
      }),
    )
})

/** Key format: `${type}|${targetId}` (movie: tt123, series: tt123:1:1) */
export const releasesAtom = Atom.family((key: string) => {
  const sep = key.indexOf('|')
  const type = (sep === -1 ? 'movie' : key.slice(0, sep)) as MediaType
  const targetId = sep === -1 ? key : key.slice(sep + 1)

  return apiRuntime
    .atom(
      Effect.gen(function* () {
        const api = yield* OnionApi
        return yield* api.getReleases(type, targetId)
      }),
    )
    .pipe(
      Atom.setIdleTTL('5 minutes'),
      Atom.swr({
        staleTime: '2 minutes',
        revalidateOnMount: true,
        revalidateOnFocus: false,
      }),
    )
})

/** Key format: `${type}|${id}` */
export const openSubsAtom = Atom.family((key: string) => {
  const sep = key.indexOf('|')
  const type = (sep === -1 ? 'movie' : key.slice(0, sep)) as MediaType
  const id = sep === -1 ? key : key.slice(sep + 1)

  return apiRuntime
    .atom(
      Effect.gen(function* () {
        const api = yield* OnionApi
        return yield* api.getSubtitles(type, id)
      }),
    )
    .pipe(
      Atom.setIdleTTL('15 minutes'),
      Atom.swr({
        staleTime: '10 minutes',
        revalidateOnMount: false,
        revalidateOnFocus: false,
      }),
    )
})

/** Base downloads atom shared across Navbar & DownloadsPage via Reactivity keys */
export const downloadsBaseAtom = apiRuntime
  .atom(
    Effect.gen(function* () {
      const api = yield* OnionApi
      return yield* api.getDownloads()
    }),
  )
  .pipe(
    Atom.withReactivity([REACTIVITY_KEYS.downloads]),
    Atom.setIdleTTL('30 seconds'),
  )

/** Live 2s auto-refreshing downloads atom (single shared network poll across components) */
export const downloadsAtom = downloadsBaseAtom.pipe(Atom.withRefresh('2 seconds'))

/** Torrent detail + file list cached per hash, invalidated on download mutations */
export const torrentDetailAtom = Atom.family((hash: string) =>
  apiRuntime
    .atom(
      Effect.gen(function* () {
        const api = yield* OnionApi
        return yield* api.getTorrentDetail(hash)
      }),
    )
    .pipe(
      Atom.withReactivity([
        REACTIVITY_KEYS.downloads,
        REACTIVITY_KEYS.torrent(hash),
      ]),
      Atom.setIdleTTL('1 minute'),
    ),
)

/** Live 2s polling wrapper for a single torrent (used in Watch player & Files modal) */
export const torrentDetailPollingAtom = Atom.family((hash: string) =>
  torrentDetailAtom(hash).pipe(Atom.withRefresh('2 seconds')),
)

/** Local media library atom with SWR + focus revalidation + reactivity invalidation */
export const libraryAtom = apiRuntime
  .atom(
    Effect.gen(function* () {
      const api = yield* OnionApi
      return yield* api.getLibrary()
    }),
  )
  .pipe(
    Atom.withReactivity([REACTIVITY_KEYS.library]),
    Atom.setIdleTTL('5 minutes'),
    Atom.swr({
      staleTime: '30 seconds',
      revalidateOnMount: true,
      revalidateOnFocus: true,
    }),
  )

/** Key format: `${path}|${hash}` */
export const mediaProbeAtom = Atom.family((key: string) => {
  const sep = key.lastIndexOf('|')
  const filePath = sep === -1 ? key : key.slice(0, sep)
  const hash = sep === -1 ? '' : key.slice(sep + 1)

  return apiRuntime
    .atom(
      Effect.gen(function* () {
        const api = yield* OnionApi
        return yield* api.probeMedia(filePath, hash || undefined)
      }),
    )
    .pipe(
      Atom.setIdleTTL('10 minutes'),
      Atom.swr({
        staleTime: '5 minutes',
        revalidateOnMount: false,
        revalidateOnFocus: false,
      }),
    )
})

// ---------------------------------------------------------------------------
// Effectful Mutation Atoms (with automatic reactivityKeys invalidation)
// ---------------------------------------------------------------------------

export const addDownloadAtom = apiRuntime.fn<AddDownloadInput>()(
  Effect.fn('atoms.addDownload')(function* (input: AddDownloadInput) {
    const api = yield* OnionApi
    return yield* api.addDownload(input)
  }),
  {
    reactivityKeys: [REACTIVITY_KEYS.downloads],
  },
)

export const torrentActionAtom = apiRuntime.fn<TorrentActionInput>()(
  Effect.fn('atoms.torrentAction')(function* (input: TorrentActionInput) {
    const api = yield* OnionApi
    return yield* api.torrentAction(input)
  }),
  {
    reactivityKeys: [REACTIVITY_KEYS.downloads, REACTIVITY_KEYS.library],
  },
)

export const deleteLibraryFileAtom = apiRuntime.fn<string>()(
  Effect.fn('atoms.deleteLibraryFile')(function* (filePath: string) {
    const api = yield* OnionApi
    return yield* api.deleteLibraryFile(filePath)
  }),
  {
    reactivityKeys: [REACTIVITY_KEYS.library],
  },
)

export const saveRemoteSubAtom = apiRuntime.fn<SaveRemoteSubInput>()(
  Effect.fn('atoms.saveRemoteSub')(function* (input: SaveRemoteSubInput) {
    const api = yield* OnionApi
    return yield* api.saveRemoteSub(input)
  }),
  {
    reactivityKeys: [REACTIVITY_KEYS.library],
  },
)

// ---------------------------------------------------------------------------
// Ergonomic AsyncResult Helpers for Solid Components
// ---------------------------------------------------------------------------

export function resultData<A, E>(
  result: AsyncResult.AsyncResult<A, E>,
): A | undefined {
  const opt = AsyncResult.value(result)
  return Option.isSome(opt) ? opt.value : undefined
}

export function resultError<A, E>(
  result: AsyncResult.AsyncResult<A, E>,
): string | null {
  if (!AsyncResult.isFailure(result)) return null
  const errOpt = AsyncResult.error(result)
  if (Option.isSome(errOpt)) {
    const e = errOpt.value
    if (e instanceof ApiRequestError) return e.message
    if (e instanceof Error) return e.message
    if (typeof e === 'string') return e
  }
  const squashed = Cause.squash(result.cause)
  if (squashed instanceof Error) return squashed.message
  return Cause.pretty(result.cause)
}

export function resultIsInitialLoading<A, E>(
  result: AsyncResult.AsyncResult<A, E>,
): boolean {
  return AsyncResult.isInitial(result)
}

export function resultIsFetching<A, E>(
  result: AsyncResult.AsyncResult<A, E>,
): boolean {
  return AsyncResult.isInitial(result) || AsyncResult.isWaiting(result)
}
