import { useState } from 'react'
import { RiErrorWarningLine as AlertCircle } from '@remixicon/react'
import { acceptInvitation } from '@/api/client'
import { Button, Card, CardContent, Spinner } from '@/components/ui'

interface InvitationAcceptancePageProps {
  readonly token: string
  readonly userEmail: string
  readonly onAccepted: (tenantId: string) => Promise<void>
  readonly onLogout: () => Promise<void>
}

/** Aceite autenticado do convite recebido por e-mail. */
export function InvitationAcceptancePage({
  token,
  userEmail,
  onAccepted,
  onLogout,
}: InvitationAcceptancePageProps) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleAccept = async () => {
    setLoading(true)
    setError(null)
    try {
      const member = await acceptInvitation(token)
      await onAccepted(member.tenantId)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível aceitar o convite')
      setLoading(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <Card className="w-full max-w-md border-border/60 shadow-lg">
        <CardContent className="space-y-5 p-8">
          <div className="text-center">
            <span className="text-2xl font-bold tracking-tight">comprova</span>
            <span className="ml-1 text-sm text-muted-foreground">.endereco</span>
            <h1 className="mt-6 text-xl font-semibold">Convite para organização</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              Você está autenticado como <strong>{userEmail}</strong>. O convite só pode ser aceito pela conta
              para a qual foi emitido.
            </p>
          </div>

          {error ? (
            <p className="flex items-center gap-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
              <AlertCircle className="h-4 w-4" /> {error}
            </p>
          ) : null}

          <Button className="w-full" disabled={loading} onClick={handleAccept}>
            {loading ? <Spinner className="mr-2 h-4 w-4" /> : null}
            Aceitar convite
          </Button>
          <Button className="w-full" variant="ghost" disabled={loading} onClick={onLogout}>
            Entrar com outra conta
          </Button>
        </CardContent>
      </Card>
    </div>
  )
}
