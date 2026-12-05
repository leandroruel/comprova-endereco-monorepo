import { Link, Text } from 'react-email'
import { z } from 'zod'
import { BaseLayout } from './base.layout'
import { EmailButton } from '../components/email-button'
import { EmailCard } from '../components/email-card'
import { EmailText } from '../components/email-text'

export const organizationInvitationSchema = z.object({
  organizationName: z.string().min(1),
  recipientName: z.string().min(1).nullable().optional(),
  inviterName: z.string().min(1).nullable().optional(),
  role: z.enum(['owner', 'admin', 'member']),
  expiresAtLabel: z.string().min(1).nullable().optional(),
  actionUrl: z.string().url(),
  supportEmail: z.string().email().optional(),
})

export type OrganizationInvitationData = z.infer<typeof organizationInvitationSchema>

const ROLE_LABEL: Record<OrganizationInvitationData['role'], string> = {
  owner: 'proprietário',
  admin: 'administrador',
  member: 'membro',
}

export const PreviewProps: OrganizationInvitationData = {
  organizationName: 'Empresa Exemplo Ltda',
  recipientName: 'Ana Souza',
  inviterName: 'Carlos Lima',
  role: 'owner',
  expiresAtLabel: '12/12/2026',
  actionUrl: 'https://verifier.comprova.test/convite?token=preview',
  supportEmail: 'suporte@comprova.test',
}

export default function OrganizationInvitationEmail({
  organizationName = PreviewProps.organizationName,
  recipientName,
  inviterName,
  role = PreviewProps.role,
  expiresAtLabel,
  actionUrl = PreviewProps.actionUrl,
  supportEmail,
}: OrganizationInvitationData) {
  return (
    <BaseLayout
      preview={`Convite para acessar ${organizationName} no Comprova`}
      title={`Convite para ${organizationName}`}
      supportEmail={supportEmail}
    >
      <EmailText>
        {recipientName ? `Olá, ${recipientName}.` : 'Olá.'} Você recebeu um convite para participar da
        organização <strong>{organizationName}</strong> no Comprova
        {inviterName ? `, enviado por ${inviterName}` : ''}.
      </EmailText>
      <EmailText>
        Seu papel na organização será <strong>{ROLE_LABEL[role]}</strong>. O convite está vinculado ao seu
        endereço de e-mail e só pode ser aceito por essa conta.
      </EmailText>
      <EmailButton href={actionUrl}>Acessar o Comprova</EmailButton>
      <EmailText muted size="sm">
        Se o botão não funcionar, copie e cole este endereço no navegador:
        <br />
        <Link href={actionUrl} style={{ color: '#1d4ed8', wordBreak: 'break-all' }}>
          {actionUrl}
        </Link>
      </EmailText>
      <EmailCard tone="info">
        <Text style={{ margin: 0, fontSize: '13px', lineHeight: '1.6', color: '#1e3a8a' }}>
          Acesse com a conta já cadastrada no Comprova. Se você ainda não tem acesso, fale com o administrador
          da organização — o Comprova não cria senhas por este e-mail.
        </Text>
      </EmailCard>
      {expiresAtLabel ? (
        <EmailText muted size="sm">
          Este convite é válido até <strong>{expiresAtLabel}</strong>. Depois dessa data, solicite um novo
          convite ao administrador.
        </EmailText>
      ) : null}
    </BaseLayout>
  )
}

Object.assign(OrganizationInvitationEmail, { PreviewProps })
