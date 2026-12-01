/** Resolve a base URL do Better Auth sem instanciar o cliente. */
export const resolveAdminAuthBaseUrl = (url: string, isProduction: boolean): string => {
  // Em produção, nunca usa a URL configurada: as requisições de auth devem
  // cair no mesmo domínio para serem interceptadas pelo Worker, mesmo quando
  // o build herda um `.env` local apontando para localhost.
  if (isProduction || url === '' || !url.includes('localhost')) {
    return ''
  }
  try {
    const parsed = new URL(url)
    const hasAuthPath = /^\/v1\/auth\/(admin|verifier)/.test(parsed.pathname)
    if (!hasAuthPath) {
      return parsed.origin
    }
    return parsed.toString()
  } catch {
    return url
  }
}
