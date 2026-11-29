'use client'

import { useCallback, useState } from 'react'
import { useQuery, useMutation } from '@tanstack/react-query'
import { getPlans, type PlanDto, createPlan, type CreatePlanInput } from '@/api/client'
import type { SessionUser } from '@/api/auth'
import { DataGrid, type DataGridColumn } from '@/components/application/data-grid/data-grid'
import { Button } from '@/components/ui'
import { Input } from '@/components/ui'
import { Modal, ModalBody, ModalFooter, ModalHeader } from '@/components/base/modal/modal'
import { Card, CardContent } from '@/components/ui'
import { Plus, RefreshCw } from 'lucide-react'
import { useAlerts } from '@/components/base/alert/alert-context'
import { Label } from '@/components/base/input/label'

interface PlansPageProps {
  user?: SessionUser
}

export default function PlansPage({ user }: PlansPageProps) {
  const { add } = useAlerts()
  const [createOpen, setCreateOpen] = useState(false)
  const [form, setForm] = useState<CreatePlanInput>({
    name: '',
    description: '',
    providerName: 'stripe',
    monthlyPriceMicros: 0,
    interval: 'month',
    intervalCount: 1,
    trialPeriodDays: 0,
  })
  const [priceReais, setPriceReais] = useState(0)
  const [isCreating, setIsCreating] = useState(false)

  const query = useQuery({
    queryKey: ['plans'],
    queryFn: getPlans,
  })

  const plans = query.data?.plans ?? []

  const createMutation = useMutation({
    mutationFn: (input: CreatePlanInput) => createPlan(input),
    onSuccess: () => {
      setIsCreating(false)
      setCreateOpen(false)
      setForm({
        name: '',
        description: '',
        providerName: 'stripe',
        monthlyPriceMicros: 0,
        interval: 'month',
        intervalCount: 1,
        trialPeriodDays: 0,
      })
      setPriceReais(0)
      query.refetch()
      add({ variant: 'info', title: 'Plano criado', message: 'O plano foi cadastrado com sucesso.' })
    },
    onError: (error: Error) => {
      setIsCreating(false)
      setCreateOpen(false)
      add({ variant: 'error', title: 'Erro ao criar plano', message: error.message })
    },
  })

  const handleChange = useCallback((key: keyof CreatePlanInput, value: string | number) => {
    setForm((prev) => ({ ...prev, [key]: value }))
  }, [])

  const handlePriceChange = useCallback((value: string) => {
    setPriceReais(Number(value) || 0)
  }, [])

  const handleSubmit = useCallback(
    (event: React.FormEvent) => {
      event.preventDefault()
      setIsCreating(true)
      createMutation.mutate({
        ...form,
        monthlyPriceMicros: Math.round(priceReais * 1_000_000),
      } as CreatePlanInput)
    },
    [form, priceReais, createMutation],
  )

  const columns: DataGridColumn<PlanDto>[] = [
    { key: 'name', header: 'Nome', width: 220 },
    { key: 'slug', header: 'Slug', width: 150 },
    { key: 'currency', header: 'Moeda', width: 80 },
    {
      key: 'monthlyPriceMicros',
      header: 'Preço mensal',
      width: 140,
      format: (value) => {
        const v = Number(value ?? 0)
        return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v / 1_000_000)
      },
    },
    { key: 'interval', header: 'Intervalo', width: 100 },
    {
      key: 'isActive',
      header: 'Ativo',
      width: 80,
      format: (value) => (value ? 'Sim' : 'Não'),
    },
    { key: 'createdAt', header: 'Criado em', width: 150 },
  ]

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-title-2-medium">Planos de billing</h2>
          <p className="text-text-secondary">
            Cadastre e gerencie os planos de assinatura do serviço de comprovação de endereço.
          </p>
        </div>
        <Button onClick={() => setCreateOpen(true)}>
          <Plus size={16} /> Novo plano
        </Button>
      </div>

      <Card>
        <CardContent className="p-4">
          <DataGrid<PlanDto> data={plans} columns={columns} getRowId={(row) => row.id} />
        </CardContent>
      </Card>

      <Modal isOpen={createOpen} onClose={() => setCreateOpen(false)}>
        <ModalHeader>Novo plano de billing</ModalHeader>
        <ModalBody>
          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="plan-name">Nome do plano</Label>
                <Input
                  id="plan-name"
                  name="name"
                  value={form.name}
                  onChange={(e) => handleChange('name', e.target.value)}
                  placeholder="ex: Plano Mensal Básico"
                  required
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="plan-description">Descrição</Label>
                <Input
                  id="plan-description"
                  name="description"
                  value={form.description}
                  onChange={(e) => handleChange('description', e.target.value)}
                  placeholder="ex: Até 1.000 validações por mês"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="plan-provider">Provedor</Label>
                <select
                  id="plan-provider"
                  name="providerName"
                  value={form.providerName}
                  onChange={(e) => handleChange('providerName', e.target.value)}
                  className="flex h-10 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="stripe">Stripe</option>
                </select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="plan-price">Preço mensal (BRL)</Label>
                <Input
                  id="plan-price"
                  name="monthlyPriceMicros"
                  type="number"
                  min="0"
                  step="any"
                  value={String(priceReais)}
                  onChange={(e) => handlePriceChange(e.target.value)}
                  placeholder="ex: 149,99"
                  required
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="plan-interval">Intervalo</Label>
                <select
                  id="plan-interval"
                  name="interval"
                  value={form.interval}
                  onChange={(e) => handleChange('interval', e.target.value)}
                  className="flex h-10 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="month">Mensal</option>
                  <option value="year">Anual</option>
                </select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="plan-interval-count">Repetir a cada (N intervalos)</Label>
                <Input
                  id="plan-interval-count"
                  name="intervalCount"
                  type="number"
                  min="1"
                  value={String(form.intervalCount)}
                  onChange={(e) => handleChange('intervalCount', Number(e.target.value))}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="plan-trial-days">Período de teste (dias)</Label>
                <Input
                  id="plan-trial-days"
                  name="trialPeriodDays"
                  type="number"
                  min="0"
                  value={String(form.trialPeriodDays)}
                  onChange={(e) => handleChange('trialPeriodDays', Number(e.target.value))}
                />
              </div>
            </div>
            <p className="text-text-tertiary text-caption-1-semibold">
              O produto e o preço serão sincronizados automaticamente com o provedor (Stripe).
            </p>
            <ModalFooter>
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
                Cancelar
              </Button>
              <Button type="submit" disabled={isCreating}>
                {isCreating ? <RefreshCw className="animate-spin mr-2" size={14} /> : null}
                Criar plano
              </Button>
            </ModalFooter>
          </form>
        </ModalBody>
      </Modal>
    </div>
  )
}
