import { useState } from 'react'
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input } from '../../components/ui'
import type { OnboardingOrganization } from '../../api/client'

export function CompanyStep({
  organization,
  pending,
  onSave,
}: {
  readonly organization: OnboardingOrganization
  readonly pending: boolean
  readonly onSave: (input: { name: string; legalName: string | null; document: string | null }) => void
}) {
  const [name, setName] = useState(organization.name)
  const [legalName, setLegalName] = useState(organization.legalName ?? '')
  const [document, setDocument] = useState(organization.document ?? '')
  const [error, setError] = useState<string | null>(null)

  return (
    <Card>
      <CardHeader>
        <CardTitle>Dados da empresa</CardTitle>
        <CardDescription>
          Revise os dados cadastrados pelo administrador. Plano, status e identificadores não podem ser
          alterados.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="space-y-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            if (!name.trim()) {
              setError('Informe o nome fantasia da organização.')
              return
            }
            setError(null)
            onSave({
              name: name.trim(),
              legalName: legalName.trim() || null,
              document: document.trim() || null,
            })
          }}
        >
          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor="company-name">
              Nome fantasia
            </label>
            <Input
              id="company-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
            />
          </div>
          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor="company-legal-name">
              Razão social
            </label>
            <Input
              id="company-legal-name"
              value={legalName}
              onChange={(event) => setLegalName(event.target.value)}
            />
          </div>
          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor="company-document">
              Documento empresarial
            </label>
            <Input
              id="company-document"
              value={document}
              onChange={(event) => setDocument(event.target.value)}
            />
          </div>
          <div className="rounded-lg bg-muted p-3 text-sm text-muted-foreground">
            Região de dados: {organization.dataRegion} · Versão dos termos: {organization.termsVersion ?? '—'}
          </div>
          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <Button type="submit" disabled={pending}>
            {pending ? 'Salvando…' : 'Salvar e continuar'}
          </Button>
        </form>
      </CardContent>
    </Card>
  )
}
