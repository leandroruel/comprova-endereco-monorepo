import { isAdminRole } from '@/api/auth'

export type PageKey =
  'home' | 'validations' | 'bulk' | 'organizations' | 'debug-nf3e-qrcode' | 'services' | 'plans'

export const PAGE_PATHS: Record<PageKey, string> = {
  home: '/',
  validations: '/validations',
  bulk: '/bulk',
  organizations: '/organizations',
  'debug-nf3e-qrcode': '/debug-nf3e-qrcode',
  services: '/services',
  plans: '/plans',
}

export const PATH_TO_PAGE: Record<string, PageKey> = {
  '/': 'home',
  '/home': 'home',
  '/validations': 'validations',
  '/bulk': 'bulk',
  '/organizations': 'organizations',
  '/debug-nf3e-qrcode': 'debug-nf3e-qrcode',
  '/services': 'services',
  '/plans': 'plans',
}

const ADMIN_PAGES: ReadonlySet<PageKey> = new Set(['services', 'plans'])

/**
 * Resolve a página que o perfil pode abrir. A mesma regra protege a renderização
 * e a sincronização da URL no App, sem criar uma autorização paralela ao backend.
 */
export const resolveAuthorizedPage = (page: PageKey, role?: string | null): PageKey =>
  ADMIN_PAGES.has(page) && !isAdminRole(role) ? 'home' : page
