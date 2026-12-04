import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Copy } from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
} from '../../components/ui'
import { createInvitation, type OrganizationInvitation, type OrganizationMember } from '../../api/client'

export function MembersStep({
  tenantId,
  members,
  invitations,
  pending,
  onContinue,
  onBack,
  onInvited,
}: {
  readonly tenantId: string
  readonly members: readonly OrganizationMember[]
  readonly invitations: readonly OrganizationInvitation[]
  readonly pending: boolean
  readonly onContinue: () => void
  readonly onBack: () => void
  readonly onInvited: () => void
}) {
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'admin' | 'member'>('member')
  const [token, setToken] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const inviteMutation = useMutation({
    mutationFn: () => createInvitation(tenantId, { email: email.trim(), role, expiresInDays: 7 }),
    onSuccess: (result) => {
      setToken(result.token)
      setEmail('')
      setError(null)
      onInvited()
    },
    onError: (cause: Error) => setError(cause.message),
  })

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Membros da organização</CardTitle>
          <CardDescription>
            Consulte quem já participa e convide novos membros. O convite usa o fluxo seguro existente, sem
            senha temporária.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {members.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhum membro além do responsável ainda.</p>
          ) : (
            <ul className="space-y-2">
              {members.map((member) => (
                <li
                  key={member.organizationMemberId}
                  className="flex items-center justify-between rounded-lg border p-3"
                >
                  <div>
                    <p className="text-sm font-medium">{member.userName}</p>
                    <p className="text-xs text-muted-foreground">{member.userEmail}</p>
                  </div>
                  <Badge variant="secondary">{member.role}</Badge>
                </li>
              ))}
            </ul>
          )}

          <form
            className="space-y-3 rounded-lg border p-3"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
                setError('Informe um e-mail válido para o convite.')
                return
              }
              setError(null)
              inviteMutation.mutate()
            }}
          >
            <div className="grid gap-3 sm:grid-cols-[1fr_140px_auto]">
              <Input
                aria-label="E-mail do convidado"
                type="email"
                placeholder="membro@empresa.com.br"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
              <select
                aria-label="Papel do convidado"
                className="h-10 rounded-lg border border-input bg-card px-3 text-sm"
                value={role}
                onChange={(event) => setRole(event.target.value as 'admin' | 'member')}
              >
                <option value="member">member</option>
                <option value="admin">admin</option>
              </select>
              <Button type="submit" variant="secondary" disabled={inviteMutation.isPending}>
                {inviteMutation.isPending ? 'Convidando…' : 'Convidar'}
              </Button>
            </div>
            {error ? (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            ) : null}
          </form>

          {token ? (
            <div className="rounded-lg border border-primary/30 bg-primary/5 p-3">
              <p className="text-sm">
                Convite criado. Entregue o token por um canal seguro; ele não será exibido novamente.
              </p>
              <div className="mt-2 flex items-center gap-2">
                <code className="flex-1 truncate rounded bg-card px-2 py-1 text-xs">{token}</code>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void navigator.clipboard.writeText(token)}
                >
                  <Copy className="size-4" /> Copiar
                </Button>
              </div>
            </div>
          ) : null}

          <div>
            <h3 className="mb-2 text-sm font-medium">Convites pendentes</h3>
            {invitations.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhum convite pendente.</p>
            ) : (
              <ul className="space-y-2">
                {invitations.map((invitation) => (
                  <li
                    key={invitation.organizationInvitationId}
                    className="flex items-center justify-between rounded-lg border p-3 text-sm"
                  >
                    <span>{invitation.email}</span>
                    <Badge variant="warning">{invitation.role}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={onBack}
              disabled={pending || inviteMutation.isPending}
            >
              Voltar
            </Button>
            <Button type="button" onClick={onContinue} disabled={pending || inviteMutation.isPending}>
              Revisar informações
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
