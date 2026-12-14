import { Link, createFileRoute } from '@tanstack/solid-router'
import { Show } from 'solid-js'
import { VideoPlayer } from '~/components/VideoPlayer'
import type { MediaType } from '~/lib/types'

export interface WatchSearch {
  path: string
  hash?: string
  title?: string
  imdbId?: string
  type?: MediaType
}

export const Route = createFileRoute('/watch')({
  validateSearch: (search: Record<string, unknown>): WatchSearch => {
    const path = typeof search.path === 'string' ? search.path : ''
    const hash =
      typeof search.hash === 'string' && search.hash.trim()
        ? search.hash.trim()
        : undefined
    const title =
      typeof search.title === 'string' && search.title.trim()
        ? search.title.trim()
        : undefined
    const imdbId =
      typeof search.imdbId === 'string' && search.imdbId.trim()
        ? search.imdbId.trim()
        : undefined
    const type: MediaType | undefined =
      search.type === 'series'
        ? 'series'
        : search.type === 'movie'
          ? 'movie'
          : undefined

    return { path, hash, title, imdbId, type }
  },
  component: WatchPage,
})

function ArrowLeftIcon(props: { class?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class ?? 'h-4 w-4'}
    >
      <path d="m12 19-7-7 7-7" />
      <path d="M19 12H5" />
    </svg>
  )
}

function WatchPage() {
  const search = Route.useSearch()

  return (
    <div class="flex min-h-screen flex-col bg-black text-zinc-100">
      <Show
        when={search().path}
        fallback={
          <div class="flex flex-1 flex-col items-center justify-center p-6 text-center">
            <div class="max-w-sm rounded-xl border border-zinc-800 bg-zinc-950 p-6">
              <h1 class="text-base font-semibold text-zinc-100">
                No media selected
              </h1>
              <p class="mt-2 text-sm text-zinc-400">
                Provide a valid media path from your Library or active Downloads
                to start playback.
              </p>
              <div class="mt-5 flex items-center justify-center gap-2">
                <Link
                  to="/library"
                  class="rounded-lg bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition-colors hover:bg-white"
                >
                  Open Library
                </Link>
                <Link
                  to="/downloads"
                  class="rounded-lg border border-zinc-800 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-800"
                >
                  Open Downloads
                </Link>
              </div>
            </div>
          </div>
        }
      >
        {(mediaPath) => (
          <VideoPlayer
            path={mediaPath()}
            hash={search().hash}
            title={search().title}
            imdbId={search().imdbId}
            type={search().type}
            backLink={
              <Show
                when={search().hash}
                fallback={
                  <Link
                    to="/library"
                    class="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950/75 px-2.5 py-1.5 text-xs font-medium text-zinc-200 backdrop-blur-sm transition-colors hover:border-zinc-700 hover:bg-zinc-900 hover:text-white"
                  >
                    <ArrowLeftIcon class="h-3.5 w-3.5" />
                    <span>Library</span>
                  </Link>
                }
              >
                <Link
                  to="/downloads"
                  class="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950/75 px-2.5 py-1.5 text-xs font-medium text-zinc-200 backdrop-blur-sm transition-colors hover:border-zinc-700 hover:bg-zinc-900 hover:text-white"
                >
                  <ArrowLeftIcon class="h-3.5 w-3.5" />
                  <span>Downloads</span>
                </Link>
              </Show>
            }
          />
        )}
      </Show>
    </div>
  )
}
