/**
 * Escala monetária por moeda para integração com o provedor.
 *
 * Micros internos: 1 unidade da moeda = 1_000_000 micros.
 * Stripe: a maioria das moedas usa duas casas (divisor 10.000 = centavos), mas
 * moedas sem centavos usam a própria unidade inteira (divisor 1.000.000).
 * UGX é caso especial da Stripe: duas casas na API, porém só valores inteiros.
 */

export const ZERO_DECIMAL_CURRENCIES = new Set([
  'BIF',
  'CLP',
  'DJF',
  'GNF',
  'JPY',
  'KMF',
  'KRW',
  'MGA',
  'PYG',
  'RWF',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF',
])

/** Moedas com duas casas na Stripe, mas aceitas somente em valores inteiros. */
export const WHOLE_UNIT_TWO_DECIMAL_CURRENCIES = new Set(['UGX'])

export const isZeroDecimalCurrency = (currency: string): boolean =>
  ZERO_DECIMAL_CURRENCIES.has(currency.toUpperCase())

export const isWholeUnitCurrency = (currency: string): boolean =>
  isZeroDecimalCurrency(currency) || WHOLE_UNIT_TWO_DECIMAL_CURRENCIES.has(currency.toUpperCase())

/** Valor informado pelo provedor → micros na escala correta da moeda. */
export const providerAmountToMicros = (amount: number, currency: string): bigint => {
  const units = BigInt(Math.round(amount))
  return isZeroDecimalCurrency(currency) ? units * 1_000_000n : units * 10_000n
}

/** Micros → unidade mínima do provedor com aritmética inteira. */
export const microsToProviderUnits = (micros: bigint, currency: string): number => {
  const code = currency.toUpperCase()
  const zeroDecimal = isZeroDecimalCurrency(code)
  const divisor = zeroDecimal ? 1_000_000n : 10_000n
  const wholeUnit = isWholeUnitCurrency(code)
  if (micros % (wholeUnit ? 1_000_000n : 10_000n) !== 0n) {
    throw new Error(
      wholeUnit
        ? 'amount must be a whole number in this currency'
        : 'amount must be a multiple of 0.01 in the wallet currency',
    )
  }
  const units = micros / divisor
  if (units > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('amount exceeds the supported range')
  }
  return Number(units)
}

/** Validação do incremento permitido para a moeda, antes de qualquer persistência. */
export const isValidAmountForCurrency = (micros: bigint, currency: string): boolean =>
  isWholeUnitCurrency(currency) ? micros % 1_000_000n === 0n : micros % 10_000n === 0n
