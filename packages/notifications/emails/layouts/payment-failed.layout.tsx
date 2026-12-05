import { z } from 'zod'
import { BaseLayout } from './base.layout'
import { EmailButton } from '../components/email-button'
import { EmailCard } from '../components/email-card'
import { EmailText } from '../components/email-text'

export const paymentFailedSchema = z.object({
  organizationName: z.string().min(1),
  recipientName: z.string().min(1).nullable().optional(),
  actionUrl: z.string().url(),
  supportEmail: z.string().email().optional(),
})

export type PaymentFailedData = z.infer<typeof paymentFailedSchema>

export const PreviewProps: PaymentFailedData = {
  organizationName: 'Empresa Exemplo Ltda',
  recipientName: 'Ana Souza',
  actionUrl: 'https://verifier.comprova.test/',
  supportEmail: 'suporte@comprova.test',
}

export default function PaymentFailedEmail({
  organizationName,
  recipientName,
  actionUrl,
  supportEmail,
}: PaymentFailedData) {
  return (
    <BaseLayout
      preview={`Não foi possível processar o pagamento de ${organizationName}`}
      title="Pagamento não processado"
      supportEmail={supportEmail}
    >
      <EmailText>
        {recipientName ? `Olá, ${recipientName}.` : 'Olá.'} A tentativa de pagamento da assinatura de{' '}
        <strong>{organizationName}</strong> não foi concluída pelo emissor do cartão.
      </EmailText>
      <EmailText>
        Para regularizar, entre em contato com o suporte. Uma nova cobrança será tentada pelo fluxo seguro do
        provedor.
      </EmailText>
      <EmailButton href={supportEmail ? `mailto:${supportEmail}` : actionUrl}>
        Falar com o suporte
      </EmailButton>
      <EmailCard tone="warning">
        <EmailText size="sm">
          Por segurança, não enviamos detalhes do cartão nem códigos de autenticação por e-mail. Se a falha
          persistir, fale com o suporte antes de criar outra contratação.
        </EmailText>
      </EmailCard>
      <EmailText muted size="sm">
        O acesso existente segue as regras da assinatura no momento da falha. Esta mensagem não confirma
        cancelamento.
      </EmailText>
    </BaseLayout>
  )
}

Object.assign(PaymentFailedEmail, { PreviewProps })
