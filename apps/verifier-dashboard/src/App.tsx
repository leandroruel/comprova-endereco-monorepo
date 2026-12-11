import { useState, useEffect, useCallback, useRef } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fetchQuery } from 'react-relay'
import { authClient } from '@/api/auth'
import { Layout } from '@/components/layout'
import { Button, Card, CardContent } from '@/components/ui'
import { LoginPage } from '@/pages/login'
import { OnboardingPage } from '@/pages/onboarding'
import { TermsRenewalPage } from '@/pages/terms-renewal'
import { DashboardPage } from '@/pages/dashboard'
import { MembersPage } from '@/pages/members'
import { IntegrationsPage } from '@/pages/integrations'
import { ValidationsPage } from '@/pages/validations'
import { ValidationDetailPage } from '@/pages/validation-detail'
import { WalletPage } from '@/pages/wallet'
import { HolderAccessPage } from '@/pages/HolderAccess'
import { InvitationAcceptancePage } from '@/pages/invitation'
import { consumeHolderTokenFromLocation, isHolderAccessPath } from '@/lib/holder-access-url'
import { consumeInvitationTokenFromLocation } from '@/lib/invitation-url'
import { DirectionProvider } from '@/components/foundations/direction/direction'
import { AppBootstrapQuery } from '@/relay/queries/AppBootstrapQuery'
import type { AppBootstrapQuery as AppBootstrapQueryOperation } from '@/relay/__generated__/AppBootstrapQuery.graphql'
import { RelayRequestError, relayEnvironment, resetRelayStore } from '@/relay/environment'

type Route =
  | 'login'
  | 'onboarding'
  | 'terms'
  | 'dashboard'
  | 'members'
  | 'integrations'
  | 'validations'
  | 'validation-detail'
  | 'wallet'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
    },
  },
})

/**
 * A rota pública do Holder é resolvida fora do shell autenticado do Verifier.
 * O token é capturado e removido da URL antes de qualquer renderização,
 * sem depender de login, sessão, organização ativa ou API key.
 */
const holderAccessRoute = typeof window !== 'undefined' && isHolderAccessPath(window.location.pathname)
const holderAccessToken = holderAccessRoute ? consumeHolderTokenFromLocation() : null

/**
 * Uma organização concluída cujo aceite ficou para trás em relação à versão
 * vigente dos termos precisa renovar o aceite antes de operar. Sem a versão
 * vigente conhecida, o roteamento não muda (evita bloqueio por configuração
 * incompleta ou falha temporária do endpoint).
 */
const needsTermsRenewal = (
  org: { onboardingStatus: string; termsVersion: string | null } | undefined,
  currentVersion: string | null,
): boolean =>
  currentVersion !== null &&
  org !== undefined &&
  org.onboardingStatus === 'completed' &&
  org.termsVersion !== currentVersion

export default function App() {
  return (
    <DirectionProvider locale="pt-BR">
      {holderAccessRoute ? (
        <QueryClientProvider client={queryClient}>
          <HolderAccessPage token={holderAccessToken} />
        </QueryClientProvider>
      ) : (
        <AuthedApp />
      )}
    </DirectionProvider>
  )
}

function AuthedApp() {
  const [route, setRoute] = useState<Route>('login')
  const [user, setUser] = useState<{
    id: string
    email: string
    name: string
    role: string
  } | null>(null)
  const [organizations, setOrganizations] = useState<
    Array<{
      tenantId: string
      name: string
      onboardingStatus: string
      termsVersion: string | null
      role: string | null
    }>
  >([])
  const [organizationsError, setOrganizationsError] = useState<Error | null>(null)
  /** Organização ativa explicitamente selecionada pelo usuário (não apenas a primeira da lista). */
  const [activeOrgId, setActiveOrgId] = useState<string | null>(null)
  const activeOrgIdRef = useRef(activeOrgId)
  activeOrgIdRef.current = activeOrgId
  const organizationsRef = useRef(organizations)
  organizationsRef.current = organizations
  /** Versão vigente dos termos informada pelo servidor (null = desconhecida). */
  const [currentTermsVersion, setCurrentTermsVersion] = useState<string | null>(null)
  const currentTermsVersionRef = useRef<string | null>(null)
  const [loading, setLoading] = useState(true)
  /** Token do e-mail capturado uma única vez; exige sessão antes do aceite. */
  const [invitationToken, setInvitationToken] = useState<string | null>(() =>
    consumeInvitationTokenFromLocation(),
  )
  /** Validação selecionada na listagem para o detalhe (PR #74). */
  const [selectedValidationId, setSelectedValidationId] = useState<string | null>(null)

  /** Offset de paginação de validações por organização, preservado ao voltar do detalhe. */
  const [validationsOffset, setValidationsOffset] = useState<Record<string, number>>({})

  const setValidationsOrgOffset = (orgId: string, offset: number) => {
    setValidationsOffset((prev) => ({ ...prev, [orgId]: offset }))
  }

  const getValidationsOffset = (orgId: string): number => {
    return validationsOffset[orgId] ?? 0
  }

  const resolveRoute = useCallback(async () => {
    setLoading(true)
    try {
      const data = await fetchQuery<AppBootstrapQueryOperation>(
        relayEnvironment,
        AppBootstrapQuery,
        {},
      ).toPromise()

      if (data?.me) {
        setUser(data.me)
        const list = data.organizations.map((org) => ({
          tenantId: org.id,
          name: org.name,
          onboardingStatus: org.onboardingStatus,
          termsVersion: org.termsVersion ?? null,
          role: org.role ?? null,
        }))
        setOrganizations(list)
        setOrganizationsError(null)

        // A versão vigente dos termos vem do servidor. Sem ela, o aceite
        // desatualizado não altera o roteamento.
        const version = data.termsVersion.version ?? null
        currentTermsVersionRef.current = version
        setCurrentTermsVersion(version)

        // O estado de onboarding é determinado pela organização ativa
        // selecionada, e não pelo primeiro item da lista. Se nenhuma
        // organização estiver selecionada, o usuário deve escolher uma no
        // seletor do Layout antes de prosseguir.
        const activeOrg = list.find((o) => o.tenantId === activeOrgIdRef.current)
        const hasOrg = list.length > 0
        const completed = activeOrg?.onboardingStatus === 'completed'

        if (!hasOrg) {
          setRoute('onboarding')
        } else if (!activeOrgIdRef.current) {
          // Tem organizações mas nenhuma selecionada: o usuário deve escolher
          // uma no seletor do Layout.
          setRoute('dashboard')
        } else if (!completed) {
          setRoute('onboarding')
        } else if (needsTermsRenewal(activeOrg, version)) {
          setRoute('terms')
        } else {
          setRoute('dashboard')
        }
      } else {
        setOrganizationsError(null)
        setRoute('login')
      }
    } catch (err) {
      if (err instanceof RelayRequestError && err.code === 'UNAUTHENTICATED') {
        setUser(null)
        setOrganizations([])
        setOrganizationsError(null)
        setRoute('login')
        return
      }
      setOrganizationsError(err instanceof Error ? err : new Error(String(err)))
      setRoute(route) // preserve current route on failure
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    resolveRoute()
  }, [resolveRoute])

  const handleAuthSuccess = useCallback(() => {
    resolveRoute()
  }, [resolveRoute])

  const handleInvitationAccepted = useCallback(
    async (tenantId: string) => {
      setInvitationToken(null)
      setActiveOrgId(tenantId)
      activeOrgIdRef.current = tenantId
      await resolveRoute()
    },
    [resolveRoute],
  )

  /** Adiciona uma organização recém-criada ao estado local e a define como ativa. */
  const handleOrganizationCreated = useCallback(
    (newOrg: {
      tenantId: string
      name: string
      onboardingStatus: string
      termsVersion: string | null
      role: string | null
    }) => {
      setOrganizations((prev) => {
        const exists = prev.some((o) => o.tenantId === newOrg.tenantId)
        if (exists) return prev
        return [...prev, newOrg]
      })
      setActiveOrgId(newOrg.tenantId)
    },
    [setActiveOrgId],
  )

  const handleLogout = useCallback(async () => {
    await authClient.signOut()
    // Limpa o cache de consultas compartilhado para que uma sessão subsequente
    // não renderize dados em cache do usuário anterior.
    queryClient.clear()
    resetRelayStore()
    setUser(null)
    setOrganizations([])
    setActiveOrgId(null)
    setSelectedValidationId(null)
    setRoute('login' as Route)
  }, [])

  /**
   * Troca de organização invalida o contexto da validação selecionada: a
   * autorização é por membership e o detalhe pertence à organização anterior.
   * O offset de paginação de cada organização é preservado individualmente; só
   * inicia em zero quando a organização ainda não tem um offset registrado.
   */
  const handleSetActiveOrgId = useCallback((id: string | null) => {
    setActiveOrgId(id)
    setSelectedValidationId(null)
    const organization = organizationsRef.current.find((org) => org.tenantId === id)
    if (organization && organization.onboardingStatus !== 'completed') {
      setRoute('onboarding')
      return
    }
    setRoute(needsTermsRenewal(organization, currentTermsVersionRef.current) ? 'terms' : 'dashboard')
  }, [])

  // Guard de navegação: uma organização pendente não acessa páginas
  // operacionais pelo menu, mesmo antes da conclusão comercial.
  const handleNavigate = useCallback((next: Route) => {
    const active = organizationsRef.current.find((org) => org.tenantId === activeOrgIdRef.current)
    if (active && active.onboardingStatus !== 'completed' && next !== 'onboarding') {
      setRoute('onboarding')
      return
    }
    if (needsTermsRenewal(active, currentTermsVersionRef.current) && next !== 'terms') {
      setRoute('terms')
      return
    }
    setRoute(next)
  }, [])

  const activeOrganization = organizations.find((org) => org.tenantId === activeOrgId)

  return (
    <QueryClientProvider client={queryClient}>
      {loading ? (
        <div className="flex min-h-screen items-center justify-center bg-background">
          <div className="flex items-center gap-2">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-current border-t-transparent" />
            <span className="text-sm text-muted-foreground">Carregando sessão…</span>
          </div>
        </div>
      ) : organizationsError ? (
        <div className="max-w-md mx-auto">
          <Card>
            <CardContent className="text-center p-10">
              <p className="text-sm text-destructive">
                {organizationsError instanceof Error
                  ? organizationsError.message
                  : 'Erro ao carregar organizações'}
              </p>
              <Button onClick={() => resolveRoute()}>Tentar novamente</Button>
            </CardContent>
          </Card>
        </div>
      ) : route === 'login' ? (
        <LoginPage onSuccess={handleAuthSuccess} />
      ) : !user ? (
        <LoginPage onSuccess={handleAuthSuccess} />
      ) : invitationToken !== null ? (
        <InvitationAcceptancePage
          token={invitationToken}
          userEmail={user.email}
          onAccepted={handleInvitationAccepted}
          onLogout={handleLogout}
        />
      ) : (
        <Layout
          user={user}
          onLogout={handleLogout}
          currentRoute={route === 'validation-detail' ? 'validations' : route}
          setRoute={handleNavigate}
          organizations={organizations}
          activeOrgId={activeOrgId}
          setActiveOrgId={handleSetActiveOrgId}
        >
          {route === 'onboarding' ? (
            <OnboardingPage
              user={user}
              organizations={organizations}
              activeOrgId={activeOrgId}
              onOrganizationCreated={handleOrganizationCreated}
              onComplete={resolveRoute}
            />
          ) : route === 'terms' && activeOrganization && currentTermsVersion ? (
            <TermsRenewalPage
              key={activeOrganization.tenantId}
              tenantId={activeOrganization.tenantId}
              organizationName={activeOrganization.name}
              acceptedVersion={activeOrganization.termsVersion}
              currentVersion={currentTermsVersion}
              isOwner={activeOrganization.role === 'owner'}
              onAccepted={resolveRoute}
            />
          ) : route === 'members' ? (
            <MembersPage user={user} activeOrgId={activeOrgId} />
          ) : route === 'integrations' ? (
            <IntegrationsPage tenantId={activeOrgId ?? ''} />
          ) : route === 'validations' ? (
            // key por organização: trocar de organização reinicia a paginação
            // (estado local não vaza entre organizações).
            <ValidationsPage
              key={activeOrgId ?? 'none'}
              activeOrgId={activeOrgId}
              offset={getValidationsOffset(activeOrgId ?? '')}
              setOffset={(offset) => setValidationsOrgOffset(activeOrgId ?? '', offset)}
              onSelectValidation={(validationId) => {
                setSelectedValidationId(validationId)
                setRoute('validation-detail')
              }}
            />
          ) : route === 'validation-detail' && selectedValidationId !== null ? (
            <ValidationDetailPage
              activeOrgId={activeOrgId}
              validationId={selectedValidationId}
              onBack={() => setRoute('validations')}
            />
          ) : route === 'wallet' ? (
            <WalletPage
              key={activeOrgId ?? 'wallet'}
              activeOrgId={activeOrgId}
              onSelectValidation={(validationId) => {
                setSelectedValidationId(validationId)
                setRoute('validation-detail')
              }}
            />
          ) : (
            <DashboardPage
              user={user}
              activeOrgId={activeOrgId}
              activeOrganization={activeOrganization}
              setRoute={(r: string) => setRoute(r as Route)}
            />
          )}
        </Layout>
      )}
    </QueryClientProvider>
  )
}
