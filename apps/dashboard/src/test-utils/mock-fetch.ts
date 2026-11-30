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

/**
 * Backend local dos testes de página: registra método, URL e JSON sem rede e
 * responde apenas às rotas explicitamente tratadas pelo cenário.
 */
export const mockFetch = (handler: MockFetchHandler): RecordedRequest[] => {
  const requests: RecordedRequest[] = []

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const rawUrl = typeof input === 'string' || input instanceof URL ? input : input.url
      const url = new URL(String(rawUrl), 'http://dashboard.test')
      const method = (init?.method ?? 'GET').toUpperCase()
      const body =
        typeof init?.body === 'string' && init.body !== '' ? (JSON.parse(init.body) as unknown) : undefined
      const request: RecordedRequest = {
        method,
        path: `${url.pathname}${url.search}`,
        ...(body !== undefined ? { body } : {}),
      }
      requests.push(request)

      const response = await handler(request)
      if (response === undefined) {
        throw new Error(`Requisição não mockada: ${method} ${request.path}`)
      }
      return response
    }),
  )

  return requests
}
