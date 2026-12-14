import { Context, Effect, Layer, Schema } from 'effect'
import type {
  AddDownloadInput,
  AddDownloadResult,
  CatalogDetail,
  CatalogItem,
  DiskStats,
  DownloadItem,
  LibraryEntry,
  MediaProbeInfo,
  MediaType,
  OpenSubResult,
  ReleaseItem,
  SubtitleCounts,
  TorrentFileItem,
} from '~/lib/types'

export class ApiRequestError extends Schema.TaggedError<ApiRequestError>()(
  'ApiRequestError',
  {
    url: Schema.String,
    status: Schema.Number,
    message: Schema.String,
  },
) {}

export interface DownloadsResponse {
  downloads: DownloadItem[]
  disk: DiskStats | null
}

export interface TorrentDetailResponse {
  torrent: DownloadItem | null
  files: TorrentFileItem[]
}

export interface ReleasesResponse {
  releases: ReleaseItem[]
  subSummary: SubtitleCounts
}

export interface LibraryResponse {
  entries: LibraryEntry[]
  disk: DiskStats | null
}

export interface HlsStartInput {
  path: string
  audioIndex?: number
  startTime?: number
  replaceSessionId?: string
}

export interface HlsStartResponse {
  sessionId: string
  playlistUrl: string
  startTime: number
  duration: number
}

export interface TorrentActionInput {
  hash: string
  action: 'pause' | 'resume' | 'delete' | 'sequential' | 'toggleSeq' | 'filePrio'
  deleteFiles?: boolean
  indices?: number[]
  priority?: number
  enabled?: boolean
}

export interface SaveRemoteSubInput {
  videoPath: string
  remoteUrl: string
  lang: string
}

const fetchJsonEffect = Effect.fn('OnionApi.fetchJson')(function* <T>(
  url: string,
  init?: RequestInit,
): Effect.fn.Return<T, ApiRequestError> {
  // Never fire relative client fetches during SSR; Effect Atoms stay Initial until hydration.
  if (typeof window === 'undefined') {
    return yield* Effect.never
  }

  const response = yield* Effect.tryPromise({
    try: (signal) =>
      fetch(url, {
        ...init,
        signal,
      }),
    catch: (cause) =>
      new ApiRequestError({
        url,
        status: 0,
        message:
          cause instanceof Error ? cause.message : 'Network request failed',
      }),
  })

  const payload = yield* Effect.tryPromise({
    try: () => response.json() as Promise<any>,
    catch: () =>
      new ApiRequestError({
        url,
        status: response.status,
        message: `Invalid JSON response (HTTP ${response.status})`,
      }),
  })

  if (!response.ok) {
    return yield* new ApiRequestError({
      url,
      status: response.status,
      message:
        (typeof payload?.error === 'string' && payload.error) ||
        (typeof payload?.message === 'string' && payload.message) ||
        `Request failed (HTTP ${response.status})`,
    })
  }

  return payload as T
})

export class OnionApi extends Context.Service<
  OnionApi,
  {
    readonly search: (
      query: string,
      type: 'all' | MediaType,
    ) => Effect.Effect<CatalogItem[], ApiRequestError>
    readonly getMeta: (
      type: MediaType,
      id: string,
    ) => Effect.Effect<CatalogDetail, ApiRequestError>
    readonly getReleases: (
      type: MediaType,
      targetId: string,
    ) => Effect.Effect<ReleasesResponse, ApiRequestError>
    readonly getSubtitles: (
      type: MediaType,
      id: string,
    ) => Effect.Effect<OpenSubResult[], ApiRequestError>
    readonly getDownloads: () => Effect.Effect<DownloadsResponse, ApiRequestError>
    readonly addDownload: (
      input: AddDownloadInput,
    ) => Effect.Effect<AddDownloadResult, ApiRequestError>
    readonly getTorrentDetail: (
      hash: string,
    ) => Effect.Effect<TorrentDetailResponse, ApiRequestError>
    readonly torrentAction: (
      input: TorrentActionInput,
    ) => Effect.Effect<{ ok: boolean }, ApiRequestError>
    readonly getLibrary: () => Effect.Effect<LibraryResponse, ApiRequestError>
    readonly deleteLibraryFile: (
      filePath: string,
    ) => Effect.Effect<{ ok: boolean }, ApiRequestError>
    readonly probeMedia: (
      filePath: string,
      hash?: string,
    ) => Effect.Effect<MediaProbeInfo, ApiRequestError>
    readonly startHls: (
      input: HlsStartInput,
    ) => Effect.Effect<HlsStartResponse, ApiRequestError>
    readonly saveRemoteSub: (
      input: SaveRemoteSubInput,
    ) => Effect.Effect<{ ok: boolean; savedPath: string }, ApiRequestError>
  }
>()('onion-media/client/OnionApi') {
  static readonly layer = Layer.succeed(
    OnionApi,
    OnionApi.of({
      search: Effect.fn('OnionApi.search')(function* (
        query: string,
        type: 'all' | MediaType,
      ) {
        const params = new URLSearchParams()
        if (query.trim()) params.set('q', query.trim())
        if (type !== 'all') params.set('type', type)
        const qs = params.toString()
        const data = yield* fetchJsonEffect<any>(
          `/api/search${qs ? `?${qs}` : ''}`,
        )
        return Array.isArray(data) ? data : (data?.items ?? data?.results ?? [])
      }),

      getMeta: Effect.fn('OnionApi.getMeta')(function* (
        type: MediaType,
        id: string,
      ) {
        const data = yield* fetchJsonEffect<any>(
          `/api/meta/${encodeURIComponent(type)}/${encodeURIComponent(id)}`,
        )
        return (data?.detail ?? data?.item ?? data?.meta ?? data) as CatalogDetail
      }),

      getReleases: Effect.fn('OnionApi.getReleases')(function* (
        type: MediaType,
        targetId: string,
      ) {
        const data = yield* fetchJsonEffect<any>(
          `/api/releases/${encodeURIComponent(type)}/${encodeURIComponent(targetId)}`,
        )
        const releases: ReleaseItem[] = Array.isArray(data)
          ? data
          : (data?.releases ?? data?.items ?? [])
        const subSummary: SubtitleCounts = data?.subSummary ?? {
          esLat: 0,
          es: 0,
          en: 0,
        }
        return { releases, subSummary }
      }),

      getSubtitles: Effect.fn('OnionApi.getSubtitles')(function* (
        type: MediaType,
        id: string,
      ) {
        const data = yield* fetchJsonEffect<any>(
          `/api/subtitles/${encodeURIComponent(type)}/${encodeURIComponent(id)}`,
        )
        return Array.isArray(data) ? data : (data?.subtitles ?? [])
      }),

      getDownloads: Effect.fn('OnionApi.getDownloads')(function* () {
        const data = yield* fetchJsonEffect<any>('/api/downloads')
        const downloads: DownloadItem[] = Array.isArray(data)
          ? data
          : (data?.downloads ?? data?.items ?? [])
        return {
          downloads,
          disk: (data?.disk as DiskStats | undefined) ?? null,
        }
      }),

      addDownload: Effect.fn('OnionApi.addDownload')(function* (
        input: AddDownloadInput,
      ) {
        const data = yield* fetchJsonEffect<AddDownloadResult>('/api/downloads', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        })
        if (data?.ok === false) {
          return yield* new ApiRequestError({
            url: '/api/downloads',
            status: 400,
            message: data.message || 'Failed to add torrent',
          })
        }
        return data
      }),

      getTorrentDetail: Effect.fn('OnionApi.getTorrentDetail')(function* (
        hash: string,
      ) {
        const data = yield* fetchJsonEffect<any>(
          `/api/downloads/${encodeURIComponent(hash)}`,
        )
        return {
          torrent: (data?.torrent as DownloadItem | null | undefined) ?? null,
          files: Array.isArray(data)
            ? (data as TorrentFileItem[])
            : ((data?.files as TorrentFileItem[] | undefined) ?? []),
        }
      }),

      torrentAction: Effect.fn('OnionApi.torrentAction')(function* (
        input: TorrentActionInput,
      ) {
        const { hash, ...body } = input
        return yield* fetchJsonEffect<{ ok: boolean }>(
          `/api/downloads/${encodeURIComponent(hash)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          },
        )
      }),

      getLibrary: Effect.fn('OnionApi.getLibrary')(function* () {
        const data = yield* fetchJsonEffect<any>('/api/library')
        return {
          entries: Array.isArray(data)
            ? (data as LibraryEntry[])
            : ((data?.entries ?? data?.items ?? []) as LibraryEntry[]),
          disk: (data?.disk as DiskStats | undefined) ?? null,
        }
      }),

      deleteLibraryFile: Effect.fn('OnionApi.deleteLibraryFile')(function* (
        filePath: string,
      ) {
        return yield* fetchJsonEffect<{ ok: boolean }>(
          `/api/library?path=${encodeURIComponent(filePath)}`,
          {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: filePath }),
          },
        )
      }),

      probeMedia: Effect.fn('OnionApi.probeMedia')(function* (
        filePath: string,
        hash?: string,
      ) {
        const params = new URLSearchParams({ path: filePath })
        if (hash) params.set('hash', hash)
        return yield* fetchJsonEffect<MediaProbeInfo>(
          `/api/media/probe?${params.toString()}`,
        )
      }),

      startHls: Effect.fn('OnionApi.startHls')(function* (
        input: HlsStartInput,
      ) {
        return yield* fetchJsonEffect<HlsStartResponse>('/api/media/hls/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        })
      }),

      saveRemoteSub: Effect.fn('OnionApi.saveRemoteSub')(function* (
        input: SaveRemoteSubInput,
      ) {
        return yield* fetchJsonEffect<{ ok: boolean; savedPath: string }>(
          '/api/media/sub',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(input),
          },
        )
      }),
    }),
  )
}
