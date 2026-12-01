import { useEffect, useState } from 'react'

/**
 * Atrasa a propagação de um valor (ex.: busca digitada) para evitar uma
 * requisição por tecla. Usado nos filtros do catálogo comercial.
 */
export function useDebouncedValue<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value)

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs)
    return () => clearTimeout(timer)
  }, [value, delayMs])

  return debounced
}
