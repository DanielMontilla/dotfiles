import { RegistryProvider } from '@effect/atom-solid'
import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRoute,
  useRouterState,
} from '@tanstack/solid-router'
import { Loading, Show } from 'solid-js'
import { Navbar } from '~/components/Navbar'
import appCss from '~/styles/app.css?url'

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'Onion Media' },
    ],
    links: [{ rel: 'stylesheet', href: appCss }],
  }),
  shellComponent: RootDocument,
  component: RootLayout,
})

function RootDocument(props: { children: any }) {
  return (
    <html lang="en" class="dark">
      <head>
        <HeadContent />
      </head>
      <body class="min-h-screen bg-zinc-950 text-zinc-100 antialiased selection:bg-zinc-700 selection:text-zinc-50">
        <Loading>{props.children}</Loading>
        <Scripts />
      </body>
    </html>
  )
}

function RootLayout() {
  const isWatchRoute = useRouterState({
    select: (state) => state.location.pathname.startsWith('/watch'),
  })

  return (
    <RegistryProvider defaultIdleTTL={60_000}>
      <Show
        when={!isWatchRoute()}
        fallback={
          <div class="min-h-screen bg-black text-zinc-100">
            <Outlet />
          </div>
        }
      >
        <div class="flex min-h-screen flex-col bg-zinc-950 text-zinc-100">
          <Navbar />
          <main class="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6">
            <Outlet />
          </main>
        </div>
      </Show>
    </RegistryProvider>
  )
}
