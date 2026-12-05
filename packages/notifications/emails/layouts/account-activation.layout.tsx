import { Link } from 'react-email'
import { z } from 'zod'
import { BaseLayout } from './base.layout'
import { EmailButton } from '../components/email-button'
import { EmailText } from '../components/email-text'

export const accountActivationSchema = z.object({
  recipientName: z.string().min(1).nullable().optional(),
  expiresAtLabel: z.string().min(1).nullable().optional(),
  actionUrl: z.string().url(),
  supportEmail: z.string().email().optional(),
})

export type AccountActivationData = z.infer<typeof accountActivationSchema>

export const PreviewProps: AccountActivationData = {
  recipientName: 'Ana Souza',
  expiresAtLabel: '12/12/2026',
  actionUrl: 'https://verifier.comprova.test/verificar-email?token=preview',
  supportEmail: 'suporte@comprova.test',
}

export default function AccountActivationEmail({
  recipientName,
  expiresAtLabel,
  actionUrl,
  supportEmail,
}: AccountActivationData) {
  return (
    <BaseLayout
      preview="Confirme sua conta no Comprova"
      title="Confirme sua conta"
      supportEmail={supportEmail}
    >
      <EmailText>
        {recipientName ? `Olá, ${recipientName}.` : 'Olá.'} Precisamos confirmar que este endereço de e-mail
        pertence à sua conta no Comprova.
      </EmailText>
      <EmailText>
        Clique no botão abaixo para concluir a confirmação. Nenhuma senha é solicitada por este e-mail.
      </EmailText>
      <EmailButton href={actionUrl}>Confirmar minha conta</EmailButton>
      <EmailText muted size="sm">
        Se o botão não funcionar, copie e cole este endereço no navegador:
        <br />
        <Link href={actionUrl} style={{ color: '#1d4ed8', wordBreak: 'break-all' }}>
          {actionUrl}
        </Link>
      </EmailText>
      {expiresAtLabel ? (
        <EmailText muted size="sm">
          Este link é válido até <strong>{expiresAtLabel}</strong>. Se ele expirar, solicite um novo link no
          Comprova.
        </EmailText>
      ) : null}
      <EmailText muted size="sm">
        Se você não solicitou esta confirmação, ignore esta mensagem. Sua conta permanece como está.
      </EmailText>
    </BaseLayout>
  )
}

Object.assign(AccountActivationEmail, { PreviewProps })
