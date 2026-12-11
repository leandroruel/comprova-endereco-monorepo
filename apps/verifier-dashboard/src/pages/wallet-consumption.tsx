import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  getOverageSettings,
  updateOverageSettings,
  type OverageSettings,
  type WalletConsumption,
} from '@/api/client'
import { Button } from '@/components/base/buttons/button'
import { Checkbox } from '@/components/base/checkbox/checkbox'
import { Input } from '@/components/base/input/input'
import { Select, SelectItem } from '@/components/base/select/select'
import { Spinner } from '@/components/base/spinner/spinner'

function Card({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="flex flex-col gap-2 rounded-3xl border border-border-button-default bg-background-primary-default p-5">
      <span className="text-caption-1-semibold text-text-tertiary">{label}</span>
      <span className="text-title-2-medium text-text-primary" dir="ltr">
        {value}
      </span>
    </div>
  )
}

function SettingsForm({
  tenantId,
  settings,
}: {
  readonly tenantId: string
  readonly settings: OverageSettings
}) {
  const queryClient = useQueryClient()
  const [enabled, setEnabled] = useState(settings.overageEnabled)
  const [limitType, setLimitType] = useState<'limited' | 'unlimited'>(settings.overageLimitType)
  const [additional, setAdditional] = useState(String(settings.overageLimitAdditional ?? 0))
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  const mutation = useMutation({
    mutationFn: () =>
      updateOverageSettings(tenantId, {
        overageEnabled: enabled,
        overageLimitType: limitType,
        overageLimitAdditional: limitType === 'limited' ? Number(additional) : null,
      }),
    onSuccess: () => {
      setError(null)
      setSaved(true)
      void queryClient.invalidateQueries({ queryKey: ['overage-settings', tenantId] })
      void queryClient.invalidateQueries({ queryKey: ['wallet', tenantId] })
    },
    onError: (cause: Error) => setError(cause.message),
  })

  return (
    <div className="flex flex-col gap-3 border-t border-separator-border pt-4">
      <h3 className="text-body-medium text-text-primary">Configuração de excedente</h3>
      {!settings.commercialEligibility.allowed ? (
        <p className="text-body-regular text-text-secondary">
          O plano contratado não permite excedente. Fale com o suporte para alterar as condições comerciais.
        </p>
      ) : (
        <>
          <Checkbox isSelected={enabled} onChange={(value) => setEnabled(value)}>
            Permitir validações excedentes
          </Checkbox>
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-56">
              <Select
                label="Modalidade do limite adicional"
                selectedKey={limitType}
                onSelectionChange={(key) => setLimitType(key as 'limited' | 'unlimited')}
              >
                <SelectItem id="limited">Limitado</SelectItem>
                <SelectItem id="unlimited">Ilimitado</SelectItem>
              </Select>
            </div>
            {limitType === 'limited' ? (
              <div className="w-48">
                <Input
                  label="Unidades adicionais por ciclo"
                  value={additional}
                  onChange={setAdditional}
                  inputDir="ltr"
                />
              </div>
            ) : null}
            <Button onClick={() => mutation.mutate()} disabled={mutation.isPending}>
              {mutation.isPending ? 'Salvando…' : 'Salvar configuração'}
            </Button>
          </div>
          {settings.commercialEligibility.maxOverageUnits !== null ? (
            <p className="text-body-regular text-text-tertiary">
              Teto comercial do plano: {settings.commercialEligibility.maxOverageUnits} unidades por ciclo.
            </p>
          ) : null}
        </>
      )}
      {error ? (
        <p role="alert" className="text-body-regular text-text-error-primary">
          {error}
        </p>
      ) : null}
      {saved ? <p className="text-body-regular text-text-secondary">Configuração salva.</p> : null}
    </div>
  )
}

export function WalletConsumptionSection({
  tenantId,
  consumption,
}: {
  readonly tenantId: string
  readonly consumption: WalletConsumption | null
}) {
  const settingsQuery = useQuery({
    queryKey: ['overage-settings', tenantId],
    queryFn: () => getOverageSettings(tenantId),
  })

  return (
    <section className="flex flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5">
      <h2 className="text-title-3-semibold text-text-primary">Franquia e excedente no ciclo</h2>
      {!consumption ? (
        <p className="text-body-regular text-text-secondary">
          Não há ciclo de cobrança vigente para apurar o consumo.
        </p>
      ) : (
        <>
          <p className="text-body-regular text-text-tertiary">
            Ciclo de {new Intl.DateTimeFormat('pt-BR').format(new Date(consumption.periodStart))} a{' '}
            {new Intl.DateTimeFormat('pt-BR').format(new Date(consumption.periodEnd))}
          </p>
          <div className="grid gap-4 md:grid-cols-3">
            <Card label="Franquia contratada" value={String(consumption.includedValidations)} />
            <Card label="Franquia consumida" value={String(consumption.confirmedUnits)} />
            <Card label="Franquia restante" value={String(consumption.remainingIncludedUnits)} />
            <Card label="Excedente consumido" value={String(consumption.overageConfirmedUnits)} />
            <Card label="Excedente reservado" value={String(consumption.overageReservedUnits)} />
            <Card
              label="Excedente ainda disponível"
              value={
                consumption.overageLimitType === 'unlimited'
                  ? 'Ilimitado'
                  : String(consumption.availableOverageUnits ?? 0)
              }
            />
          </div>
          <p className="text-body-regular text-text-secondary">
            Excedente {consumption.overageEnabled ? 'habilitado' : 'desabilitado'} · Limite adicional:{' '}
            {consumption.overageLimitType === 'unlimited' ? 'ilimitado' : consumption.overageLimitAdditional}{' '}
            unidades por ciclo.
          </p>
        </>
      )}
      {settingsQuery.isPending ? (
        <Spinner aria-label="Carregando configuração de excedente" />
      ) : settingsQuery.isError || !settingsQuery.data ? (
        <p role="alert" className="text-body-regular text-text-error-primary">
          Não foi possível carregar a configuração de excedente.
        </p>
      ) : (
        <SettingsForm tenantId={tenantId} settings={settingsQuery.data} />
      )}
    </section>
  )
}
