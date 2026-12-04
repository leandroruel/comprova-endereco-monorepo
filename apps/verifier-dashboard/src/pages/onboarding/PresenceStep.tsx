import { useState } from 'react'
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input } from '../../components/ui'

export function PresenceStep({
  websiteUrl,
  pending,
  onSave,
  onBack,
}: {
  readonly websiteUrl: string | null
  readonly pending: boolean
  readonly onSave: (websiteUrl: string) => void
  readonly onBack: () => void
}) {
  const [url, setUrl] = useState(websiteUrl ?? '')
  const [error, setError] = useState<string | null>(null)

  return (
    <Card>
      <CardHeader>
        <CardTitle>Presença digital</CardTitle>
        <CardDescription>
          Informe o site público da organização. Nenhuma análise ou integração externa é executada nesta
          etapa.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="space-y-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            try {
              const parsed = new URL(url.trim())
              if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('protocol')
            } catch {
              setError('Informe uma URL válida, incluindo http:// ou https://.')
              return
            }
            setError(null)
            onSave(url.trim())
          }}
        >
          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor="organization-website">
              URL do site
            </label>
            <Input
              id="organization-website"
              type="url"
              placeholder="https://www.empresa.com.br"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              required
            />
          </div>
          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={onBack} disabled={pending}>
              Voltar
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? 'Salvando…' : 'Salvar e continuar'}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}
