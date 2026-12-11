import { Component, Suspense, type ErrorInfo, type ReactNode } from 'react'
import { Button, Card, CardContent } from '@/components/ui'

interface RelayErrorBoundaryProps {
  readonly children: ReactNode
  readonly errorFallback?: ReactNode
}

interface ErrorBoundaryState {
  readonly error: Error | null
}

/** Captura falhas de queries Relay que escapam do Suspense. */
class RelayErrorBoundary extends Component<RelayErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Relay query failed', error, info.componentStack)
  }

  render(): ReactNode {
    if (this.state.error !== null) {
      if (this.props.errorFallback !== undefined) {
        return this.props.errorFallback
      }
      return (
        <div className="mx-auto max-w-md">
          <Card>
            <CardContent className="p-10 text-center">
              <p className="text-sm text-text-error-primary">
                {this.state.error.message || 'Erro ao carregar os dados'}
              </p>
              <Button className="mt-4" onClick={() => window.location.reload()}>
                Tentar novamente
              </Button>
            </CardContent>
          </Card>
        </div>
      )
    }
    return this.props.children
  }
}

interface RelayQueryBoundaryProps {
  readonly children: ReactNode
  readonly fallback: ReactNode
  readonly errorFallback?: ReactNode
}

/**
 * Limite padrão para páginas que usam `useLazyLoadQuery`.
 *
 * O Suspense cobre o primeiro carregamento; o error boundary evita que uma
 * query com erro derrube a árvore inteira do dashboard.
 */
export function RelayQueryBoundary({ children, fallback, errorFallback }: RelayQueryBoundaryProps) {
  return (
    <RelayErrorBoundary errorFallback={errorFallback}>
      <Suspense fallback={fallback}>{children}</Suspense>
    </RelayErrorBoundary>
  )
}
