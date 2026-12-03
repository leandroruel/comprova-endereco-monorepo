'use client'

import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { RiAddLine, RiEditLine, RiHistoryLine, RiRefreshLine } from '@remixicon/react'
import {
  createAdminPlanAssignment,
  getAdminPlanAssignmentHistory,
  getPlans,
  replaceAdminPlanAssignment,
  type AdminPlanAssignmentDto,
  type AdminSubscriptionStatus,
} from '@/api/client'
import { useAlerts } from '@/components/base/alert/alert-context'
import { Badge } from '@/components/base/badges/badge'
import { Button } from '@/components/base/buttons/button'
import { Input } from '@/components/base/input/input'
import { Modal, ModalBody, ModalFooter, ModalHeader } from '@/components/base/modal/modal'
import { Select, SelectItem } from '@/components/base/select/select'
import { Spinner } from '@/components/base/spinner/spinner'

const ASSIGNMENT_STATUS_LABELS = {
  active: 'Vigente',
  superseded: 'Substituída',
  canceled: 'Cancelada',
} as const

const BLOCKING_SUBSCRIPTION_STATUSES: readonly AdminSubscriptionStatus[] = [
  'incomplete',
  'active',
  'trialing',
  'past_due',
  'paused',
  'unpaid',
]

const formatDate = (value: string | null): string =>
  value === null
    ? '—'
    : new Date(value).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' })

const formatMoney = (micros: number, currency: string): string =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(micros / 1_000_000)

const formatInterval = (interval: string, intervalCount: number): string =>
  intervalCount === 1 ? interval : `${intervalCount} ${interval}`

function AssignmentFields({ assignment }: { readonly assignment: AdminPlanAssignmentDto }) {
  return (
    <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <div>
        <dt className="text-caption-1-semibold text-text-tertiary">Plano atribuído</dt>
        <dd className="flex items-center gap-2 text-body-regular text-text-primary">
          {assignment.plan.name}
          {!assignment.plan.isActive || assignment.plan.status !== 'active' ? (
            <Badge>Oferta inativa</Badge>
          ) : null}
        </dd>
      </div>
      <div>
        <dt className="text-caption-1-semibold text-text-tertiary">Preço atribuído</dt>
        <dd className="text-body-regular text-text-primary">
          {formatMoney(assignment.agreedPriceMicros, assignment.currency)} /{' '}
          {formatInterval(assignment.plan.interval, assignment.plan.intervalCount)}
        </dd>
      </div>
      <div>
        <dt className="text-caption-1-semibold text-text-tertiary">Atribuído em</dt>
        <dd className="text-body-regular text-text-primary">{formatDate(assignment.startedAt)}</dd>
      </div>
      <div>
        <dt className="text-caption-1-semibold text-text-tertiary">Responsável</dt>
        <dd className="text-body-regular text-text-primary">
          {assignment.createdByAdmin?.name ?? 'Migração do sistema'}
        </dd>
      </div>
      <div>
        <dt className="text-caption-1-semibold text-text-tertiary">Estado</dt>
        <dd className="text-body-regular text-text-primary">
          <Badge>{ASSIGNMENT_STATUS_LABELS[assignment.status]}</Badge>
        </dd>
      </div>
      <div className="sm:col-span-2 lg:col-span-3">
        <dt className="text-caption-1-semibold text-text-tertiary">Motivo administrativo</dt>
        <dd className="text-body-regular text-text-primary">{assignment.changeReason ?? '—'}</dd>
      </div>
    </dl>
  )
}

export function PlanAssignmentSection({
  tenantId,
  assignment,
  subscriptionStatus,
}: {
  readonly tenantId: string
  readonly assignment: AdminPlanAssignmentDto | null
  readonly subscriptionStatus: AdminSubscriptionStatus | null
}) {
  const { add } = useAlerts()
  const queryClient = useQueryClient()
  const [editorOpen, setEditorOpen] = useState(false)
  // Identidade capturada ao abrir o editor: um refetch não pode trocar o alvo
  // do controle otimista enviado ao servidor.
  const [editorTarget, setEditorTarget] = useState<{
    assignmentId: string
    planName: string
  } | null>(null)
  const [showHistory, setShowHistory] = useState(false)
  const [planId, setPlanId] = useState('')
  const [reason, setReason] = useState('')
  const [editorError, setEditorError] = useState<string | null>(null)

  const plansQuery = useQuery({ queryKey: ['plans'], queryFn: getPlans, enabled: editorOpen })
  const historyQuery = useQuery({
    queryKey: ['admin-plan-assignment-history', tenantId],
    queryFn: () => getAdminPlanAssignmentHistory(tenantId),
    enabled: showHistory,
  })
  const availablePlans = (plansQuery.data?.plans ?? []).filter(
    (plan) => plan.isActive && plan.status === 'active',
  )
  const selectedPlan = availablePlans.find((plan) => plan.id === planId)
  const isBlocked = subscriptionStatus !== null && BLOCKING_SUBSCRIPTION_STATUSES.includes(subscriptionStatus)

  const mutation = useMutation({
    mutationFn: async () => {
      if (!selectedPlan) throw new Error('Selecione um plano disponível')
      if (editorTarget) {
        return replaceAdminPlanAssignment(tenantId, {
          planId: selectedPlan.id,
          expectedAssignmentId: editorTarget.assignmentId,
          reason: reason.trim() || undefined,
        })
      }
      return createAdminPlanAssignment(tenantId, {
        planId: selectedPlan.id,
        reason: reason.trim() || undefined,
      })
    },
    onSuccess: () => {
      setEditorOpen(false)
      setEditorTarget(null)
      setPlanId('')
      setReason('')
      setEditorError(null)
      void queryClient.invalidateQueries({ queryKey: ['admin-organization', tenantId] })
      void queryClient.invalidateQueries({ queryKey: ['admin-organizations'] })
      void queryClient.invalidateQueries({ queryKey: ['admin-plan-assignment-history', tenantId] })
      add({
        variant: 'info',
        title: editorTarget ? 'Plano substituído' : 'Plano atribuído',
        message: 'A decisão comercial foi registrada sem criar ou alterar uma assinatura.',
      })
    },
    onError: (error: Error) => setEditorError(error.message),
  })

  const openEditor = () => {
    setEditorTarget(
      assignment ? { assignmentId: assignment.assignmentId, planName: assignment.plan.name } : null,
    )
    setPlanId('')
    setReason('')
    setEditorError(null)
    setEditorOpen(true)
  }

  return (
    <section className="flex flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5 shadow-xs">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-title-3-semibold text-text-primary">Plano comercial atribuído</h2>
          <p className="text-body-regular text-text-secondary">
            Oferta definida pelo administrador. Não representa contratação nem altera a assinatura.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="ghost"
            size="small"
            leadingIcon={RiHistoryLine}
            onClick={() => setShowHistory((visible) => !visible)}
          >
            {showHistory ? 'Ocultar histórico' : 'Ver histórico'}
          </Button>
          <Button
            size="small"
            leadingIcon={assignment ? RiEditLine : RiAddLine}
            onClick={openEditor}
            disabled={isBlocked}
          >
            {assignment ? 'Alterar plano' : 'Atribuir plano'}
          </Button>
        </div>
      </div>

      {isBlocked ? (
        <p className="rounded-xl border border-border-button-default bg-background-secondary-default p-3 text-body-regular text-text-secondary">
          A alteração administrativa está bloqueada porque existe contratação efetiva ou em andamento. O fluxo
          de upgrade/downgrade será tratado em etapa posterior.
        </p>
      ) : null}

      {assignment ? (
        <AssignmentFields assignment={assignment} />
      ) : (
        <div className="rounded-xl border border-border-button-default bg-background-secondary-default p-4 text-body-regular text-text-secondary">
          Nenhum plano comercial atribuído. A organização pode existir normalmente sem plano ou assinatura.
        </div>
      )}

      {showHistory ? (
        <div className="flex flex-col gap-3 border-t border-separator-border pt-4">
          <h3 className="text-body-medium text-text-primary">Histórico de atribuições</h3>
          {historyQuery.isPending ? (
            <div className="flex items-center gap-2 text-body-regular text-text-secondary">
              <Spinner /> Carregando histórico…
            </div>
          ) : historyQuery.isError ? (
            <div className="flex flex-col items-start gap-2">
              <p className="text-caption-1-semibold text-text-error-primary" role="alert">
                {historyQuery.error.message}
              </p>
              <Button
                size="small"
                variant="secondary"
                leadingIcon={RiRefreshLine}
                onClick={() => void historyQuery.refetch()}
              >
                Tentar novamente
              </Button>
            </div>
          ) : historyQuery.data?.history.length === 0 ? (
            <p className="text-body-regular text-text-secondary">Nenhuma atribuição histórica.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {historyQuery.data?.history.map((item) => (
                <li
                  key={item.assignmentId}
                  className="flex flex-col gap-2 rounded-xl bg-background-secondary-default p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <p className="text-body-medium text-text-primary">{item.plan.name}</p>
                    <p className="text-caption-1-semibold text-text-tertiary">
                      {formatDate(item.startedAt)} — {formatDate(item.endedAt)} ·{' '}
                      {item.createdByAdmin?.name ?? 'Migração do sistema'}
                    </p>
                    {item.changeReason ? (
                      <p className="text-caption-1-semibold text-text-secondary">{item.changeReason}</p>
                    ) : null}
                  </div>
                  <Badge>{ASSIGNMENT_STATUS_LABELS[item.status]}</Badge>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <Modal isOpen={editorOpen} onOpenChange={setEditorOpen} size="md">
        {({ close }) => (
          <>
            <ModalHeader
              title={editorTarget ? 'Alterar plano atribuído' : 'Atribuir plano comercial'}
              description="Revise a oferta e confirme. Esta ação não cria customer, assinatura ou cobrança no provider."
              showCloseButton
            />
            <ModalBody>
              <form
                className="flex flex-col gap-4"
                onSubmit={(event) => {
                  event.preventDefault()
                  setEditorError(null)
                  if (!selectedPlan) {
                    setEditorError('Selecione um plano disponível.')
                    return
                  }
                  mutation.mutate()
                }}
              >
                {editorTarget ? (
                  <div className="rounded-xl bg-background-secondary-default p-3 text-body-regular text-text-secondary">
                    Plano atual: <strong className="text-text-primary">{editorTarget.planName}</strong>. A
                    atribuição atual será encerrada e preservada no histórico.
                  </div>
                ) : null}
                {plansQuery.isPending ? (
                  <div className="flex items-center gap-2 text-body-regular text-text-secondary">
                    <Spinner /> Carregando planos…
                  </div>
                ) : plansQuery.isError ? (
                  <div className="flex flex-col items-start gap-2">
                    <p className="text-caption-1-semibold text-text-error-primary" role="alert">
                      Não foi possível carregar os planos: {plansQuery.error.message}
                    </p>
                    <Button
                      type="button"
                      size="small"
                      variant="secondary"
                      onClick={() => void plansQuery.refetch()}
                    >
                      Tentar novamente
                    </Button>
                  </div>
                ) : availablePlans.length === 0 ? (
                  <p className="text-body-regular text-text-secondary">Nenhum plano ativo disponível.</p>
                ) : (
                  <Select
                    aria-label="Plano comercial"
                    placeholder="Selecione um plano"
                    selectedKey={planId}
                    onSelectionChange={(key) => setPlanId(String(key ?? ''))}
                  >
                    {availablePlans.map((plan) => (
                      <SelectItem key={plan.id} id={plan.id} textValue={plan.name}>
                        {plan.name} · {formatMoney(plan.monthlyPriceMicros, plan.currency)} /{' '}
                        {formatInterval(plan.interval, plan.intervalCount)}
                      </SelectItem>
                    ))}
                  </Select>
                )}
                {selectedPlan ? (
                  <div className="rounded-xl border border-border-button-default p-3 text-body-regular text-text-secondary">
                    Nova oferta: {selectedPlan.name} ·{' '}
                    {formatMoney(selectedPlan.monthlyPriceMicros, selectedPlan.currency)} /{' '}
                    {formatInterval(selectedPlan.interval, selectedPlan.intervalCount)} ·{' '}
                    {selectedPlan.includedValidations.toLocaleString('pt-BR')} validações incluídas.
                  </div>
                ) : null}
                <Input
                  label="Motivo administrativo (opcional)"
                  placeholder="Ex.: Condições negociadas com o cliente"
                  value={reason}
                  onChange={setReason}
                  maxLength={1000}
                />
                {editorError ? (
                  <p className="text-caption-1-semibold text-text-error-primary" role="alert">
                    {editorError}
                  </p>
                ) : null}
                <ModalFooter>
                  <Button type="button" variant="secondary" onClick={close} disabled={mutation.isPending}>
                    Cancelar
                  </Button>
                  <Button
                    type="submit"
                    disabled={mutation.isPending || !selectedPlan || plansQuery.isPending}
                  >
                    {mutation.isPending
                      ? 'Salvando…'
                      : editorTarget
                        ? 'Confirmar alteração'
                        : 'Confirmar atribuição'}
                  </Button>
                </ModalFooter>
              </form>
            </ModalBody>
          </>
        )}
      </Modal>
    </section>
  )
}
