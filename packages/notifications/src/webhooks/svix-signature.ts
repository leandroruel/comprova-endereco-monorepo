import { createHmac, timingSafeEqual } from 'node:crypto'

export interface SvixHeaders {
  readonly id: string | undefined
  readonly timestamp: string | undefined
  readonly signature: string | undefined
}

export interface VerifySvixInput {
  readonly secret: string
  readonly headers: SvixHeaders
  readonly payload: Buffer | string
  /** Janela aceita entre o timestamp do provedor e o relógio local. */
  readonly toleranceSeconds?: number
  readonly now?: () => number
}

const DEFAULT_TOLERANCE_SECONDS = 5 * 60

const decodeSecret = (secret: string): Buffer | null => {
  const raw = secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret
  try {
    const decoded = Buffer.from(raw, 'base64')
    return decoded.length > 0 ? decoded : null
  } catch {
    return null
  }
}

const safeEqual = (a: Buffer, b: Buffer): boolean => {
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

/**
 * Verifica a assinatura Svix usada pelo Resend.
 *
 * O conteúdo assinado é `${id}.${timestamp}.${payload}` e o cabeçalho
 * `svix-signature` traz uma lista separada por espaços de `v1,<base64>`.
 * O segredo é base64 (com prefixo `whsec_`). A implementação é local para não
 * adicionar a dependência `svix` só por causa da verificação.
 */
export const verifySvixSignature = (input: VerifySvixInput): boolean => {
  const { id, timestamp, signature } = input.headers
  if (!id || !timestamp || !signature) return false

  const timestampSeconds = Number(timestamp)
  if (!Number.isInteger(timestampSeconds)) return false

  const nowSeconds = Math.floor((input.now ?? Date.now)() / 1000)
  const tolerance = input.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS
  if (Math.abs(nowSeconds - timestampSeconds) > tolerance) return false

  const secret = decodeSecret(input.secret)
  if (!secret) return false

  const payload = Buffer.isBuffer(input.payload) ? input.payload : Buffer.from(input.payload, 'utf8')
  const signedContent = Buffer.concat([Buffer.from(`${id}.${timestamp}.`, 'utf8'), payload])
  const expected = createHmac('sha256', secret).update(signedContent).digest()

  for (const candidate of signature.split(' ')) {
    const [version, value] = candidate.split(',', 2)
    if (version !== 'v1' || value === undefined || value.length === 0) continue
    const provided = Buffer.from(value, 'base64')
    if (safeEqual(expected, provided)) return true
  }
  return false
}
