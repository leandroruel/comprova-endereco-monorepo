import { page } from 'vitest/browser'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render as renderRaw } from 'vitest-browser-react'
import { AppProviders } from '@/test-utils/app-providers'
import { THEME_STORAGE_KEY } from '@/components/application/theme/theme-toggle'
import { DashboardLayout } from './layout'

const render = (ui: Parameters<typeof renderRaw>[0]) => renderRaw(<AppProviders>{ui}</AppProviders>)

afterEach(() => {
  document.documentElement.classList.remove('dark')
  window.localStorage.removeItem(THEME_STORAGE_KEY)
})

const userMenu = () => page.getByRole('button', { name: 'Menu do usuário' })

describe('DashboardLayout', () => {
  it('renderiza a navegação lateral', async () => {
    await render(
      <DashboardLayout userRole="user">
        <div>conteúdo da página</div>
      </DashboardLayout>,
    )

    await expect.element(page.getByText('conteúdo da página', { exact: true })).toBeVisible()
    await expect.element(page.getByRole('row', { name: 'Validations' })).toBeVisible()
    await expect.element(page.getByRole('row', { name: 'Bulk Search' })).toBeVisible()
    await expect.element(page.getByText('Sandbox', { exact: true })).toBeVisible()
    await expect(page.getByText('Admin tools', { exact: true })).not.toBeInTheDocument()
    await expect(page.getByText('Administration', { exact: true })).not.toBeInTheDocument()
  })

  it('omite o item NF3 QRCode Debugger quando o usuário não é admin', async () => {
    await render(<DashboardLayout userRole="user">conteúdo</DashboardLayout>)

    await expect.element(page.getByRole('row', { name: 'Validations' })).toBeVisible()
    await expect.element(page.getByRole('row', { name: 'Bulk Search' })).toBeVisible()
    await expect(page.getByRole('row', { name: 'NF3 QRCode Debugger' })).not.toBeInTheDocument()
    await expect(page.getByRole('row', { name: 'Organizations' })).not.toBeInTheDocument()
    await expect(page.getByRole('row', { name: 'Services' })).not.toBeInTheDocument()
    await expect(page.getByRole('row', { name: 'Plans & Billing' })).not.toBeInTheDocument()
  })

  it('mostra o item NF3 QRCode Debugger quando o usuário é admin', async () => {
    await render(<DashboardLayout userRole="admin">conteúdo</DashboardLayout>)

    await expect.element(page.getByText('Admin tools', { exact: true })).toBeVisible()
    await expect.element(page.getByText('Administration', { exact: true })).toBeVisible()
    await expect.element(page.getByText('Sandbox', { exact: true })).toBeVisible()
    await expect.element(page.getByRole('row', { name: 'NF3 QRCode Debugger' })).toBeVisible()
    await expect.element(page.getByRole('row', { name: 'Organizations' })).toBeVisible()
  })

  it('expande e recolhe as seções com seus subitens', async () => {
    await render(<DashboardLayout userRole="admin">conteúdo</DashboardLayout>)

    const section = page.getByRole('row', { name: /Administration/ })
    const collapse = section.getByRole('button')
    await expect.element(section).toHaveAttribute('aria-expanded', 'true')
    await expect.element(page.getByRole('row', { name: 'Services' })).toBeVisible()
    await collapse.click()

    await expect.element(section).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByRole('row', { name: 'Services' })).not.toBeInTheDocument()

    await section.getByRole('button').click()
    await expect.element(page.getByRole('row', { name: 'Services' })).toBeVisible()
  })

  it('navega para Services e Planos pelo menu administrativo', async () => {
    const onNavigate = vi.fn()
    await render(
      <DashboardLayout userRole="admin" onNavigate={onNavigate}>
        conteúdo
      </DashboardLayout>,
    )

    await page.getByRole('row', { name: 'Services' }).click()
    expect(onNavigate).toHaveBeenLastCalledWith('services')

    await page.getByRole('row', { name: 'Plans & Billing' }).click()
    expect(onNavigate).toHaveBeenLastCalledWith('plans')
  })

  it('identifica o usuário no gatilho do menu e alterna o estado acessível', async () => {
    await render(<DashboardLayout userEmail="ana.souza@empresa.com">conteúdo</DashboardLayout>)

    const trigger = userMenu()
    await expect.element(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect.element(trigger.getByText('ana.souza', { exact: true })).toBeVisible()
    await expect.element(trigger.getByText('ana.souza@empresa.com', { exact: true })).toBeVisible()
    await expect.element(trigger.getByText('A', { exact: true })).toBeVisible()

    const triggerEl = trigger.element()
    await trigger.click()

    await expect.poll(() => triggerEl.getAttribute('aria-expanded')).toBe('true')
  })

  it('gira a seta do menu ao abrir e ao fechar', async () => {
    await render(<DashboardLayout userEmail="ana.souza@empresa.com">conteúdo</DashboardLayout>)

    const trigger = userMenu()
    const triggerEl = trigger.element()
    const chevron = triggerEl.querySelector('[data-menu-chevron]')
    expect(chevron?.classList.contains('rotate-180')).toBe(false)

    await trigger.click()
    await expect.poll(() => chevron?.classList.contains('rotate-180')).toBe(true)

    await trigger.click()
    await expect.poll(() => chevron?.classList.contains('rotate-180')).toBe(false)
  })

  it('não altera o tema ao abrir o menu pela primeira vez', async () => {
    document.documentElement.classList.remove('dark')
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark')
    await render(<DashboardLayout userEmail="ana@empresa.com">conteúdo</DashboardLayout>)

    await userMenu().click()

    await expect.element(page.getByRole('dialog', { name: 'Menu do usuário' })).toBeVisible()
    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })

  it('cai em "Conta" quando não há e-mail', async () => {
    await render(<DashboardLayout>conteúdo</DashboardLayout>)

    const trigger = userMenu()
    await expect.element(trigger.getByText('Conta', { exact: true })).toBeVisible()
    await expect.element(trigger.getByText('C', { exact: true })).toBeVisible()
  })

  it('prefere o nome do usuário ao apelido derivado do e-mail', async () => {
    await render(
      <DashboardLayout userName="Leandro Rocha" userEmail="leandro@empresa.com">
        conteúdo
      </DashboardLayout>,
    )

    const trigger = userMenu()
    await expect.element(trigger.getByText('Leandro Rocha', { exact: true })).toBeVisible()
    await expect.element(trigger.getByText('leandro@empresa.com', { exact: true })).toBeVisible()
    await expect.element(trigger.getByText('LR', { exact: true })).toBeVisible()
    await expect(trigger.getByText('leandro', { exact: true })).not.toBeInTheDocument()
  })

  it('não usa "Conta" quando recebe nome mesmo sem e-mail', async () => {
    await render(<DashboardLayout userName="Leandro">conteúdo</DashboardLayout>)

    const trigger = userMenu()
    await expect.element(trigger.getByText('Leandro', { exact: true })).toBeVisible()
    await expect(trigger.getByText('Conta', { exact: true })).not.toBeInTheDocument()
  })

  it('abre o menu com Perfil e Configurações', async () => {
    await render(<DashboardLayout userEmail="ana@empresa.com">conteúdo</DashboardLayout>)

    await userMenu().click()
    const dialog = page.getByRole('dialog', { name: 'Menu do usuário' })
    await expect.element(dialog.getByRole('button', { name: /Perfil/ })).toBeVisible()
    await expect.element(dialog.getByRole('button', { name: /Configurações/ })).toBeVisible()
    await expect.element(dialog.getByText('Conta', { exact: true }).first()).toBeVisible()
    await expect.element(dialog.getByText('Aparência', { exact: true })).toBeVisible()
  })

  it('mostra a ação destrutiva de sair apenas quando há onLogout', async () => {
    const onLogout = vi.fn()
    await render(
      <DashboardLayout userEmail="ana@empresa.com" onLogout={onLogout}>
        conteúdo
      </DashboardLayout>,
    )

    await userMenu().click()
    await expect.element(page.getByRole('button', { name: /Perfil/ })).toBeVisible()
    await page.getByRole('button', { name: /Sair/ }).click()

    expect(onLogout).toHaveBeenCalledTimes(1)
  })

  it('omite "Sair" quando o logout não está conectado', async () => {
    await render(<DashboardLayout userEmail="ana@empresa.com">conteúdo</DashboardLayout>)

    await userMenu().click()
    await expect.element(page.getByRole('button', { name: /Perfil/ })).toBeVisible()
    await expect.element(page.getByRole('button', { name: /Sair/ })).not.toBeInTheDocument()
  })
})
