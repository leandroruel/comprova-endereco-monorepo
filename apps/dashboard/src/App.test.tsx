import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import App from './App'

const authState = vi.hoisted(() => ({ role: 'user' }))
const routeSpies = vi.hoisted(() => ({ home: vi.fn(), services: vi.fn(), plans: vi.fn() }))

vi.mock('@/api/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/auth')>()
  return {
    ...actual,
    authClient: {
      useSession: () => ({
        data: { user: { name: 'Usuário Teste', role: authState.role } },
        isPending: false,
      }),
      getSession: vi.fn(),
      signOut: vi.fn(),
    },
  }
})

vi.mock('@/components/layout', () => ({
  DashboardLayout: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))

vi.mock('@/pages/Home', () => ({
  default: () => {
    routeSpies.home()
    return <div>Dashboard inicial</div>
  },
}))

vi.mock('@/pages/Services', () => ({
  default: () => {
    routeSpies.services()
    return <div>Página administrativa de serviços</div>
  },
}))

vi.mock('@/pages/Plans', () => ({
  default: () => {
    routeSpies.plans()
    return <div>Página administrativa de planos</div>
  },
}))

const openAt = async (path: string, role: string) => {
  authState.role = role
  window.history.replaceState(null, '', path)
  await render(<App />)
}

afterEach(() => {
  window.history.replaceState(null, '', '/')
  authState.role = 'user'
  routeSpies.home.mockClear()
  routeSpies.services.mockClear()
  routeSpies.plans.mockClear()
})

describe('App — autorização das páginas administrativas', () => {
  it('permite que administrador acesse /services pela URL', async () => {
    await openAt('/services', 'admin')

    await expect.element(page.getByText('Página administrativa de serviços')).toBeVisible()
    expect(window.location.pathname).toBe('/services')
    expect(routeSpies.services).toHaveBeenCalled()
    expect(page.getByText('Dashboard inicial')).not.toBeInTheDocument()
  })

  it('permite que administrador acesse /plans pela URL', async () => {
    await openAt('/plans', 'admin')

    await expect.element(page.getByText('Página administrativa de planos')).toBeVisible()
    expect(window.location.pathname).toBe('/plans')
    expect(routeSpies.plans).toHaveBeenCalled()
    expect(page.getByText('Dashboard inicial')).not.toBeInTheDocument()
  })

  it('redireciona usuário comum de /services para o Dashboard inicial sem renderizar Serviços', async () => {
    await openAt('/services', 'user')

    await expect.element(page.getByText('Dashboard inicial')).toBeVisible()
    await expect.poll(() => window.location.pathname).toBe('/')
    expect(routeSpies.services).not.toHaveBeenCalled()
    expect(page.getByText('Página administrativa de serviços')).not.toBeInTheDocument()
  })

  it('redireciona usuário comum de /plans para o Dashboard inicial sem renderizar Planos', async () => {
    await openAt('/plans', 'user')

    await expect.element(page.getByText('Dashboard inicial')).toBeVisible()
    await expect.poll(() => window.location.pathname).toBe('/')
    expect(routeSpies.plans).not.toHaveBeenCalled()
    expect(page.getByText('Página administrativa de planos')).not.toBeInTheDocument()
  })
})
