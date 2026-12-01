import { vi } from 'vitest'

export interface RecordedRequest {
  readonly method: string
  readonly path: string
  readonly body?: unknown
}

type MockFetchHandler = (request: RecordedRequest) => Response | undefined | Promise<Response | undefined>

export const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

const toRecordedRequest = (input: string | URL | Request, init?: RequestInit): RecordedRequest => {
  const rawUrl = typeof input === 'string' || input instanceof URL ? input : input.url
  const url = new URL(String(rawUrl), 'http://dashboard.test')
  const method = (init?.method ?? 'GET').toUpperCase()
  const body =
    typeof init?.body === 'string' && init.body !== '' ? (JSON.parse(init.body) as unknown) : undefined
  return {
    method,
    // O proxy usa `/api` quando VITE_API_URL não está definido (CI/produção),
    // enquanto o ambiente local pode usar base vazia. As rotas mockadas são as
    // mesmas nos dois casos: normalize o prefixo antes de despachar/assertar.
    path: `${url.pathname.replace(/^\/api(?=\/)/, '')}${url.search}`,
    ...(body !== undefined ? { body } : {}),
  }
}

/**
 * Backend local dos testes de página. O histórico é derivado do spy, sem uma
 * lista mutável paralela; cada leitura retorna um novo array imutável por convenção.
 */
export const mockFetch = (handler: MockFetchHandler): (() => RecordedRequest[]) => {
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const request = toRecordedRequest(input, init)
    const response = await handler(request)
    if (response === undefined) {
      throw new Error(`Requisição não mockada: ${request.method} ${request.path}`)
    }
    return response
  })
  vi.stubGlobal('fetch', fetchMock)

  return () => fetchMock.mock.calls.map(([input, init]) => toRecordedRequest(input, init))
}

/** Promise controlada pelo teste sem variáveis mutáveis de release. */
export const deferred = <T>(value: T) => {
  const resolve = vi.fn()
  const promise = new Promise<T>((resolvePromise) => {
    resolve.mockImplementation(resolvePromise)
  })
  return { promise, release: () => resolve(value) }
}
