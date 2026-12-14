import { useAtomValue } from '@effect/atom-solid'
import { Link, useRouterState } from '@tanstack/solid-router'
import { Show, createMemo } from 'solid-js'
import { downloadsAtom, resultData } from '~/client/atoms'
import {
  DownloadIcon,
  FolderIcon,
  HardDriveIcon,
  SearchIcon,
} from '~/components/Icons'
import { Tooltip } from '~/components/ui/Tooltip'
import type { DiskStats, DownloadItem } from '~/lib/types'
import { cn, formatBytes } from '~/lib/utils'

function isActiveDownload(item: DownloadItem): boolean {
  return (
    item.status === 'downloading' ||
    item.status === 'metadata' ||
    item.status === 'checking' ||
    item.status === 'stalled'
  )
}

export function Navbar() {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  })

  const downloadsRes = useAtomValue(() => downloadsAtom)

  const activeCount = createMemo(() => {
    const list = resultData(downloadsRes())?.downloads ?? []
    return list.filter(isActiveDownload).length
  })

  const diskStats = createMemo<DiskStats | null>(() => {
    const disk = resultData(downloadsRes())?.disk ?? null
    return disk && Number.isFinite(disk.freeBytes) ? disk : null
  })

  const navLinkClass = (active: boolean) =>
    cn(
      'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-medium transition-all duration-150 active:scale-[0.98]',
      active
        ? 'bg-zinc-800/90 text-zinc-100 shadow-xs'
        : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100',
    )

  return (
    <header class="app-navbar-vt sticky top-0 z-40 h-14 border-b border-zinc-800/80 bg-zinc-950/90 backdrop-blur">
      <div class="mx-auto flex h-full w-full max-w-7xl items-center justify-between gap-4 px-4 sm:px-6">
        <div class="flex items-center gap-5 sm:gap-7">
          <Link
            to="/"
            class="flex items-center gap-2 text-zinc-100 hover:text-white transition-colors"
          >
            <span class="inline-flex size-7 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-100">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
                class="size-4"
              >
                <circle cx="12" cy="13" r="8" />
                <circle cx="12" cy="13" r="4.5" />
                <circle cx="12" cy="13" r="1.5" />
                <path d="M12 5V2" />
              </svg>
            </span>
            <span class="text-sm font-semibold tracking-tight">onion</span>
          </Link>

          <nav aria-label="Main navigation" class="flex items-center gap-1">
            <Link to="/" class={navLinkClass(pathname() === '/')}>
              <SearchIcon class="size-3.5" />
              <span>Search</span>
            </Link>
            <Link
              to="/downloads"
              class={navLinkClass(pathname().startsWith('/downloads'))}
            >
              <DownloadIcon class="size-3.5" />
              <span>Downloads</span>
              <Show when={activeCount() > 0}>
                <span class="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-emerald-500/20 px-1.5 text-[10px] font-semibold text-emerald-300 border border-emerald-500/30 tabular-nums">
                  {activeCount()}
                </span>
              </Show>
            </Link>
            <Link
              to="/library"
              class={navLinkClass(pathname().startsWith('/library'))}
            >
              <FolderIcon class="size-3.5" />
              <span>Library</span>
            </Link>
          </nav>
        </div>

        <Show when={diskStats()}>
          {(disk) => (
            <Tooltip
              placement="bottom"
              content={`${formatBytes(disk().usedBytes)} used of ${formatBytes(disk().totalBytes)} on /mnt/media`}
            >
              <div class="hidden sm:flex items-center gap-1.5 rounded-md border border-zinc-800/80 bg-zinc-900/50 px-2.5 py-1 text-xs text-zinc-400 tabular-nums transition-colors hover:border-zinc-700 hover:text-zinc-300">
                <HardDriveIcon class="size-3.5 text-zinc-500" />
                <span>{formatBytes(disk().freeBytes)} free</span>
              </div>
            </Tooltip>
          )}
        </Show>
      </div>
    </header>
  )
}
