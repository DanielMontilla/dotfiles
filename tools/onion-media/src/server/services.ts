import fs from 'node:fs'
import { Context, Effect, Layer } from 'effect'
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
import { getCatalogDetail, searchCatalog } from './catalog'
import {
  BadRequestError,
  CatalogError,
  IndexerError,
  LibraryError,
  MediaError,
  QbtError,
} from './errors'
import { getReleases, searchOpenSubtitles } from './indexers'
import {
  deleteLibraryFile,
  getDiskStats,
  scanLibrary,
  validateMediaPath,
} from './library'
import {
  type StartHlsInput,
  type StartHlsResult,
  extractSubtitleVtt,
  fetchRemoteSubtitleVtt,
  getHlsFile,
  probeMedia,
  readLocalSubtitleVtt,
  saveRemoteSubtitle,
  startHlsSession,
} from './media'
import {
  addDownload,
  deleteTorrent,
  getTorrentByHash,
  getTorrentFiles,
  listDownloads,
  pauseTorrent,
  resumeTorrent,
  setFilePriorities,
  toggleSequential,
} from './qbt'

function toErrorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback
}

function mediaErrorFromCause(cause: unknown, fallback: string): MediaError {
  const message = toErrorMessage(cause, fallback)
  const status = message.startsWith('Access denied')
    ? 403
    : message.includes('ENOENT') || message.toLowerCase().includes('not found')
      ? 404
      : undefined
  return status !== undefined
    ? new MediaError({ message, status })
    : new MediaError({ message })
}

export interface HlsFileData {
  readonly filePath: string
  readonly contentType: string
  readonly isPlaylist: boolean
  readonly size: number
  readonly data?: Buffer
}

export class CatalogService extends Context.Service<
  CatalogService,
  {
    readonly search: (
      query: string,
      type: 'movie' | 'series' | 'all',
    ) => Effect.Effect<CatalogItem[], CatalogError>
    readonly detail: (
      type: MediaType,
      id: string,
    ) => Effect.Effect<CatalogDetail, CatalogError>
  }
>()('onion-media/server/CatalogService') {
  static readonly layer = Layer.succeed(
    CatalogService,
    CatalogService.of({
      search: Effect.fn('CatalogService.search')(function* (
        query: string,
        type: 'movie' | 'series' | 'all',
      ) {
        return yield* Effect.tryPromise({
          try: () => searchCatalog(query, type),
          catch: (cause) =>
            new CatalogError({
              message: toErrorMessage(cause, 'Search failed'),
            }),
        }).pipe(
          Effect.timeout('15 seconds'),
          Effect.catchTag('TimeoutError', () =>
            Effect.fail(
              new CatalogError({
                message: 'Catalog search timed out',
                status: 504,
              }),
            ),
          ),
        )
      }),

      detail: Effect.fn('CatalogService.detail')(function* (
        type: MediaType,
        id: string,
      ) {
        return yield* Effect.tryPromise({
          try: () => getCatalogDetail(type, id),
          catch: (cause) => {
            const message = toErrorMessage(cause, 'Failed to load metadata')
            return message.toLowerCase().includes('not found')
              ? new CatalogError({ message, status: 404 })
              : new CatalogError({ message })
          },
        }).pipe(
          Effect.timeout('15 seconds'),
          Effect.catchTag('TimeoutError', () =>
            Effect.fail(
              new CatalogError({
                message: 'Metadata lookup timed out',
                status: 504,
              }),
            ),
          ),
        )
      }),
    }),
  )
}

export class IndexerService extends Context.Service<
  IndexerService,
  {
    readonly getReleases: (
      type: MediaType,
      id: string,
    ) => Effect.Effect<{ releases: ReleaseItem[]; subSummary: SubtitleCounts }, IndexerError>
    readonly searchOpenSubtitles: (
      type: MediaType,
      id: string,
    ) => Effect.Effect<OpenSubResult[], IndexerError>
  }
>()('onion-media/server/IndexerService') {
  static readonly layer = Layer.succeed(
    IndexerService,
    IndexerService.of({
      getReleases: Effect.fn('IndexerService.getReleases')(function* (
        type: MediaType,
        id: string,
      ) {
        return yield* Effect.tryPromise({
          try: () => getReleases(type, id),
          catch: (cause) =>
            new IndexerError({
              message: toErrorMessage(cause, 'Failed to fetch releases'),
            }),
        }).pipe(
          Effect.timeout('20 seconds'),
          Effect.catchTag('TimeoutError', () =>
            Effect.fail(
              new IndexerError({
                message: 'Release search timed out',
                status: 504,
              }),
            ),
          ),
        )
      }),

      searchOpenSubtitles: Effect.fn('IndexerService.searchOpenSubtitles')(function* (
        type: MediaType,
        id: string,
      ) {
        return yield* Effect.tryPromise({
          try: () => searchOpenSubtitles(type, id),
          catch: (cause) =>
            new IndexerError({
              message: toErrorMessage(cause, 'Failed to search subtitles'),
            }),
        }).pipe(
          Effect.timeout('15 seconds'),
          Effect.catchTag('TimeoutError', () =>
            Effect.fail(
              new IndexerError({
                message: 'Subtitle search timed out',
                status: 504,
              }),
            ),
          ),
        )
      }),
    }),
  )
}

export class QbtService extends Context.Service<
  QbtService,
  {
    readonly listDownloads: () => Effect.Effect<DownloadItem[], QbtError>
    readonly addDownload: (
      input: AddDownloadInput,
    ) => Effect.Effect<AddDownloadResult, QbtError | BadRequestError>
    readonly getTorrentByHash: (hash: string) => Effect.Effect<DownloadItem | null, QbtError>
    readonly getTorrentFiles: (hash: string) => Effect.Effect<TorrentFileItem[], QbtError>
    readonly setFilePriorities: (
      hash: string,
      indices: number[],
      priority: number,
    ) => Effect.Effect<void, QbtError | BadRequestError>
    readonly pauseTorrent: (hash: string) => Effect.Effect<void, QbtError>
    readonly resumeTorrent: (hash: string) => Effect.Effect<void, QbtError>
    readonly deleteTorrent: (hash: string, deleteFiles: boolean) => Effect.Effect<void, QbtError>
    readonly toggleSequential: (hash: string) => Effect.Effect<void, QbtError>
  }
>()('onion-media/server/QbtService') {
  static readonly layer = Layer.succeed(
    QbtService,
    QbtService.of({
      listDownloads: Effect.fn('QbtService.listDownloads')(function* () {
        return yield* Effect.tryPromise({
          try: () => listDownloads(),
          catch: (cause) =>
            new QbtError({
              message: toErrorMessage(cause, 'Failed to list downloads'),
            }),
        }).pipe(
          Effect.timeout('15 seconds'),
          Effect.catchTag('TimeoutError', () =>
            Effect.fail(
              new QbtError({
                message: 'qBittorrent list request timed out',
                status: 504,
              }),
            ),
          ),
        )
      }),

      addDownload: Effect.fn('QbtService.addDownload')(function* (input: AddDownloadInput) {
        if (!input.magnet || !input.magnet.trim()) {
          return yield* new BadRequestError({ message: 'Missing magnet link' })
        }
        return yield* Effect.tryPromise({
          try: () => addDownload(input),
          catch: (cause) =>
            new QbtError({
              message: toErrorMessage(cause, 'Failed to add download'),
            }),
        }).pipe(
          Effect.timeout('15 seconds'),
          Effect.catchTag('TimeoutError', () =>
            Effect.fail(
              new QbtError({
                message: 'qBittorrent add request timed out',
                status: 504,
              }),
            ),
          ),
        )
      }),

      getTorrentByHash: Effect.fn('QbtService.getTorrentByHash')(function* (hash: string) {
        return yield* Effect.tryPromise({
          try: () => getTorrentByHash(hash),
          catch: (cause) =>
            new QbtError({
              message: toErrorMessage(cause, 'Failed to load torrent details'),
            }),
        }).pipe(
          Effect.timeout('12 seconds'),
          Effect.catchTag('TimeoutError', () =>
            Effect.fail(
              new QbtError({
                message: 'qBittorrent torrent lookup timed out',
                status: 504,
              }),
            ),
          ),
        )
      }),

      getTorrentFiles: Effect.fn('QbtService.getTorrentFiles')(function* (hash: string) {
        return yield* Effect.tryPromise({
          try: () => getTorrentFiles(hash),
          catch: (cause) =>
            new QbtError({
              message: toErrorMessage(cause, 'Failed to load torrent files'),
            }),
        }).pipe(
          Effect.timeout('12 seconds'),
          Effect.catchTag('TimeoutError', () =>
            Effect.fail(
              new QbtError({
                message: 'qBittorrent file list timed out',
                status: 504,
              }),
            ),
          ),
        )
      }),

      setFilePriorities: Effect.fn('QbtService.setFilePriorities')(function* (
        hash: string,
        indices: number[],
        priority: number,
      ) {
        if (indices.length === 0) {
          return yield* new BadRequestError({ message: 'Missing file indices' })
        }
        return yield* Effect.tryPromise({
          try: () => setFilePriorities(hash, indices, priority),
          catch: (cause) =>
            new QbtError({
              message: toErrorMessage(cause, 'Failed to set file priorities'),
            }),
        }).pipe(
          Effect.timeout('12 seconds'),
          Effect.catchTag('TimeoutError', () =>
            Effect.fail(
              new QbtError({
                message: 'qBittorrent file priority update timed out',
                status: 504,
              }),
            ),
          ),
        )
      }),

      pauseTorrent: Effect.fn('QbtService.pauseTorrent')(function* (hash: string) {
        return yield* Effect.tryPromise({
          try: () => pauseTorrent(hash),
          catch: (cause) =>
            new QbtError({
              message: toErrorMessage(cause, 'Failed to pause torrent'),
            }),
        }).pipe(
          Effect.timeout('12 seconds'),
          Effect.catchTag('TimeoutError', () =>
            Effect.fail(
              new QbtError({
                message: 'qBittorrent pause request timed out',
                status: 504,
              }),
            ),
          ),
        )
      }),

      resumeTorrent: Effect.fn('QbtService.resumeTorrent')(function* (hash: string) {
        return yield* Effect.tryPromise({
          try: () => resumeTorrent(hash),
          catch: (cause) =>
            new QbtError({
              message: toErrorMessage(cause, 'Failed to resume torrent'),
            }),
        }).pipe(
          Effect.timeout('12 seconds'),
          Effect.catchTag('TimeoutError', () =>
            Effect.fail(
              new QbtError({
                message: 'qBittorrent resume request timed out',
                status: 504,
              }),
            ),
          ),
        )
      }),

      deleteTorrent: Effect.fn('QbtService.deleteTorrent')(function* (
        hash: string,
        deleteFiles: boolean,
      ) {
        return yield* Effect.tryPromise({
          try: () => deleteTorrent(hash, deleteFiles),
          catch: (cause) =>
            new QbtError({
              message: toErrorMessage(cause, 'Failed to delete torrent'),
            }),
        }).pipe(
          Effect.timeout('12 seconds'),
          Effect.catchTag('TimeoutError', () =>
            Effect.fail(
              new QbtError({
                message: 'qBittorrent delete request timed out',
                status: 504,
              }),
            ),
          ),
        )
      }),

      toggleSequential: Effect.fn('QbtService.toggleSequential')(function* (hash: string) {
        return yield* Effect.tryPromise({
          try: () => toggleSequential(hash),
          catch: (cause) =>
            new QbtError({
              message: toErrorMessage(cause, 'Failed to toggle sequential download'),
            }),
        }).pipe(
          Effect.timeout('12 seconds'),
          Effect.catchTag('TimeoutError', () =>
            Effect.fail(
              new QbtError({
                message: 'qBittorrent sequential toggle timed out',
                status: 504,
              }),
            ),
          ),
        )
      }),
    }),
  )
}

export class LibraryService extends Context.Service<
  LibraryService,
  {
    readonly scan: () => Effect.Effect<LibraryEntry[], LibraryError>
    readonly deleteFile: (filePath: string) => Effect.Effect<void, LibraryError | BadRequestError>
    readonly getDiskStats: () => Effect.Effect<DiskStats, never>
    readonly validatePath: (
      filePath: string,
    ) => Effect.Effect<string, LibraryError | BadRequestError>
  }
>()('onion-media/server/LibraryService') {
  static readonly layer = Layer.succeed(
    LibraryService,
    LibraryService.of({
      scan: Effect.fn('LibraryService.scan')(function* () {
        return yield* Effect.try({
          try: () => scanLibrary(),
          catch: (cause) =>
            new LibraryError({
              message: toErrorMessage(cause, 'Failed to scan library'),
            }),
        })
      }),

      deleteFile: Effect.fn('LibraryService.deleteFile')(function* (filePath: string) {
        if (!filePath || !filePath.trim()) {
          return yield* new BadRequestError({ message: 'Missing file path' })
        }
        return yield* Effect.try({
          try: () => deleteLibraryFile(filePath),
          catch: (cause) => {
            const message = toErrorMessage(cause, 'Failed to delete file')
            return message.startsWith('Access denied')
              ? new LibraryError({ message, status: 403 })
              : new LibraryError({ message })
          },
        })
      }),

      getDiskStats: Effect.fn('LibraryService.getDiskStats')(function* () {
        return yield* Effect.sync(() => getDiskStats())
      }),

      validatePath: Effect.fn('LibraryService.validatePath')(function* (filePath: string) {
        if (!filePath || !filePath.trim()) {
          return yield* new BadRequestError({ message: 'Missing path parameter' })
        }
        return yield* Effect.try({
          try: () => validateMediaPath(filePath),
          catch: (cause) => {
            const message = toErrorMessage(cause, 'Access denied')
            return new LibraryError({
              message,
              status: message.startsWith('Access denied') ? 403 : 400,
            })
          },
        })
      }),
    }),
  )
}

export class MediaService extends Context.Service<
  MediaService,
  {
    readonly probe: (
      filePath: string,
      hash?: string,
    ) => Effect.Effect<MediaProbeInfo, MediaError | BadRequestError>
    readonly startHls: (
      input: StartHlsInput,
    ) => Effect.Effect<StartHlsResult, MediaError | BadRequestError>
    readonly readHlsFile: (
      sessionId: string,
      file: string,
    ) => Effect.Effect<HlsFileData, MediaError>
    readonly extractSubtitleVtt: (
      filePath: string,
      subIndex: number,
    ) => Effect.Effect<string, MediaError>
    readonly readSidecarVtt: (subPath: string) => Effect.Effect<string, MediaError>
    readonly fetchRemoteVtt: (remoteUrl: string) => Effect.Effect<string, MediaError>
    readonly saveRemoteSubtitle: (
      videoPath: string,
      remoteUrl: string,
      lang: string,
    ) => Effect.Effect<string, MediaError | BadRequestError>
  }
>()('onion-media/server/MediaService') {
  static readonly layer = Layer.succeed(
    MediaService,
    MediaService.of({
      probe: Effect.fn('MediaService.probe')(function* (filePath: string, hash?: string) {
        if (!filePath || !filePath.trim()) {
          return yield* new BadRequestError({ message: 'Missing path parameter' })
        }
        return yield* Effect.tryPromise({
          try: () => probeMedia(filePath, hash),
          catch: (cause) => mediaErrorFromCause(cause, 'Media probe failed'),
        }).pipe(
          Effect.timeout('20 seconds'),
          Effect.catchTag('TimeoutError', () =>
            Effect.fail(
              new MediaError({
                message: 'Media probe timed out',
                status: 504,
              }),
            ),
          ),
        )
      }),

      startHls: Effect.fn('MediaService.startHls')(function* (input: StartHlsInput) {
        if (!input.path || !input.path.trim()) {
          return yield* new BadRequestError({ message: 'Missing path' })
        }
        return yield* Effect.tryPromise({
          try: () => startHlsSession(input),
          catch: (cause) => mediaErrorFromCause(cause, 'Failed to start HLS session'),
        }).pipe(
          Effect.timeout('20 seconds'),
          Effect.catchTag('TimeoutError', () =>
            Effect.fail(
              new MediaError({
                message: 'HLS startup timed out',
                status: 504,
              }),
            ),
          ),
        )
      }),

      readHlsFile: Effect.fn('MediaService.readHlsFile')(function* (
        sessionId: string,
        file: string,
      ): Effect.fn.Return<HlsFileData, MediaError> {
        const hit = yield* Effect.sync(() => getHlsFile(sessionId, file))
        if (!hit) {
          return yield* new MediaError({
            message: 'HLS resource not found',
            status: 404,
          })
        }
        if (hit.isPlaylist) {
          const data = yield* Effect.try({
            try: () => fs.readFileSync(hit.filePath),
            catch: () =>
              new MediaError({
                message: 'HLS resource unavailable',
                status: 404,
              }),
          })
          return {
            filePath: hit.filePath,
            contentType: hit.contentType,
            isPlaylist: true,
            size: data.byteLength,
            data,
          }
        }
        const stat = yield* Effect.try({
          try: () => fs.statSync(hit.filePath),
          catch: () =>
            new MediaError({
              message: 'HLS resource unavailable',
              status: 404,
            }),
        })
        return {
          filePath: hit.filePath,
          contentType: hit.contentType,
          isPlaylist: false,
          size: stat.size,
        }
      }),

      extractSubtitleVtt: Effect.fn('MediaService.extractSubtitleVtt')(function* (
        filePath: string,
        subIndex: number,
      ) {
        return yield* Effect.tryPromise({
          try: () => extractSubtitleVtt(filePath, subIndex),
          catch: (cause) => mediaErrorFromCause(cause, 'Subtitle extraction failed'),
        }).pipe(
          Effect.timeout('35 seconds'),
          Effect.catchTag('TimeoutError', () =>
            Effect.fail(
              new MediaError({
                message: 'Subtitle extraction timed out',
                status: 504,
              }),
            ),
          ),
        )
      }),

      readSidecarVtt: Effect.fn('MediaService.readSidecarVtt')(function* (subPath: string) {
        return yield* Effect.tryPromise({
          try: () => readLocalSubtitleVtt(subPath),
          catch: (cause) => mediaErrorFromCause(cause, 'Failed to read local subtitle'),
        }).pipe(
          Effect.timeout('20 seconds'),
          Effect.catchTag('TimeoutError', () =>
            Effect.fail(
              new MediaError({
                message: 'Local subtitle load timed out',
                status: 504,
              }),
            ),
          ),
        )
      }),

      fetchRemoteVtt: Effect.fn('MediaService.fetchRemoteVtt')(function* (remoteUrl: string) {
        return yield* Effect.tryPromise({
          try: () => fetchRemoteSubtitleVtt(remoteUrl),
          catch: (cause) => mediaErrorFromCause(cause, 'Failed to fetch remote subtitle'),
        }).pipe(
          Effect.timeout('15 seconds'),
          Effect.catchTag('TimeoutError', () =>
            Effect.fail(
              new MediaError({
                message: 'Remote subtitle fetch timed out',
                status: 504,
              }),
            ),
          ),
        )
      }),

      saveRemoteSubtitle: Effect.fn('MediaService.saveRemoteSubtitle')(function* (
        videoPath: string,
        remoteUrl: string,
        lang: string,
      ) {
        if (!videoPath || !videoPath.trim() || !remoteUrl || !remoteUrl.trim()) {
          return yield* new BadRequestError({ message: 'Missing videoPath or remoteUrl' })
        }
        return yield* Effect.tryPromise({
          try: () => saveRemoteSubtitle(videoPath, remoteUrl, lang),
          catch: (cause) => mediaErrorFromCause(cause, 'Failed to save subtitle'),
        }).pipe(
          Effect.timeout('15 seconds'),
          Effect.catchTag('TimeoutError', () =>
            Effect.fail(
              new MediaError({
                message: 'Saving remote subtitle timed out',
                status: 504,
              }),
            ),
          ),
        )
      }),
    }),
  )
}
