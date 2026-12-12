/**
 * Codifica/decodifica cursores opacos no formato `offset:N` (base64url).
 *
 * O backend GraphQL usa cursores no formato `offset:<number>` codificados em
 * base64url. Este módulo mantém a compatibilidade e permite converter entre
 * offset numérico e cursor string para a UI.
 */
export const encodeCursor = (offset: number): string =>
  btoa(`offset:${offset}`).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')

export const decodeCursor = (cursor: string | null | undefined): number => {
  if (typeof cursor !== 'string') return 0
  return decodeCursorInternal(cursor)
}

function decodeCursorInternal(cursor: string): number {
  try {
    const decoded = atob(cursor.replace(/-/g, '+').replace(/_/g, '/'))
    const match = decoded.match(/^offset:(\d+)$/)
    const offsetStr = match?.[1]
    return offsetStr ? Number.parseInt(offsetStr, 10) : 0
  } catch {
    return 0
  }
}

/**
 * Converte o `offset` atual e `pageSize` nos parâmetros `first`/`after`
 * para a query Relay.
 *
 * - Primeira página (offset = 0): `first = pageSize`, `after = undefined`
 * - Páginas seguintes: `first = pageSize`, `after = encodeCursor(offset)`
 */
export const offsetToCursorArgs = (
  offset: number,
  pageSize: number,
): { first: number; after: string | undefined } => {
  if (offset === 0) return { first: pageSize, after: undefined }
  return { first: pageSize, after: encodeCursor(offset) }
}

/**
 * Extrai o offset do cursor `endCursor` da página atual para navegar para
 * a próxima página. Retorna `null` se não houver próxima página.
 */
export const nextOffsetFromPageInfo = (
  pageInfo: { hasNextPage: boolean; endCursor: string | null | undefined },
): number | null => {
  if (!pageInfo.hasNextPage || pageInfo.endCursor === null || pageInfo.endCursor === undefined) return null
  return decodeCursor(pageInfo.endCursor)
}

/**
 * Extrai o offset do cursor `startCursor` da página atual para navegar para
 * a página anterior. Retorna `null` se não houver página anterior.
 */
export const prevOffsetFromPageInfo = (
  pageInfo: { hasPreviousPage: boolean; startCursor: string | null | undefined },
): number | null => {
  if (!pageInfo.hasPreviousPage || pageInfo.startCursor === null || pageInfo.startCursor === undefined) return null
  const startOffset = decodeCursor(pageInfo.startCursor)
  return Math.max(0, startOffset)
}
