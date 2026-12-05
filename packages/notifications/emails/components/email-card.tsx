import { Section } from 'react-email'
import type { ReactNode } from 'react'

export interface EmailCardProps {
  readonly children: ReactNode
  readonly tone?: 'neutral' | 'info' | 'warning'
}

const TONE = {
  neutral: { backgroundColor: '#f8fafc', border: '1px solid #e2e8f0' },
  info: { backgroundColor: '#eff6ff', border: '1px solid #bfdbfe' },
  warning: { backgroundColor: '#fffbeb', border: '1px solid #fde68a' },
} as const

/** Bloco informativo para detalhes comerciais, prazos e orientações. */
export function EmailCard({ children, tone = 'neutral' }: EmailCardProps) {
  return (
    <Section
      style={{
        ...TONE[tone],
        borderRadius: '8px',
        padding: '14px 16px',
        margin: '0 0 18px',
      }}
    >
      {children}
    </Section>
  )
}
