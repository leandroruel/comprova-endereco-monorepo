import { Section, Text } from 'react-email'

/**
 * Cabeçalho institucional. A marca é construída com tipografia e um bloco de
 * cor — sem emojis ou imagens externas que clientes de e-mail bloqueiam.
 */
export function EmailHeader() {
  return (
    <Section style={{ padding: '0 0 22px' }}>
      <table role="presentation" cellPadding={0} cellSpacing={0} border={0} width="100%">
        <tr>
          <td
            width="32"
            height="32"
            align="center"
            valign="middle"
            style={{
              width: '32px',
              height: '32px',
              borderRadius: '8px',
              backgroundColor: '#1d4ed8',
              color: '#ffffff',
              fontSize: '18px',
              fontWeight: '700',
              lineHeight: '32px',
              textAlign: 'center',
              fontFamily: 'Arial, Helvetica, sans-serif',
            }}
          >
            C
          </td>
          <td width="10" />
          <td valign="middle">
            <Text
              style={{
                margin: 0,
                fontSize: '18px',
                fontWeight: '700',
                letterSpacing: '-0.01em',
                color: '#0f172a',
                fontFamily: 'Arial, Helvetica, sans-serif',
              }}
            >
              Comprova
            </Text>
            <Text
              style={{
                margin: 0,
                fontSize: '12px',
                color: '#64748b',
                fontFamily: 'Arial, Helvetica, sans-serif',
              }}
            >
              Verificação de endereços
            </Text>
          </td>
        </tr>
      </table>
    </Section>
  )
}
