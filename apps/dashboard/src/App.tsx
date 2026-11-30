import { useState, useEffect, useCallback } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { authClient, type SessionUser } from '@/api/auth'
import { AlertProvider } from '@/components/base/alert/alert-context'
import { ConsoleProvider } from '@/components/console/console-context'
import { Spinner } from '@/components/ui'
import { DashboardLayout } from '@/components/layout'
import Dashboard from '@/pages/Dashboard'
import { LoginPage } from '@/pages/Login'
import { PAGE_PATHS, PATH_TO_PAGE, resolveAuthorizedPage, type PageKey } from '@/lib/navigation'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, retry: 1 },
  },
})

export default function App() {
  return <AuthedApp />
}

function AuthedApp() {
  const [page, setPageState] = useState<PageKey>('home')
  const { data: session, isPending } = authClient.useSession()
  const user: SessionUser | undefined = session?.user

  const userRole = user?.role ?? null
  const isAuthenticated = session?.user != null

  // Sincroniza a página com a URL ao montar e ao navegar pelo histórico. O
  // perfil já está resolvido aqui: uma URL administrativa digitada por um
  // usuário comum é substituída por `/` antes de qualquer página admin renderizar.
  useEffect(() => {
    if (isPending || !isAuthenticated) return

    const syncPageWithPath = () => {
      const requestedPage = PATH_TO_PAGE[window.location.pathname] ?? 'home'
      const authorizedPage = resolveAuthorizedPage(requestedPage, userRole)
      setPageState(authorizedPage)
      if (authorizedPage !== requestedPage) {
        window.history.replaceState(null, '', PAGE_PATHS.home)
      }
    }

    syncPageWithPath()
    window.addEventListener('popstate', syncPageWithPath)
    return () => window.removeEventListener('popstate', syncPageWithPath)
  }, [isPending, isAuthenticated, userRole])

  // Atualiza a URL quando a página muda internamente, aplicando a mesma guarda
  // usada no acesso direto e no histórico do navegador.
  const setPage = useCallback(
    (nextPage: string) => {
      const pageKey = nextPage as PageKey
      if (!(pageKey in PAGE_PATHS)) return
      const authorizedPage = resolveAuthorizedPage(pageKey, userRole)
      setPageState(authorizedPage)
      if (authorizedPage !== pageKey) {
        window.history.replaceState(null, '', PAGE_PATHS.home)
        return
      }
      window.history.pushState(null, '', PAGE_PATHS[authorizedPage])
    },
    [userRole],
  )

  if (isPending) {
    return (
      <QueryClientProvider client={queryClient}>
        <div className="flex min-h-screen items-center justify-center bg-background">
          <Spinner />
        </div>
      </QueryClientProvider>
    )
  }

  if (!session?.user) {
    return (
      <QueryClientProvider client={queryClient}>
        <LoginPage onSuccess={() => void authClient.getSession()} />
      </QueryClientProvider>
    )
  }

  return (
    <AlertProvider>
      <ConsoleProvider>
        <QueryClientProvider client={queryClient}>
          <DashboardLayout
            activePage={page}
            onNavigate={setPage}
            userName={user?.name ?? undefined}
            userEmail={user?.email ?? undefined}
            userRole={user?.role ?? undefined}
            onLogout={() => {
              void authClient
                .signOut()
                .then(() => window.location.reload())
                .catch(() => window.location.reload())
            }}
          >
            <Dashboard page={page} user={user} onNavigate={setPage} />
          </DashboardLayout>
        </QueryClientProvider>
      </ConsoleProvider>
    </AlertProvider>
  )
}
