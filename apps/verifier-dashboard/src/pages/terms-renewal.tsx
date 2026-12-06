import { useCallback, useState } from 'react'
import { completeOnboarding } from '@/api/client'
import { Button, Card, CardContent, Spinner } from '@/components/ui'
import { RiErrorWarningLine as AlertCircle } from '@remixicon/react'

interface TermsRenewalPageProps {
  tenantId: string
  organizationName: string
  /** Versão aceita anteriormente pela organização (pode ser nula). */
  acceptedVersion: string | null
  /** Versão vigente informada pelo servidor. */
  currentVersion: string
  isOwner: boolean
  onAccepted: () => void | Promise<void>
}

/**
 * Renovação do aceite para organizações com onboarding concluído.
 *
 * A autorização operacional exige o aceite na versão vigente dos termos. Sem
 * esta tela, uma organização concluída que aceitou uma versão antiga ficaria
 * bloqueada nas rotas operacionais sem caminho de regularização pelo Verifier.
 * O backend continua sendo quem valida versão, aprovação e papel de owner.
 */
export function TermsRenewalPage({
  tenantId,
  organizationName,
  acceptedVersion,
  currentVersion,
  isOwner,
  onAccepted,
}: TermsRenewalPageProps) {
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleAccept = useCallback(async () => {
    setError(null)
    setSubmitting(true)
    try {
      await completeOnboarding(tenantId, currentVersion)
      await onAccepted()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao registrar o aceite')
    } finally {
      setSubmitting(false)
    }
  }, [tenantId, currentVersion, onAccepted])

  return (
    <div className="mx-auto max-w-lg py-10">
      <Card className="border-border/60 shadow-lg">
        <CardContent className="space-y-5 p-8">
          <div className="space-y-2">
            <h1 className="text-lg font-semibold">Nova versão dos termos de uso</h1>
            <p className="text-sm text-muted-foreground">
              A organização <span className="font-medium text-foreground">{organizationName}</span> aceitou a
              versão <span className="font-medium">{acceptedVersion ?? 'não registrada'}</span>, mas a versão
              vigente é a <span className="font-medium">{currentVersion}</span>. O aceite da versão vigente é
              necessário para voltar a usar as funcionalidades operacionais.
            </p>
          </div>

          {!isOwner && (
            <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
              Somente o owner da organização pode registrar o aceite. Fale com um owner para concluir a
              regularização.
            </p>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <Button onClick={handleAccept} disabled={!isOwner || submitting} className="w-full">
            {submitting ? <Spinner className="h-4 w-4" /> : `Aceitar os termos da versão ${currentVersion}`}
          </Button>
        </CardContent>
      </Card>
    </div>
  )
}
