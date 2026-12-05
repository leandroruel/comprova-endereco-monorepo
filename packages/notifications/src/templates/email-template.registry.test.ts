import { describe, expect, it } from 'vitest'
import { EMAIL_TEMPLATE_KEYS } from '../types/email.types'
import {
  EMAIL_TEMPLATES,
  isEmailTemplateKey,
  renderEmailByKey,
  splitTemplateData,
  validateTemplateData,
} from './email-template.registry'

describe('email template registry', () => {
  it('contém exatamente os oito layouts transacionais contratados', () => {
    expect(EMAIL_TEMPLATE_KEYS).toEqual([
      'organization-invitation',
      'account-activation',
      'onboarding-completed',
      'payment-action-required',
      'subscription-activated',
      'payment-failed',
      'subscription-cancelled',
      'plan-changed',
    ])
    expect(Object.keys(EMAIL_TEMPLATES).sort()).toEqual([...EMAIL_TEMPLATE_KEYS].sort())
  })

  for (const key of EMAIL_TEMPLATE_KEYS) {
    it(`renderiza HTML e texto de ${key} sem envio real`, async () => {
      const template = EMAIL_TEMPLATES[key]
      const rendered = await renderEmailByKey(key, template.preview as Record<string, unknown>)

      expect(rendered.subject.length).toBeGreaterThan(3)
      expect(rendered.html).toContain('<html')
      expect(rendered.html).toContain('Comprova')
      expect(rendered.text.length).toBeGreaterThan(20)
      expect(rendered.text).not.toContain('<html')
      expect(rendered.html).not.toContain('undefined')
    })
  }

  it('renderiza a versão texto com o link de ação do convite', async () => {
    const rendered = await renderEmailByKey('organization-invitation', {
      organizationName: 'Empresa Segura Ltda',
      role: 'owner',
      actionUrl: 'https://verifier.example.com/?invitation=token-secreto',
    })
    expect(rendered.subject).toContain('Empresa Segura Ltda')
    expect(rendered.html).toContain('token-secreto')
    expect(rendered.text).toContain('https://verifier.example.com/?invitation=token-secreto')
  })

  it('rejeita dados incompletos antes de persistir ou renderizar', () => {
    expect(() => validateTemplateData('organization-invitation', { organizationName: 'Sem papel' })).toThrow()
    expect(() => validateTemplateData('subscription-activated', { organizationName: 'Sem plano' })).toThrow()
    expect(() => validateTemplateData('account-activation', { actionUrl: 'not-a-url' })).toThrow()
  })

  it('separa campos sensíveis mesmo quando chegam no payload comum', () => {
    const split = splitTemplateData('organization-invitation', {
      organizationName: 'Empresa',
      role: 'member',
      actionUrl: 'https://verifier.example.com/?invitation=segredo',
      recipientName: 'Ana',
    })
    expect(split.payload).toEqual({ organizationName: 'Empresa', role: 'member', recipientName: 'Ana' })
    expect(split.payload).not.toHaveProperty('actionUrl')
    expect(split.sensitive).toEqual({ actionUrl: 'https://verifier.example.com/?invitation=segredo' })
  })

  it('restringe chaves ao registry fechado', () => {
    expect(isEmailTemplateKey('payment-failed')).toBe(true)
    expect(isEmailTemplateKey('html-arbitrario')).toBe(false)
  })
})
