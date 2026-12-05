import { z } from 'zod'
import { BaseLayout } from './base.layout'
import { EmailButton } from '../components/email-button'
import { EmailCard } from '../components/email-card'
import { EmailText } from '../components/email-text'

export const planChangedSchema = z.object({
  organizationName: z.string().min(1),
  recipientName: z.string().min(1).nullable().optional(),
  previousPlanName: z.string().min(1).nullable().optional(),
  newPlanName: z.string().min(1),
  effectiveAtLabel: z.string().min(1).nullable().optional(),
  actionUrl: z.string().url(),
  supportEmail: z.string().email().optional(),
})

export type PlanChangedData = z.infer<typeof planChangedSchema>

export const PreviewProps: PlanChangedData = {
  organizationName: 'Empresa Exemplo Ltda',
  recipientName: 'Ana Souza',
  previousPlanName: 'Plano Basic',
  newPlanName: 'Plano Pro',
  effectiveAtLabel: '01/01/2027',
  actionUrl: 'https://verifier.comprova.test/',
  supportEmail: 'suporte@comprova.test',
}

export default function PlanChangedEmail({
  organizationName,
  recipientName,
  previousPlanName,
  newPlanName,
  effectiveAtLabel,
  actionUrl,
  supportEmail,
}: PlanChangedData) {
  return (
    <BaseLayout
      preview={`Plano de ${organizationName} alterado`}
      title="Plano alterado"
      supportEmail={supportEmail}
    >
      <EmailText>
        {recipientName ? `Olá, ${recipientName}.` : 'Olá.'} A alteração de plano de{' '}
        <strong>{organizationName}</strong> foi efetivada.
      </EmailText>
      <EmailCard tone="info">
        {previousPlanName ? (
          <EmailText size="sm">
            <strong>Plano anterior:</strong> {previousPlanName}
          </EmailText>
        ) : null}
        <EmailText size="sm">
          <strong>Novo plano:</strong> {newPlanName}
        </EmailText>
        {effectiveAtLabel ? (
          <EmailText size="sm">
            <strong>Efetivado em:</strong> {effectiveAtLabel}
          </EmailText>
        ) : null}
      </EmailCard>
      <EmailText>
        As condições comerciais vigentes já podem ser consultadas no Verifier. Esta mensagem é enviada somente
        após a confirmação da alteração contratual.
      </EmailText>
      <EmailButton href={actionUrl}>Acessar o Verifier</EmailButton>
    </BaseLayout>
  )
}

Object.assign(PlanChangedEmail, { PreviewProps })
