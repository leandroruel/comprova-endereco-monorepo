import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2 } from 'lucide-react'
import {
  advanceOnboardingStep,
  getOnboardingState,
  updateOrganizationData,
  updateWebsite,
  type OnboardingStep,
} from '../../api/client'
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Spinner,
} from '../../components/ui'
import { CompanyStep } from './CompanyStep'
import { PresenceStep } from './PresenceStep'
import { MembersStep } from './MembersStep'
import { ReviewStep } from './ReviewStep'
import { WizardSteps } from './WizardSteps'

export function OnboardingWizard({
  tenantId,
  onComplete,
}: {
  readonly tenantId: string
  readonly onComplete: () => void
}) {
  const queryClient = useQueryClient()
  const [actionError, setActionError] = useState<string | null>(null)
  const stateQuery = useQuery({
    queryKey: ['onboarding', tenantId],
    queryFn: () => getOnboardingState(tenantId),
  })
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['onboarding', tenantId] })
  const advance = useMutation({
    mutationFn: (step: OnboardingStep) => advanceOnboardingStep(tenantId, step),
    onSuccess: (_organization, step) => {
      setActionError(null)
      void invalidate()
      // billing é apenas encaminhamento para a Etapa 5: não conclui onboarding.
      if (step === 'billing') onComplete()
    },
    onError: (error: Error) => setActionError(error.message),
  })
  const saveCompany = useMutation({
    mutationFn: (input: { name: string; legalName: string | null; document: string | null }) =>
      updateOrganizationData(tenantId, input),
    onSuccess: () => advance.mutate('presence'),
    onError: (error: Error) => setActionError(error.message),
  })
  const saveWebsite = useMutation({
    mutationFn: (websiteUrl: string) => updateWebsite(tenantId, websiteUrl),
    onSuccess: () => advance.mutate('members'),
    onError: (error: Error) => setActionError(error.message),
  })

  if (stateQuery.isPending) {
    return (
      <div className="flex justify-center p-8">
        <Spinner />
      </div>
    )
  }
  if (stateQuery.isError) {
    return (
      <Card>
        <CardContent className="space-y-3 p-6">
          <p className="text-sm text-destructive" role="alert">
            Não foi possível carregar o onboarding: {stateQuery.error.message}
          </p>
          <Button variant="outline" onClick={() => void stateQuery.refetch()}>
            Tentar novamente
          </Button>
        </CardContent>
      </Card>
    )
  }

  const state = stateQuery.data
  const { organization } = state
  const step = organization.onboardingStep
  const previousStep: Partial<Record<OnboardingStep, OnboardingStep>> = {
    presence: 'company',
    members: 'presence',
    review: 'members',
    billing: 'review',
  }
  const back = () => {
    const previous = previousStep[step]
    if (previous) advance.mutate(previous)
  }
  const pending = advance.isPending || saveCompany.isPending || saveWebsite.isPending

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Onboarding da organização</h1>
        <p className="text-sm text-muted-foreground">
          Complete os dados cadastrais. A contratação financeira será realizada na próxima etapa.
        </p>
      </div>
      <WizardSteps current={step} />
      {actionError ? (
        <p
          className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
          role="alert"
        >
          {actionError}
        </p>
      ) : null}

      {step === 'company' ? (
        <CompanyStep
          organization={organization}
          pending={pending}
          onSave={(input) => saveCompany.mutate(input)}
        />
      ) : null}
      {step === 'presence' ? (
        <PresenceStep
          websiteUrl={organization.websiteUrl}
          pending={pending}
          onSave={(url) => saveWebsite.mutate(url)}
          onBack={back}
        />
      ) : null}
      {step === 'members' ? (
        <MembersStep
          tenantId={tenantId}
          members={state.members}
          invitations={state.invitations}
          pending={pending}
          onContinue={() => advance.mutate('review')}
          onBack={back}
          onInvited={invalidate}
        />
      ) : null}
      {step === 'review' ? (
        <ReviewStep
          state={state}
          pending={pending}
          onPrepare={() => advance.mutate('billing')}
          onBack={back}
        />
      ) : null}
      {step === 'billing' ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <CheckCircle2 className="size-5 text-emerald-600" /> Configuração cadastral concluída
            </CardTitle>
            <CardDescription>
              Dados, presença digital, membros e revisão foram salvos. A contratação será realizada na próxima
              etapa.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm text-muted-foreground">
              A organização permanece com onboarding pendente de conclusão comercial. O dashboard operacional
              será liberado somente após a contratação.
            </p>
            <Button variant="outline" onClick={back} disabled={pending}>
              Revisar informações
            </Button>
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}
