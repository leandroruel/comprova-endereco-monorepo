import { createElement } from 'react'
import { render } from '@react-email/render'
import { AccountActivationEmail } from '../../emails'
import { accountActivationSchema } from '../../emails/layouts/account-activation.layout'
import { OnboardingCompletedEmail } from '../../emails'
import { onboardingCompletedSchema } from '../../emails/layouts/onboarding-completed.layout'
import { OrganizationInvitationEmail } from '../../emails'
import { organizationInvitationSchema } from '../../emails/layouts/organization-invitation.layout'
import { PaymentActionRequiredEmail } from '../../emails'
import { paymentActionRequiredSchema } from '../../emails/layouts/payment-action-required.layout'
import { PaymentFailedEmail } from '../../emails'
import { paymentFailedSchema } from '../../emails/layouts/payment-failed.layout'
import { PlanChangedEmail } from '../../emails'
import { planChangedSchema } from '../../emails/layouts/plan-changed.layout'
import { SubscriptionActivatedEmail } from '../../emails'
import { subscriptionActivatedSchema } from '../../emails/layouts/subscription-activated.layout'
import { SubscriptionCancelledEmail } from '../../emails'
import { subscriptionCancelledSchema } from '../../emails/layouts/subscription-cancelled.layout'
import type { EmailTemplateDefinition, EmailTemplateKey, RenderedEmail } from '../types/email.types'
import type {
  AccountActivationData,
  OnboardingCompletedData,
  OrganizationInvitationData,
  PaymentActionRequiredData,
  PaymentFailedData,
  PlanChangedData,
  SubscriptionActivatedData,
  SubscriptionCancelledData,
} from '../../emails'

const defineTemplate = <TData>(definition: EmailTemplateDefinition<TData>): EmailTemplateDefinition<TData> =>
  definition

/**
 * Registry central: cada chave tipada aponta para o layout, o schema de dados
 * obrigatórios, o assunto e os campos sensíveis. O serviço de envio nunca
 * recebe HTML arbitrário — apenas uma chave + dados validados.
 */
export const EMAIL_TEMPLATES = {
  'organization-invitation': defineTemplate<OrganizationInvitationData>({
    component: OrganizationInvitationEmail,
    schema: organizationInvitationSchema,
    subject: (data) => `Convite para ${data.organizationName} no Comprova`,
    sensitiveKeys: ['actionUrl'],
    preview: {
      organizationName: 'Empresa Exemplo Ltda',
      recipientName: 'Ana Souza',
      inviterName: 'Carlos Lima',
      role: 'owner',
      expiresAtLabel: '12/12/2026',
      actionUrl: 'https://verifier.comprova.test/convite?token=preview',
      supportEmail: 'suporte@comprova.test',
    },
  }),
  'account-activation': defineTemplate<AccountActivationData>({
    component: AccountActivationEmail,
    schema: accountActivationSchema,
    subject: () => 'Confirme sua conta no Comprova',
    sensitiveKeys: ['actionUrl'],
    preview: {
      recipientName: 'Ana Souza',
      expiresAtLabel: '12/12/2026',
      actionUrl: 'https://verifier.comprova.test/verificar-email?token=preview',
      supportEmail: 'suporte@comprova.test',
    },
  }),
  'onboarding-completed': defineTemplate<OnboardingCompletedData>({
    component: OnboardingCompletedEmail,
    schema: onboardingCompletedSchema,
    subject: (data) => `Cadastro de ${data.organizationName} concluído`,
    sensitiveKeys: ['actionUrl'],
    preview: {
      organizationName: 'Empresa Exemplo Ltda',
      recipientName: 'Ana Souza',
      actionUrl: 'https://verifier.comprova.test/',
      supportEmail: 'suporte@comprova.test',
    },
  }),
  'payment-action-required': defineTemplate<PaymentActionRequiredData>({
    component: PaymentActionRequiredEmail,
    schema: paymentActionRequiredSchema,
    subject: (data) => `Ação necessária para concluir a contratação de ${data.organizationName}`,
    sensitiveKeys: ['actionUrl'],
    preview: {
      organizationName: 'Empresa Exemplo Ltda',
      recipientName: 'Ana Souza',
      actionUrl: 'https://verifier.comprova.test/',
      supportEmail: 'suporte@comprova.test',
    },
  }),
  'subscription-activated': defineTemplate<SubscriptionActivatedData>({
    component: SubscriptionActivatedEmail,
    schema: subscriptionActivatedSchema,
    subject: (data) => `Assinatura ativada — ${data.organizationName}`,
    sensitiveKeys: ['actionUrl'],
    preview: {
      organizationName: 'Empresa Exemplo Ltda',
      recipientName: 'Ana Souza',
      planName: 'Plano Pro',
      amountLabel: 'R$ 149,90',
      intervalLabel: 'por mês',
      trialEndLabel: null,
      actionUrl: 'https://verifier.comprova.test/',
      supportEmail: 'suporte@comprova.test',
    },
  }),
  'payment-failed': defineTemplate<PaymentFailedData>({
    component: PaymentFailedEmail,
    schema: paymentFailedSchema,
    subject: (data) => `Falha no pagamento — ${data.organizationName}`,
    sensitiveKeys: ['actionUrl'],
    preview: {
      organizationName: 'Empresa Exemplo Ltda',
      recipientName: 'Ana Souza',
      actionUrl: 'https://verifier.comprova.test/',
      supportEmail: 'suporte@comprova.test',
    },
  }),
  'subscription-cancelled': defineTemplate<SubscriptionCancelledData>({
    component: SubscriptionCancelledEmail,
    schema: subscriptionCancelledSchema,
    subject: (data) => `Assinatura cancelada — ${data.organizationName}`,
    sensitiveKeys: ['actionUrl'],
    preview: {
      organizationName: 'Empresa Exemplo Ltda',
      recipientName: 'Ana Souza',
      planName: 'Plano Pro',
      effectiveAtLabel: '31/12/2026',
      actionUrl: 'https://verifier.comprova.test/',
      supportEmail: 'suporte@comprova.test',
    },
  }),
  'plan-changed': defineTemplate<PlanChangedData>({
    component: PlanChangedEmail,
    schema: planChangedSchema,
    subject: (data) => `Plano alterado — ${data.organizationName}`,
    sensitiveKeys: ['actionUrl'],
    preview: {
      organizationName: 'Empresa Exemplo Ltda',
      recipientName: 'Ana Souza',
      previousPlanName: 'Plano Basic',
      newPlanName: 'Plano Pro',
      effectiveAtLabel: '01/01/2027',
      actionUrl: 'https://verifier.comprova.test/',
      supportEmail: 'suporte@comprova.test',
    },
  }),
} as const

type TemplateDataMap = {
  [K in keyof typeof EMAIL_TEMPLATES]: (typeof EMAIL_TEMPLATES)[K] extends EmailTemplateDefinition<
    infer TData
  >
    ? TData
    : never
}

export type EmailTemplateData<K extends EmailTemplateKey> = TemplateDataMap[K]

export const isEmailTemplateKey = (value: string): value is EmailTemplateKey =>
  Object.hasOwn(EMAIL_TEMPLATES, value)

/**
 * Valida os dados, move campos sensíveis para fora do payload e renderiza
 * HTML + texto. Não envia e não acessa banco.
 */
export const renderEmail = async <K extends EmailTemplateKey>(
  key: K,
  data: EmailTemplateData<K>,
): Promise<RenderedEmail> => renderEmailByKey(key, data as unknown as Record<string, unknown>)

/**
 * Variante para a fila, que só conhece a chave em runtime. A validação
 * continua sendo feita pelo schema do template — nunca se renderiza dado
 * arbitrário.
 */
export const renderEmailByKey = async (
  key: EmailTemplateKey,
  data: Record<string, unknown>,
): Promise<RenderedEmail> => {
  const template = EMAIL_TEMPLATES[key] as unknown as EmailTemplateDefinition<Record<string, unknown>>
  const parsed = template.schema.parse(data)
  const element = createElement(template.component, parsed)
  const [html, text] = await Promise.all([render(element), render(element, { plainText: true })])
  return { subject: template.subject(parsed), html, text }
}

export interface SplitTemplateData {
  readonly payload: Record<string, unknown>
  readonly sensitive: Record<string, string>
}

/**
 * Separa os campos sensíveis do restante. O `payload` persistido nunca contém
 * um campo listado em `sensitiveKeys`, mesmo que o chamador o tenha passado em
 * `data` por engano.
 */
export const splitTemplateData = (
  key: EmailTemplateKey,
  data: Record<string, unknown>,
): SplitTemplateData => {
  const sensitiveKeys = EMAIL_TEMPLATES[key].sensitiveKeys
  const payload: Record<string, unknown> = {}
  const sensitive: Record<string, string> = {}
  for (const [field, value] of Object.entries(data)) {
    if (sensitiveKeys.includes(field)) {
      if (typeof value !== 'string') {
        throw new Error(`sensitive field ${field} must be a string`)
      }
      sensitive[field] = value
    } else {
      payload[field] = value
    }
  }
  return { payload, sensitive }
}

export const validateTemplateData = <K extends EmailTemplateKey>(
  key: K,
  data: Record<string, unknown>,
): EmailTemplateData<K> => EMAIL_TEMPLATES[key].schema.parse(data) as EmailTemplateData<K>
