import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui'
import type { OnboardingState } from '../../api/client'

const formatMoney = (micros: number, currency: string): string =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(micros / 1_000_000)

const formatInterval = (interval: string, count: number): string => {
  if (interval === 'month') return count === 1 ? 'mês' : `${count} meses`
  if (interval === 'year') return count === 1 ? 'ano' : `${count} anos`
  return count === 1 ? interval : `${count} ${interval}`
}

export function PlanReview({ assignment }: { readonly assignment: OnboardingState['assignment'] }) {
  if (!assignment) {
    return (
      <p
        className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
        role="alert"
      >
        Esta organização ainda não possui um plano comercial vigente. Solicite a definição ao administrador ou
        suporte do Comprova.
      </p>
    )
  }
  return (
    <div className="rounded-lg border p-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="font-medium">{assignment.name}</p>
          {assignment.description ? (
            <p className="text-sm text-muted-foreground">{assignment.description}</p>
          ) : null}
        </div>
        <Badge variant="info">Plano atribuído</Badge>
      </div>
      <p className="mt-2 text-sm">
        {formatMoney(assignment.agreedPriceMicros, assignment.currency)} /{' '}
        {formatInterval(assignment.interval, assignment.intervalCount)}
      </p>
      <p className="mt-1 text-sm text-muted-foreground">
        {assignment.includedValidations.toLocaleString('pt-BR')} validações incluídas ·{' '}
        {assignment.includedCredentials.toLocaleString('pt-BR')} credenciais incluídas
        {assignment.trialPeriodDays ? ` · trial de ${assignment.trialPeriodDays} dias` : ''}
      </p>
      {assignment.services.length > 0 ? (
        <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
          {assignment.services.map((service) => (
            <li key={service.serviceId}>
              {service.name}
              {service.includedQuantity !== null
                ? ` · ${service.includedQuantity.toLocaleString('pt-BR')} incluídas`
                : ''}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="mt-3 text-xs text-muted-foreground">
        Para alterar o plano, entre em contato com o administrador ou suporte do Comprova.
      </p>
    </div>
  )
}

export function ReviewStep({
  state,
  pending,
  onPrepare,
  onBack,
}: {
  readonly state: OnboardingState
  readonly pending: boolean
  readonly onPrepare: () => void
  readonly onBack: () => void
}) {
  const { organization, members, invitations, assignment, subscription } = state
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Revisão das informações</CardTitle>
          <CardDescription>
            Confira os dados antes de encaminhar a organização para a contratação. Nenhuma cobrança será
            criada agora.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <dl className="grid gap-3 sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted-foreground">Organização</dt>
              <dd className="text-sm font-medium">{organization.name}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Razão social</dt>
              <dd className="text-sm">{organization.legalName ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Documento</dt>
              <dd className="text-sm">{organization.document ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Site</dt>
              <dd className="text-sm">{organization.websiteUrl ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Membros</dt>
              <dd className="text-sm">
                {members.length} membro(s) · {invitations.length} convite(s) pendente(s)
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Contratação</dt>
              <dd className="text-sm">
                {subscription ? `Registro: ${subscription.status}` : 'Ainda não iniciada'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Onboarding</dt>
              <dd className="text-sm">Pendente de conclusão comercial</dd>
            </div>
          </dl>
          <PlanReview assignment={assignment} />
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={onBack} disabled={pending}>
              Voltar
            </Button>
            <Button type="button" onClick={onPrepare} disabled={pending || !assignment}>
              {pending ? 'Salvando…' : 'Preparar para contratação'}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
