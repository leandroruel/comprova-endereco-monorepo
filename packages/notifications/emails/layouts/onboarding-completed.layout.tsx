import { z } from 'zod'
import { BaseLayout } from './base.layout'
import { EmailButton } from '../components/email-button'
import { EmailCard } from '../components/email-card'
import { EmailText } from '../components/email-text'

export const onboardingCompletedSchema = z.object({
  organizationName: z.string().min(1),
  recipientName: z.string().min(1).nullable().optional(),
  actionUrl: z.string().url(),
  supportEmail: z.string().email().optional(),
})

export type OnboardingCompletedData = z.infer<typeof onboardingCompletedSchema>

export const PreviewProps: OnboardingCompletedData = {
  organizationName: 'Empresa Exemplo Ltda',
  recipientName: 'Ana Souza',
  actionUrl: 'https://verifier.comprova.test/',
  supportEmail: 'suporte@comprova.test',
}

export default function OnboardingCompletedEmail({
  organizationName = PreviewProps.organizationName,
  recipientName,
  actionUrl = PreviewProps.actionUrl,
  supportEmail,
}: OnboardingCompletedData) {
  return (
    <BaseLayout
      preview={`Cadastro de ${organizationName} concluído`}
      title="Cadastro concluído"
      supportEmail={supportEmail}
    >
      <EmailText>
        {recipientName ? `Olá, ${recipientName}.` : 'Olá.'} O cadastro da organização{' '}
        <strong>{organizationName}</strong> foi concluído no Comprova.
      </EmailText>
      <EmailCard tone="info">
        <EmailText size="sm">
          A conclusão do cadastro registra os dados da organização e o aceite dos termos vigentes. A liberação
          de uso operacional depende da contratação confirmada e é informada em uma mensagem própria quando
          ocorrer.
        </EmailText>
      </EmailCard>
      <EmailText>
        Você já pode acessar o Verifier para acompanhar a contratação, os membros e as configurações da
        organização.
      </EmailText>
      <EmailButton href={actionUrl}>Acessar o Verifier</EmailButton>
    </BaseLayout>
  )
}

Object.assign(OnboardingCompletedEmail, { PreviewProps })
