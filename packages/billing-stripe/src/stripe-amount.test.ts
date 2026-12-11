import { describe, expect, it } from 'vitest'
import { microsToProviderUnits } from './stripe-provider.js'

describe('microsToProviderUnits', () => {
  it('converte BRL em centavos', () => {
    expect(microsToProviderUnits(100_000_000n, 'BRL')).toBe(10_000)
  })

  it('converte moedas sem centavos em unidades inteiras, sem multiplicar por 100', () => {
    expect(microsToProviderUnits(10_000_000n, 'JPY')).toBe(10)
    expect(microsToProviderUnits(1_000_000n, 'KRW')).toBe(1)
  })

  it('rejeita valor fracionado em moeda sem centavos', () => {
    expect(() => microsToProviderUnits(1_500_000n, 'JPY')).toThrow('zero-decimal')
  })

  it('rejeita valor que não é múltiplo de 0,01 em moedas com centavos', () => {
    expect(() => microsToProviderUnits(100_000_001n, 'BRL')).toThrow()
  })
})
