import { Text } from 'react-email'
import { z } from 'zod'
import { BaseLayout } from './base.layout'
import { EmailButton } from '../components/email-button'
import { EmailCard } from '../components/email-card'
import { EmailText } from '../components/email-text'

export const subscriptionActivatedSchema = z.object({
  organizationName: z.string().min(1),
  recipientName: z.string().min(1).nullable().optional(),
  planName: z.string().min(1),
  amountLabel: z.string().min(1).nullable().optional(),
  intervalLabel: z.string().min(1).nullable().optional(),
  trialEndLabel: z.string().min(1).nullable().optional(),
  actionUrl: z.string().url(),
  supportEmail: z.string().email().optional(),
})

export type SubscriptionActivatedData = z.infer<typeof subscriptionActivatedSchema>

export const PreviewProps: SubscriptionActivatedData = {
  organizationName: 'Empresa Exemplo Ltda',
  recipientName: 'Ana Souza',
  planName: 'Plano Pro',
  amountLabel: 'R$ 149,90',
  intervalLabel: 'por mês',
  trialEndLabel: null,
  actionUrl: 'https://verifier.comprova.test/',
  supportEmail: 'suporte@comprova.test',
}

export default function SubscriptionActivatedEmail({
  organizationName,
  recipientName,
  planName,
  amountLabel,
  intervalLabel,
  trialEndLabel,
  actionUrl,
  supportEmail,
}: SubscriptionActivatedData) {
  return (
    <BaseLayout
      preview={`Assinatura de ${organizationName} ativada`}
      title="Assinatura ativada"
      supportEmail={supportEmail}
    >
      <EmailText>
        {recipientName ? `Olá, ${recipientName}.` : 'Olá.'} A assinatura de{' '}
        <strong>{organizationName}</strong> foi confirmada e está ativa no Comprova.
      </EmailText>
      <EmailCard tone="info">
        <Text style={{ margin: '0 0 6px', fontSize: '13px', lineHeight: '1.6', color: '#1e3a8a' }}>
          <strong>Plano:</strong> {planName}
        </Text>
        {amountLabel ? (
          <Text style={{ margin: '0 0 6px', fontSize: '13px', lineHeight: '1.6', color: '#1e3a8a' }}>
            <strong>Valor:</strong> {amountLabel}
            {intervalLabel ? ` ${intervalLabel}` : ''}
          </Text>
        ) : null}
        {trialEndLabel ? (
          <Text style={{ margin: 0, fontSize: '13px', lineHeight: '1.6', color: '#1e3a8a' }}>
            <strong>Período de teste até:</strong> {trialEndLabel}
          </Text>
        ) : null}
      </EmailCard>
      <EmailText>
        O acesso operacional ao Verifier está liberado conforme as regras da organização. Você pode acompanhar
        consumo, faturas e dados da assinatura no painel.
      </EmailText>
      <EmailButton href={actionUrl}>Acessar o Verifier</EmailButton>
      <EmailText muted size="sm">
        A confirmação reflete o estado efetivo da assinatura no momento do envio. Alterações posteriores são
        comunicadas em mensagens próprias.
      </EmailText>
    </BaseLayout>
  )
}
