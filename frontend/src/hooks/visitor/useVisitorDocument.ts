import { useEffect } from 'react'

function setMeta(name: string, content: string): () => void {
  const element = document.createElement('meta')
  element.name = name
  element.content = content
  document.head.appendChild(element)
  return () => element.remove()
}

/**
 * Cabecera de la página pública del visitante mientras está montada:
 * - `referrer: no-referrer`: la dirección lleva el token del afiche y no debe viajar a terceros;
 * - `robots: noindex`: no es una página para buscadores;
 * - título propio (el nombre del condominio, cuando se conoce).
 */
export function useVisitorDocument(condominiumName: string | null): void {
  useEffect(() => {
    const removeReferrer = setMeta('referrer', 'no-referrer')
    const removeRobots = setMeta('robots', 'noindex, nofollow')
    return () => {
      removeReferrer()
      removeRobots()
    }
  }, [])

  useEffect(() => {
    const previous = document.title
    document.title = condominiumName ? `Acceso · ${condominiumName}` : 'Acceso · Vigilia'
    return () => {
      document.title = previous
    }
  }, [condominiumName])
}
