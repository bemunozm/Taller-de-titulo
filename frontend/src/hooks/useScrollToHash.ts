import { useEffect, useRef } from 'react'

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** Id que pide el hash (`#derechos`), o `null` si está mal codificado (p. ej. `#%E0`). */
export function readHashId(hash: string): string | null {
  try {
    return decodeURIComponent(hash.slice(1))
  } catch {
    return null
  }
}

/**
 * Lleva al ancla del hash al llegar (p. ej. `/privacy-policy#derechos` desde el perfil) y cuando cambia al usar el
 * índice. Al llegar salta directo; en los cambios posteriores se desplaza suave, salvo con `prefers-reduced-motion`.
 *
 * `aliases` traduce anclas antiguas a las actuales, para que los enlaces y códigos QR ya impresos sigan llevando
 * a la sección correcta. Un hash que no sea una ancla del documento (conocida o alias) no hace nada.
 */
export function useScrollToHash(
  hash: string,
  knownIds: readonly string[],
  aliases: Readonly<Record<string, string>> = {},
): void {
  const firstRun = useRef(true)
  const knownKey = knownIds.join('|')

  useEffect(() => {
    const isFirst = firstRun.current
    firstRun.current = false
    const requested = readHashId(hash)
    if (requested === null || requested === '') {
      return
    }
    const id = Object.hasOwn(aliases, requested) ? aliases[requested] : requested
    if (!knownKey.split('|').includes(id)) {
      return
    }
    const target = document.getElementById(id)
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: isFirst || prefersReducedMotion() ? 'auto' : 'smooth' })
    }
    // `aliases` es un objeto fijo del registro; el hash y las anclas conocidas son lo que cambia.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hash, knownKey])
}
