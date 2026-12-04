import { useEffect, useMemo, useRef, useState } from 'react'
import { CardElement, Elements, useElements, useStripe } from '@stripe/react-stripe-js'
import { loadStripe } from '@stripe/stripe-js'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  activateBilling,
  getBillingState,
  type OnboardingOrganization,
  type VerifierBillingState,
  type VerifierPlanAssignment,
} from '../../api/client'
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
} from '../../components/ui'

const publishableKey = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY as string | undefined
const stripePromise = publishableKey ? loadStripe(publishableKey) : null

const formatMoney = (micros: number, currency: string): string =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(micros / 1_000_000)

const formatInterval = (interval: string, count: number): string =>
  `${count} ${interval === 'month' ? (count === 1 ? 'mês' : 'meses') : interval === 'year' ? (count === 1 ? 'ano' : 'anos') : interval}`

export function BillingStep(props: {
  readonly tenantId: string
  readonly organization: OnboardingOrganization
  readonly assignment: VerifierPlanAssignment | null
  readonly pending: boolean
  readonly onBack: () => void
  readonly onComplete: () => void
}) {
  const { tenantId, pending, onBack, onComplete } = props
  const stateQuery = useQuery({
    queryKey: ['billing', tenantId],
    queryFn: () => getBillingState(tenantId),
  })

  if (stateQuery.isPending) {
    return (
      <Card>
        <CardContent className="p-6 text-sm text-muted-foreground">
          Consultando o estado da contratação…
        </CardContent>
      </Card>
    )
  }
  if (stateQuery.isError) {
    return (
      <Card>
        <CardContent className="space-y-3 p-6">
          <p className="text-sm text-destructive" role="alert">
            {stateQuery.error.message}
          </p>
          <Button variant="outline" onClick={() => void stateQuery.refetch()}>
            Tentar novamente
          </Button>
        </CardContent>
      </Card>
    )
  }

  return (
    <Elements stripe={stripePromise} options={{ appearance: { theme: 'stripe' } }}>
      <BillingForm
        tenantId={tenantId}
        organization={props.organization}
        assignment={stateQuery.data.assignment}
        initialState={stateQuery.data}
        pending={pending}
        onBack={onBack}
        onComplete={onComplete}
        onRefresh={() => void stateQuery.refetch()}
      />
    </Elements>
  )
}

function BillingForm({
  tenantId,
  organization,
  assignment,
  initialState,
  pending,
  onBack,
  onComplete,
  onRefresh,
}: {
  readonly tenantId: string
  readonly organization: OnboardingOrganization
  readonly assignment: VerifierPlanAssignment | null
  readonly initialState: VerifierBillingState
  readonly pending: boolean
  readonly onBack: () => void
  readonly onComplete: () => void
  readonly onRefresh: () => void
}) {
  const stripe = useStripe()
  const elements = useElements()
  const queryClient = useQueryClient()
  const [state, setState] = useState(initialState)
  const [email, setEmail] = useState('')
  const [companyName, setCompanyName] = useState(organization.legalName ?? organization.name)
  const [taxId, setTaxId] = useState(organization.document ?? '')
  const [street, setStreet] = useState('')
  const [city, setCity] = useState('')
  const [stateCode, setStateCode] = useState('')
  const [zip, setZip] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const completionReported = useRef(false)
  // Mantém o PM original mesmo se a consulta de recuperação falhar: nunca se
  // cria um PM diferente para uma operação incerta com a mesma chave.
  const originalPaymentMethodId = useRef<string | null>(null)
  const idempotencyKey = useMemo(
    () => `billing-${tenantId}-${assignment?.assignmentId ?? 'unassigned'}`,
    [tenantId, assignment?.assignmentId],
  )

  useEffect(() => {
    setState(initialState)
  }, [initialState])

  useEffect(() => {
    if (state.accessAuthorized && !completionReported.current) {
      completionReported.current = true
      onComplete()
    }
  }, [onComplete, state.accessAuthorized])

  const activate = useMutation({
    mutationFn: async () => {
      if (!stripe || !elements) throw new Error('O componente seguro de pagamento ainda não está pronto')
      if (!assignment) throw new Error('A organização ainda não possui um plano atribuído')
      // Retry incerto: reutiliza o PM congelado da primeira tentativa. Criar
      // outro PM mudaria os parâmetros enviados sob a mesma idempotency key.
      const frozenPaymentMethodId =
        state.operation?.status === 'failed' && state.operation.failureClass === 'uncertain'
          ? (state.operation.providerPaymentMethodId ?? originalPaymentMethodId.current)
          : null
      let paymentMethodId = frozenPaymentMethodId
      if (!paymentMethodId) {
        const card = elements.getElement(CardElement)
        if (!card) throw new Error('Informe um meio de pagamento')
        const paymentMethod = await stripe.createPaymentMethod({
          type: 'card',
          card,
          billing_details: {
            name: companyName,
            email,
            address: { line1: street, city, state: stateCode, postal_code: zip, country: 'BR' },
          },
        })
        if (paymentMethod.error || !paymentMethod.paymentMethod) {
          throw new Error(paymentMethod.error?.message ?? 'Não foi possível validar o meio de pagamento')
        }
        paymentMethodId = paymentMethod.paymentMethod.id
        originalPaymentMethodId.current = paymentMethodId
      }
      return activateBilling(tenantId, {
        expectedAssignmentId: assignment.assignmentId,
        paymentMethodId,
        idempotencyKey,
        billingContact: {
          email,
          companyName,
          taxId,
          address: { street, city, state: stateCode, zip, country: 'BR' },
        },
      })
    },
    onSuccess: async (nextState) => {
      setState(nextState)
      setError(null)
      await queryClient.invalidateQueries({ queryKey: ['onboarding', tenantId] })
      const paymentIntent = nextState.paymentIntent
      if (paymentIntent?.status === 'requires_action' && paymentIntent.clientSecret && stripe) {
        setConfirming(true)
        const result = await stripe.confirmCardPayment(paymentIntent.clientSecret)
        setConfirming(false)
        if (result.error) {
          setError(result.error.message ?? 'A autenticação do pagamento falhou')
          return
        }
        onRefresh()
      }
    },
    onError: async (mutationError: Error) => {
      // Atualiza o estado local antes do retry. Se a consulta também falhar,
      // o PM original continua preservado no ref para não criar incompatibilidade.
      try {
        const nextState = await getBillingState(tenantId)
        setState(nextState)
      } catch {
        // Mantém a mensagem original da ativação.
      }
      setError(mutationError.message)
    },
  })

  const confirmExistingPayment = async () => {
    const clientSecret = state.paymentIntent?.clientSecret
    if (!clientSecret || !stripe) return
    setConfirming(true)
    setError(null)
    const result = await stripe.confirmCardPayment(clientSecret)
    setConfirming(false)
    if (result.error) {
      setError(result.error.message ?? 'A autenticação do pagamento falhou')
      return
    }
    onRefresh()
  }

  const isSubmitting = pending || activate.isPending || confirming
  const paymentStatus = state.paymentIntent?.status
  const canSubmit = Boolean(assignment && stripe && elements && !isSubmitting)

  return (
    <Card>
      <CardHeader>
        <CardTitle>Contratação e ativação</CardTitle>
        <CardDescription>
          O plano foi definido pelo administrador. Os dados do cartão são coletados diretamente pelo Stripe e
          nunca passam pela API.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {assignment ? (
          <div className="rounded-lg border p-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="font-medium">{assignment.name}</p>
                <p className="text-sm text-muted-foreground">
                  {formatMoney(assignment.agreedPriceMicros, assignment.currency)} /{' '}
                  {formatInterval(assignment.interval, assignment.intervalCount)}
                </p>
              </div>
              <Badge variant="info">Plano atribuído</Badge>
            </div>
            <p className="mt-2 text-sm text-muted-foreground">
              {assignment.includedValidations.toLocaleString('pt-BR')} validações ·{' '}
              {assignment.includedCredentials.toLocaleString('pt-BR')} credenciais
            </p>
          </div>
        ) : (
          <div
            className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900"
            role="status"
          >
            O administrador ainda não atribuiu um plano vigente. Você pode salvar os dados cadastrais e voltar
            depois; a contratação ficará bloqueada até essa atribuição.
          </div>
        )}

        {state.subscription ? (
          <p className="text-sm" role="status">
            Estado da assinatura: <strong>{state.subscription.status}</strong>
          </p>
        ) : null}
        {state.operation?.status === 'in_progress' || paymentStatus === 'processing' ? (
          <div className="flex items-center gap-3 text-sm text-amber-700" role="status">
            <p>Contratação em processamento. Atualize o estado para continuar com segurança.</p>
            <Button type="button" size="sm" variant="outline" onClick={onRefresh}>
              Atualizar estado
            </Button>
          </div>
        ) : null}
        {paymentStatus === 'requires_action' ? (
          <div className="space-y-2 text-sm text-amber-700" role="status">
            <p>A autenticação adicional do banco é necessária para confirmar o pagamento.</p>
            {state.paymentIntent?.clientSecret ? (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => void confirmExistingPayment()}
                disabled={confirming || !stripe || isSubmitting}
              >
                {confirming ? 'Autenticando…' : 'Autenticar pagamento'}
              </Button>
            ) : null}
          </div>
        ) : null}
        {state.blockedReason &&
        !['PLAN_ASSIGNMENT_REQUIRED', 'TERMS_ACCEPTANCE_REQUIRED'].includes(state.blockedReason) ? (
          <p className="text-sm text-amber-700" role="status">
            A contratação ainda não pode ser liberada: {state.blockedReason}.
          </p>
        ) : null}

        <form
          className="space-y-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            activate.mutate()
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="space-y-2 text-sm font-medium">
              E-mail de faturamento
              <Input type="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
            </label>
            <label className="space-y-2 text-sm font-medium">
              Razão social
              <Input value={companyName} onChange={(event) => setCompanyName(event.target.value)} required />
            </label>
            <label className="space-y-2 text-sm font-medium">
              Documento de faturamento
              <Input value={taxId} onChange={(event) => setTaxId(event.target.value)} required />
            </label>
            <label className="space-y-2 text-sm font-medium">
              CEP
              <Input value={zip} onChange={(event) => setZip(event.target.value)} required />
            </label>
            <label className="space-y-2 text-sm font-medium sm:col-span-2">
              Endereço
              <Input value={street} onChange={(event) => setStreet(event.target.value)} required />
            </label>
            <label className="space-y-2 text-sm font-medium">
              Cidade
              <Input value={city} onChange={(event) => setCity(event.target.value)} required />
            </label>
            <label className="space-y-2 text-sm font-medium">
              Estado
              <Input value={stateCode} onChange={(event) => setStateCode(event.target.value)} required />
            </label>
          </div>
          <div className="rounded-lg border p-4">
            <p className="mb-2 text-sm font-medium">Meio de pagamento</p>
            <div className="rounded-lg border bg-card p-3">
              <CardElement options={{ hidePostalCode: true }} />
            </div>
            {!publishableKey ? (
              <p className="mt-2 text-sm text-destructive" role="alert">
                A chave pública do Stripe não está configurada neste ambiente.
              </p>
            ) : null}
          </div>
          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={onBack} disabled={isSubmitting}>
              Voltar
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {isSubmitting
                ? 'Processando…'
                : state.accessAuthorized
                  ? 'Contratação concluída'
                  : 'Confirmar contratação'}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}
