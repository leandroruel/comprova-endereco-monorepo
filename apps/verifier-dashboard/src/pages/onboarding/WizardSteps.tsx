import { Badge } from '../../components/ui'
import type { OnboardingStep } from '../../api/client'

const STEPS: readonly { id: OnboardingStep; label: string }[] = [
  { id: 'company', label: 'Dados da empresa' },
  { id: 'presence', label: 'Presença digital' },
  { id: 'members', label: 'Membros' },
  { id: 'review', label: 'Revisão' },
  { id: 'billing', label: 'Contratação' },
]

export function WizardSteps({ current }: { readonly current: OnboardingStep }) {
  const currentIndex = STEPS.findIndex((step) => step.id === current)
  return (
    <ol className="flex flex-wrap gap-2" aria-label="Progresso do onboarding">
      {STEPS.map((step, index) => (
        <li key={step.id} className="flex items-center gap-2">
          <Badge variant={index <= currentIndex ? 'info' : 'secondary'}>
            {index + 1}. {step.label}
          </Badge>
        </li>
      ))}
    </ol>
  )
}
