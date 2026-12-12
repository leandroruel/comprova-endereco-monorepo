import { useCallback, useState } from 'react'
import { useLazyLoadQuery } from 'react-relay'
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
  Badge,
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
  Button,
  Spinner,
} from '@/components/ui'
import { RiGroupLine as Users, RiKey2Line as FileKey, RiRefreshLine as RefreshCw } from '@remixicon/react'
import { Avatar } from '@/components/base/avatar/avatar'
import { DashboardQuery } from '@/relay/queries/DashboardQuery'
import type { DashboardQuery as DashboardQueryOperation } from '@/relay/__generated__/DashboardQuery.graphql'
import { RelayQueryBoundary } from '@/relay/relay-query-boundary'

interface ActiveOrganization {
  readonly tenantId: string
  readonly name: string
  readonly onboardingStatus: string
}

interface DashboardPageProps {
  user: { id: string; email: string; name: string; role: string }
  setRoute: (route: string) => void
  activeOrgId?: string | null
  activeOrganization?: ActiveOrganization
}

const LoadingState = () => (
  <div className="flex min-h-screen items-center justify-center bg-background">
    <Spinner className="mr-2" />
    <span>Carregando…</span>
  </div>
)

/**
 * Visão geral da organização ativa.
 *
 * A lista de organizações e a sessão vêm do bootstrap Relay em `App`; os dados
 * da organização, membros e credenciais são carregados por uma única query
 * GraphQL, evitando três requisições REST independentes.
 */
export function DashboardPage({ user, setRoute, activeOrgId, activeOrganization }: DashboardPageProps) {
  if (!activeOrgId || !activeOrganization) {
    return (
      <div className="max-w-md mx-auto">
        <Card>
          <CardContent className="text-center p-10">
            <p className="text-sm text-muted-foreground">
              Selecione uma organização no menu lateral para visualizar seus dados.
            </p>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <RelayQueryBoundary fallback={<LoadingState />}>
      <DashboardContent user={user} setRoute={setRoute} activeOrganization={activeOrganization} />
    </RelayQueryBoundary>
  )
}

function DashboardContent({
  user,
  setRoute,
  activeOrganization,
}: {
  user: { id: string; email: string; name: string; role: string }
  setRoute: (route: string) => void
  activeOrganization: ActiveOrganization
}) {
  const [fetchKey, setFetchKey] = useState(0)
  const data = useLazyLoadQuery<DashboardQueryOperation>(
    DashboardQuery,
    { tenantId: activeOrganization.tenantId },
    { fetchKey, fetchPolicy: 'store-and-network' },
  )

  const organization = data.organization
  const members = data.organizationMembers
  const m2mKeys = data.apiKeys.filter((key) => key.keyType === 'm2m')

  const handleRefresh = useCallback(() => {
    setFetchKey((key) => key + 1)
  }, [])

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">Visão geral da organização</h1>
          <p className="text-sm text-muted-foreground">
            Gerencie a organização {organization?.name ?? activeOrganization.name}
          </p>
        </div>
        <div className="flex gap-2">
          <Button onClick={handleRefresh} leadingIcon={RefreshCw}>
            Atualizar
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Status do onboarding</CardTitle>
            <CardDescription>Estado atual do cadastro da organização</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-sm text-muted-foreground">Status</span>
              <Badge
                variant={
                  activeOrganization.onboardingStatus === 'completed'
                    ? 'success'
                    : activeOrganization.onboardingStatus === 'pending'
                      ? 'warning'
                      : 'destructive'
                }
              >
                {activeOrganization.onboardingStatus === 'completed'
                  ? 'Concluído'
                  : activeOrganization.onboardingStatus === 'pending'
                    ? 'Pendente'
                    : 'Suspenso'}
              </Badge>
            </div>
            {organization?.termsVersion && (
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground">Versão dos termos</span>
                <span className="text-sm text-foreground">{organization.termsVersion}</span>
              </div>
            )}
            {organization?.termsAcceptedAt && (
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground">Aceito em</span>
                <span className="text-sm text-foreground">
                  {new Date(organization.termsAcceptedAt).toLocaleDateString('pt-BR')}
                </span>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Membros</CardTitle>
            <CardDescription>Usuários da organização</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-sm text-muted-foreground">Total</span>
              <span className="text-lg font-medium">{members.length}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm text-muted-foreground">Seu papel</span>
              <Badge variant="secondary">{members.find((m) => m.userId === user.id)?.role ?? '—'}</Badge>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Credenciais API</CardTitle>
            <CardDescription>Chaves de integração M2M ativas</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-sm text-muted-foreground">Ativas</span>
              <span className="text-lg font-medium">{m2mKeys.length}</span>
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Users className="h-4 w-4" /> Membros da organização
            </CardTitle>
            <CardDescription>Gerencie quem tem acesso à sua organização</CardDescription>
          </CardHeader>
          <CardContent>
            {members.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-4">Nenhum membro cadastrado</p>
            ) : (
              <Table aria-label="Membros da organização">
                <TableHeader>
                  <TableHead isRowHeader>Usuário</TableHead>
                  <TableHead>Papel</TableHead>
                  <TableHead>Desde</TableHead>
                </TableHeader>
                <TableBody>
                  {members.map((m) => (
                    <TableRow key={m.organizationMemberId}>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <Avatar
                            size="sm"
                            initials={m.userName.charAt(0).toUpperCase()}
                            aria-label={m.userName}
                          />
                          <span className="text-sm text-foreground">{m.userName}</span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant={m.role === 'owner' ? 'default' : 'secondary'}>{m.role}</Badge>
                      </TableCell>
                      <TableCell>
                        <span className="text-sm text-muted-foreground">
                          {new Date(m.joinedAt).toLocaleDateString('pt-BR')}
                        </span>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            <div className="mt-4">
              <Button variant="outline" size="sm" onClick={() => setRoute('members')} leadingIcon={Users}>
                Gerenciar membros
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FileKey className="h-4 w-4" /> Credenciais de API (M2M)
            </CardTitle>
            <CardDescription>Chaves para integração máquina-a-máquina com a API Comprova</CardDescription>
          </CardHeader>
          <CardContent>
            {m2mKeys.length === 0 ? (
              <div className="space-y-3 text-center py-6">
                <p className="text-sm text-muted-foreground">Nenhuma credencial de API criada</p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setRoute('integrations')}
                  leadingIcon={FileKey}
                >
                  Criar primeira credencial
                </Button>
              </div>
            ) : (
              <div className="space-y-2">
                {m2mKeys.map((key) => (
                  <div
                    key={key.apiKeyId}
                    className="flex items-center justify-between p-3 rounded-lg border border-border bg-card"
                  >
                    <div>
                      <span className="text-sm text-foreground font-medium truncate max-w-xs">
                        {key.keyPrefix}…
                      </span>
                      <p className="text-xs text-muted-foreground">
                        {key.keyType} &middot; {new Date(key.createdAt).toLocaleDateString('pt-BR')}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant="secondary" className="text-[10px] px-2 py-1">
                        {key.scopes.join(', ')}
                      </Badge>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
