import { useCallback, useEffect, useState } from 'react'

interface MissingParam {
  /** Hay un aviso de "no existe" que mostrar (el parámetro ya se limpió de la URL). */
  missing: boolean
  /** "Volver a la lista": cierra el aviso. */
  dismiss: () => void
}

/**
 * Un id de la URL (`?unit=`, `?family=`, `?user=`) que no existe, no es un UUID o está fuera del alcance de
 * quien mira: se avisa con un estado claro y se quita de la URL, para que recargar o volver no lo repitan.
 * `clear` debe tener identidad estable.
 */
export function useMissingParam(id: string | null, isMissing: boolean, clear: () => void): MissingParam {
  const [missing, setMissing] = useState(false)

  useEffect(() => {
    if (id === null) return
    if (isMissing) {
      setMissing(true)
      clear()
    } else {
      // Se eligió otro registro: el aviso anterior ya no corresponde.
      setMissing(false)
    }
  }, [id, isMissing, clear])

  const dismiss = useCallback(() => setMissing(false), [])
  return { missing, dismiss }
}
