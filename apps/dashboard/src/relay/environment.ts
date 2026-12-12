import {
  Environment,
  Network,
  RecordSource,
  Store,
  type FetchFunction,
  type GraphQLResponse,
} from 'relay-runtime'

/**
 * Erro de rede/execução do GraphQL.
 *
 * `code` carrega o `extensions.code` devolvido pelo servidor (por exemplo
 * `UNAUTHENTICATED` ou `FORBIDDEN`) para que a UI consiga distinguir sessão
 * ausente de falha genérica.
 */
export class RelayRequestError extends Error {
  readonly code: string | undefined
  readonly status: number | undefined

  constructor(message: string, code?: string, status?: number) {
    super(message)
    this.name = 'RelayRequestError'
    this.code = code
    this.status = status
  }
}

interface GraphQLPayload {
  readonly data?: unknown
  readonly errors?: readonly {
    readonly message: string
    readonly extensions?: { readonly code?: string }
  }[]
}

const fetchGraphQL: FetchFunction = async (params, variables) => {
  const response = await fetch('/graphql', {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: params.text, variables }),
  })

  const payload = (await response.json().catch(() => ({}))) as GraphQLPayload

  if (!response.ok) {
    throw new RelayRequestError(
      payload.errors?.[0]?.message ?? `HTTP ${response.status}`,
      payload.errors?.[0]?.extensions?.code,
      response.status,
    )
  }

  // Sem `data`, o Relay trata como erro de rede. Com `data` parcial, deixa o
  // Relay entregar os erros de campo normalmente.
  if (payload.data == null && payload.errors !== undefined && payload.errors.length > 0) {
    const first = payload.errors[0]!
    throw new RelayRequestError(first.message, first.extensions?.code, response.status)
  }

  return payload as GraphQLResponse
}

export const relayEnvironment = new Environment({
  network: Network.create(fetchGraphQL),
  store: new Store(new RecordSource()),
})

/** Descarta o cache Relay (usado no logout para não vazar dados da sessão anterior). */
export const resetRelayStore = (): void => {
  relayEnvironment.getStore().publish(new RecordSource())
}
