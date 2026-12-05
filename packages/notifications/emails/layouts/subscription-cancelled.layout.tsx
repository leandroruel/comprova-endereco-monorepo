import { z } from 'zod'
import { BaseLayout } from './base.layout'
import { EmailButton } from '../components/email-button'
import { EmailCard } from '../components/email-card'
import { EmailText } from '../components/email-text'

export const subscriptionCancelledSchema = z.object({
  organizationName: z.string().min(1),
  recipientName: z.string().min(1).nullable().optional(),
  planName: z.string().min(1).nullable().optional(),
  effectiveAtLabel: z.string().min(1).nullable().optional(),
  actionUrl: z.string().url(),
  supportEmail: z.string().email().optional(),
})

export type SubscriptionCancelledData = z.infer<typeof subscriptionCancelledSchema>

export const PreviewProps: SubscriptionCancelledData = {
  organizationName: 'Empresa Exemplo Ltda',
  recipientName: 'Ana Souza',
  planName: 'Plano Pro',
  effectiveAtLabel: '31/12/2026',
  actionUrl: 'https://verifier.comprova.test/',
  supportEmail: 'suporte@comprova.test',
}

export default function SubscriptionCancelledEmail({
  organizationName,
  recipientName,
  planName,
  effectiveAtLabel,
  actionUrl,
  supportEmail,
}: SubscriptionCancelledData) {
  return (
    <BaseLayout
      preview={`Assinatura de ${organizationName} cancelada`}
      title="Assinatura cancelada"
      supportEmail={supportEmail}
    >
      <EmailText>
        {recipientName ? `Olá, ${recipientName}.` : 'Olá.'} O cancelamento da assinatura de{' '}
        <strong>{organizationName}</strong> foi registrado.
      </EmailText>
      <EmailCard tone="neutral">
        {planName ? (
          <EmailText size="sm">
            <strong>Plano:</strong> {planName}
          </EmailText>
        ) : null}
        {effectiveAtLabel ? (
          <EmailText size="sm">
            <strong>Data efetiva do cancelamento:</strong> {effectiveAtLabel}
          </EmailText>
        ) : (
          <EmailText size="sm">
            A data efetiva será informada pelo provedor quando o encerramento do ciclo for concluído.
          </EmailText>
        )}
      </EmailCard>
      <EmailText>
        O cancelamento não implica bloqueio imediato: o acesso continua conforme o estado real da assinatura e
        as regras vigentes. Para reativar ou tirar dúvidas, acesse o Verifier ou fale com o suporte.
      </EmailText>
      <EmailButton href={actionUrl}>Acessar o Verifier</EmailButton>
    </BaseLayout>
  )
}

Object.assign(SubscriptionCancelledEmail, { PreviewProps })
