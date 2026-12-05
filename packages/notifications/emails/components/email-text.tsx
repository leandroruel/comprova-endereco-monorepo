import { Text } from 'react-email'
import type { ReactNode } from 'react'

export interface EmailTextProps {
  readonly children: ReactNode
  readonly muted?: boolean
  readonly size?: 'sm' | 'md' | 'lg'
}

const SIZE: Record<NonNullable<EmailTextProps['size']>, string> = {
  sm: '13px',
  md: '15px',
  lg: '17px',
}

/** Parágrafo padrão dos e-mails. Tipografia e cor vêm do layout base. */
export function EmailText({ children, muted = false, size = 'md' }: EmailTextProps) {
  return (
    <Text
      style={{
        margin: '0 0 14px',
        fontSize: SIZE[size],
        lineHeight: '1.6',
        color: muted ? '#64748b' : '#1e293b',
      }}
    >
      {children}
    </Text>
  )
}
