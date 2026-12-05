import { z } from 'zod'
import { BaseLayout } from './base.layout'
import { EmailButton } from '../components/email-button'
import { EmailCard } from '../components/email-card'
import { EmailText } from '../components/email-text'

export const paymentActionRequiredSchema = z.object({
  organizationName: z.string().min(1),
  recipientName: z.string().min(1).nullable().optional(),
  actionUrl: z.string().url(),
  supportEmail: z.string().email().optional(),
})

export type PaymentActionRequiredData = z.infer<typeof paymentActionRequiredSchema>

export const PreviewProps: PaymentActionRequiredData = {
  organizationName: 'Empresa Exemplo Ltda',
  recipientName: 'Ana Souza',
  actionUrl: 'https://verifier.comprova.test/',
  supportEmail: 'suporte@comprova.test',
}

export default function PaymentActionRequiredEmail({
  organizationName = PreviewProps.organizationName,
  recipientName,
  actionUrl = PreviewProps.actionUrl,
  supportEmail,
}: PaymentActionRequiredData) {
  return (
    <BaseLayout
      preview={`Ação necessária para concluir a contratação de ${organizationName}`}
      title="Conclua a autenticação do pagamento"
      supportEmail={supportEmail}
    >
      <EmailText>
        {recipientName ? `Olá, ${recipientName}.` : 'Olá.'} A contratação de{' '}
        <strong>{organizationName}</strong> precisa de uma etapa adicional de autenticação junto ao emissor do
        cartão.
      </EmailText>
      <EmailCard tone="warning">
        <EmailText size="sm">
          Por segurança, esta etapa acontece apenas dentro do fluxo seguro do Verifier. Nenhum dado de cartão,
          código de segurança ou segredo de pagamento é solicitado por e-mail.
        </EmailText>
      </EmailCard>
      <EmailText>
        Acesse o Verifier com sua conta e conclua a autenticação para finalizar a contratação. Se a etapa não
        for concluída, a assinatura permanece pendente.
      </EmailText>
      <EmailButton href={actionUrl}>Concluir no Verifier</EmailButton>
      <EmailText muted size="sm">
        Se você não reconhece esta contratação, entre em contato com o suporte antes de continuar.
      </EmailText>
    </BaseLayout>
  )
}

Object.assign(PaymentActionRequiredEmail, { PreviewProps })
