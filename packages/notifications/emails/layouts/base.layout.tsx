import { Body, Container, Head, Heading, Html, Preview, Section } from 'react-email'
import type { ReactNode } from 'react'
import { EmailFooter } from '../components/email-footer'
import { EmailHeader } from '../components/email-header'

export interface BaseLayoutProps {
  /** Texto de pré-visualização exibido na caixa de entrada. */
  readonly preview: string
  readonly title: string
  readonly children: ReactNode
  readonly supportEmail?: string
  readonly footerNote?: string
}

/**
 * Layout base de todos os e-mails transacionais.
 *
 * Responsivo por padrão (`width: 100%` + largura máxima), com tipografia de
 * sistema e cores da identidade do Comprova. Não acessa banco nem serviços.
 */
export function BaseLayout({ preview, title, children, supportEmail, footerNote }: BaseLayoutProps) {
  return (
    <Html lang="pt-BR">
      <Head>
        <meta name="color-scheme" content="light" />
        <meta name="supported-color-schemes" content="light" />
        <style>{`
          @media (max-width: 620px) {
            .email-container { width: 100% !important; padding-left: 16px !important; padding-right: 16px !important; }
            .email-card { padding: 12px !important; }
          }
        `}</style>
      </Head>
      <Preview>{preview}</Preview>
      <Body
        style={{
          margin: 0,
          padding: '28px 12px',
          backgroundColor: '#f1f5f9',
          fontFamily: 'Arial, Helvetica, sans-serif',
          WebkitTextSizeAdjust: '100%',
        }}
      >
        <Container
          className="email-container"
          style={{
            width: '100%',
            maxWidth: '560px',
            margin: '0 auto',
            backgroundColor: '#ffffff',
            borderRadius: '12px',
            border: '1px solid #e2e8f0',
            padding: '28px 32px 24px',
          }}
        >
          <EmailHeader />
          <Section>
            <Heading
              as="h1"
              style={{
                margin: '0 0 16px',
                fontSize: '22px',
                lineHeight: '1.3',
                fontWeight: '700',
                letterSpacing: '-0.01em',
                color: '#0f172a',
              }}
            >
              {title}
            </Heading>
            {children}
          </Section>
          <EmailFooter supportEmail={supportEmail} note={footerNote} />
        </Container>
      </Body>
    </Html>
  )
}
