/** Extrai o token de convite da query string, sem aceitar valores vazios. */
export const extractInvitationToken = (search: string): string | null => {
  const token = new URLSearchParams(search).get('invitation')?.trim()
  return token ? token : null
}

/**
 * Captura o token e o remove da URL antes de qualquer renderização. O valor
 * fica apenas no estado React, evitando reenvio acidental pelo navegador.
 */
export const consumeInvitationTokenFromLocation = (): string | null => {
  if (typeof window === 'undefined') return null
  const token = extractInvitationToken(window.location.search)
  if (token === null) return null

  const url = new URL(window.location.href)
  url.searchParams.delete('invitation')
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
  return token
}
