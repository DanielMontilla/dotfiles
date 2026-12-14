import { Cause, Effect, Exit, Layer, ManagedRuntime, Option } from 'effect'
import { type AppApiError, BadRequestError } from './errors'
import {
  CatalogService,
  IndexerService,
  LibraryService,
  MediaService,
  QbtService,
} from './services'

export const AppLayer = Layer.mergeAll(
  CatalogService.layer,
  IndexerService.layer,
  QbtService.layer,
  LibraryService.layer,
  MediaService.layer,
)

export type AppServices = Layer.Success<typeof AppLayer>

export const appRuntime = ManagedRuntime.make(AppLayer)

export const parseJsonBody = <T>(request: Request): Effect.Effect<T, BadRequestError> =>
  Effect.tryPromise({
    try: () => request.json() as Promise<T>,
    catch: () => new BadRequestError({ message: 'Invalid JSON request body' }),
  })

function mapApiError(cause: Cause.Cause<AppApiError>): { status: number; message: string } {
  const errorOpt = Cause.findErrorOption(cause)
  if (Option.isSome(errorOpt)) {
    const err = errorOpt.value
    switch (err._tag) {
      case 'BadRequestError':
        return {
          status: err.status ?? 400,
          message: err.message,
        }
      case 'LibraryError':
        return {
          status: err.message.startsWith('Access denied') ? 403 : (err.status ?? 500),
          message: err.message,
        }
      case 'CatalogError':
      case 'IndexerError':
      case 'QbtError':
        return {
          status: err.status ?? 502,
          message: err.message,
        }
      case 'MediaError':
        return {
          status:
            err.status ??
            (err.message.startsWith('Access denied')
              ? 403
              : err.message.includes('ENOENT')
                ? 404
                : 500),
          message: err.message,
        }
    }
  }

  const squashed = Cause.squash(cause)
  const message =
    squashed instanceof Error && squashed.message
      ? squashed.message
      : typeof squashed === 'string' && squashed
        ? squashed
        : 'Internal server error'
  return { status: 500, message }
}

export async function runApiJson<A>(
  effect: Effect.Effect<A, AppApiError, AppServices>,
  init?: {
    status?: number
    fallbackBody?: Record<string, unknown> | (() => Record<string, unknown>)
  },
): Promise<Response> {
  const exit = await appRuntime.runPromiseExit(effect)
  if (Exit.isSuccess(exit)) {
    return Response.json(exit.value, { status: init?.status ?? 200 })
  }

  const { status, message } = mapApiError(exit.cause)
  const fallback =
    typeof init?.fallbackBody === 'function' ? init.fallbackBody() : (init?.fallbackBody ?? {})
  return Response.json({ ...fallback, ok: false, error: message }, { status })
}

export async function runApiResponse(
  effect: Effect.Effect<Response, AppApiError, AppServices>,
  init?: { plainTextError?: boolean },
): Promise<Response> {
  const exit = await appRuntime.runPromiseExit(effect)
  if (Exit.isSuccess(exit)) {
    return exit.value
  }

  const { status, message } = mapApiError(exit.cause)
  if (init?.plainTextError) {
    return new Response(message, { status })
  }
  return Response.json({ ok: false, error: message }, { status })
}
