import { isAdminRole } from '@/api/auth'

export type PageKey =
  | 'home'
  | 'validations'
  | 'bulk'
  | 'organizations'
  | 'organization-detail'
  | 'debug-nf3e-qrcode'
  | 'services'
  | 'plans'

export const PAGE_PATHS: Record<PageKey, string> = {
  home: '/',
  validations: '/validations',
  bulk: '/bulk',
  organizations: '/organizations',
  'organization-detail': '/organizations',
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

const ADMIN_PAGES: ReadonlySet<PageKey> = new Set([
  'organizations',
  'organization-detail',
  'services',
  'plans',
])

export interface ResolvedLocation {
  readonly page: PageKey
  readonly organizationId: string | null
}

export const resolveLocation = (pathname: string): ResolvedLocation => {
  const direct = PATH_TO_PAGE[pathname]
  if (direct) return { page: direct, organizationId: null }
  const match = /^\/organizations\/([0-9a-fA-F-]{36})\/?$/.exec(pathname)
  return match?.[1]
    ? { page: 'organization-detail', organizationId: match[1] }
    : { page: 'home', organizationId: null }
}

export const pathForPage = (page: PageKey, organizationId: string | null): string =>
  page === 'organization-detail' && organizationId !== null
    ? `/organizations/${organizationId}`
    : PAGE_PATHS[page]

/**
 * Resolve a página que o perfil pode abrir. A mesma regra protege a renderização
 * e a sincronização da URL no App, sem criar uma autorização paralela ao backend.
 */
export const resolveAuthorizedPage = (page: PageKey, role?: string | null): PageKey =>
  ADMIN_PAGES.has(page) && !isAdminRole(role) ? 'home' : page
