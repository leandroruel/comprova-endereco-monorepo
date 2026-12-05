import { useState, useCallback } from 'react'
import { authClient } from '@/api/auth'
import { Button, Card, CardContent, Input, Spinner } from '@/components/ui'
import { RiErrorWarningLine as AlertCircle } from '@remixicon/react'

interface LoginPageProps {
  onSuccess: () => void
}

export function LoginPage({ onSuccess }: LoginPageProps) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const canSubmit = email.trim().length > 0 && password.length > 0

  const handleSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault()
      setError(null)
      setLoading(true)
      try {
        const result = await authClient.signIn.email({ email, password })
        if (result.error) throw new Error(result.error.message ?? 'Login falhou')
        onSuccess()
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Falha na autenticação')
      } finally {
        setLoading(false)
      }
    },
    [email, password, onSuccess],
  )

  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <Card className="w-full max-w-sm border-border/60 shadow-lg">
        <CardContent className="p-8">
          <div className="mb-8 text-center">
            <span className="text-2xl font-bold tracking-tight">comprova</span>
            <span className="ml-1 text-sm text-muted-foreground">.endereco</span>
            <p className="mt-2 text-sm text-muted-foreground">Verifier Dashboard</p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground" htmlFor="email">
                E-mail
              </label>
              <Input
                id="email"
                type="email"
                placeholder="voce@exemplo.com"
                value={email}
                onChange={(value) => setEmail(value)}
                required
                autoComplete="email"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground" htmlFor="password">
                Senha
              </label>
              <Input
                id="password"
                type="password"
                placeholder="••••••••"
                value={password}
                onChange={(value) => setPassword(value)}
                required
                autoComplete="current-password"
              />
            </div>

            {error && (
              <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 flex items-center gap-2">
                <AlertCircle className="h-4 w-4" /> {error}
              </p>
            )}

            <Button type="submit" className="w-full" disabled={loading || !canSubmit}>
              {loading ? <Spinner /> : 'Entrar'}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  )
}
