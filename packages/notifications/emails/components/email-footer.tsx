import { Hr, Link, Section, Text } from 'react-email'

export interface EmailFooterProps {
  readonly supportEmail?: string
  readonly note?: string
}

/**
 * Rodapé institucional. Sem endereço físico inventado: apenas identificação,
 * suporte e a natureza transacional da mensagem.
 */
export function EmailFooter({ supportEmail, note }: EmailFooterProps) {
  return (
    <Section style={{ padding: '24px 0 0' }}>
      <Hr style={{ borderColor: '#e2e8f0', margin: '0 0 16px' }} />
      {note ? (
        <Text style={{ margin: '0 0 8px', fontSize: '12px', lineHeight: '1.5', color: '#64748b' }}>
          {note}
        </Text>
      ) : null}
      <Text style={{ margin: '0 0 6px', fontSize: '12px', lineHeight: '1.5', color: '#64748b' }}>
        Comprova — plataforma de verificação de endereços.
      </Text>
      <Text style={{ margin: 0, fontSize: '12px', lineHeight: '1.5', color: '#64748b' }}>
        {supportEmail ? (
          <>
            Precisa de ajuda? Fale com o suporte em{' '}
            <Link href={`mailto:${supportEmail}`} style={{ color: '#1d4ed8' }}>
              {supportEmail}
            </Link>
            .
          </>
        ) : (
          'Precisa de ajuda? Responda a este e-mail para falar com o suporte.'
        )}
      </Text>
      <Text style={{ margin: '10px 0 0', fontSize: '11px', lineHeight: '1.5', color: '#94a3b8' }}>
        Esta é uma mensagem transacional enviada porque existe uma relação contratual ou um convite pendente
        com o Comprova. Não é uma comunicação de marketing.
      </Text>
    </Section>
  )
}
