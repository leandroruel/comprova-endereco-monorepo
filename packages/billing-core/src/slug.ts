import { BillingError } from './errors.js'

/**
 * Gera um slug estável a partir de um texto livre.
 *
 * A normalização Unicode (NFD + remoção de diacríticos) evita que nomes
 * acentuados percam letras: "Validação" → "validacao" (e não "validao").
 */
export const slugify = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')

/**
 * Normaliza um slug explícito ou derivado do nome. Rejeita resultado vazio.
 */
export const normalizeSlug = (slug: string | undefined, fallbackName: string): string => {
  const normalized = slugify((slug ?? fallbackName).trim())
  if (normalized === '') {
    throw new BillingError('validation', 'Name does not produce a valid slug')
  }
  return normalized
}
