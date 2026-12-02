import { useState } from 'react'
import { authClient } from '@/api/auth'
import { Button } from '@/components/base/buttons/button'
import { Input } from '@/components/base/input/input'
import { Spinner } from '@/components/base/spinner/spinner'

export function LoginPage({ onSuccess }: { onSuccess: () => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const canSubmit = email.trim().length > 0 && password.length > 0

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setLoading(true)
    try {
      const result = await authClient.signIn.email({ email, password })
      if (result.error) throw new Error(result.error.message ?? 'Login failed')
      onSuccess()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background-full">
      <section className="w-full max-w-sm rounded-3xl border border-border-button-default bg-background-primary-default shadow-lg">
        <div className="p-8">
          <div className="mb-8 text-center">
            <span className="text-title-1-bold text-text-primary">comprova</span>
            <span className="ms-1 text-body-regular text-text-secondary">.endereco</span>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <Input
              id="email"
              label="Email"
              type="email"
              placeholder="voce@exemplo.com"
              value={email}
              onChange={setEmail}
              isRequired
              autoComplete="email"
            />

            <Input
              id="password"
              label="Senha"
              type="password"
              placeholder="••••••••"
              value={password}
              onChange={setPassword}
              isRequired
              autoComplete="current-password"
            />

            {error && (
              <p
                role="alert"
                className="rounded-xl bg-notification-error-background px-3 py-2 text-caption-1-regular text-notification-error-foreground"
              >
                {error}
              </p>
            )}

            <p className="text-center text-caption-2-regular text-text-tertiary">
              Cadastro não disponível. Solicite acesso ao administrador.
            </p>

            <Button type="submit" className="w-full" disabled={loading || !canSubmit}>
              {loading ? <Spinner size="sm" className="text-text-white" /> : 'Entrar'}
            </Button>
          </form>
        </div>
      </section>
    </div>
  )
}
