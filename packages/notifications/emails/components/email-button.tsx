import { Button } from 'react-email'

export interface EmailButtonProps {
  readonly href: string
  readonly children: string
}

/**
 * Botão de ação único e destacado. O layout sempre oferece também o link
 * alternativo em texto, para clientes que bloqueiam o atributo `href`.
 */
export function EmailButton({ href, children }: EmailButtonProps) {
  return (
    <Button
      href={href}
      style={{
        display: 'inline-block',
        backgroundColor: '#1d4ed8',
        color: '#ffffff',
        fontSize: '15px',
        fontWeight: '600',
        lineHeight: '1.2',
        textDecoration: 'none',
        textAlign: 'center',
        borderRadius: '8px',
        padding: '13px 22px',
        margin: '6px 0 18px',
      }}
    >
      {children}
    </Button>
  )
}
