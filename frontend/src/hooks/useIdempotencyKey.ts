import { useRef, useState } from 'react'
import { newIdempotencyKey } from '@/helpers/idempotency'

export interface IdempotencyKeyHandle {
  /** La clave del intento en curso: la misma en cada reintento hasta que se rota. */
  current: () => string
  /** Clave nueva; se llama tras crear con éxito, para que un envío posterior sea otra creación. */
  rotate: () => void
}

/**
 * Una `Idempotency-Key` por intento lógico de creación. Se genera al montar (los formularios montan un
 * cuerpo nuevo en cada apertura), así que cerrar y volver a abrir da una clave distinta, y reintentar
 * tras un error reenvía la misma, cambien o no los datos.
 */
export function useIdempotencyKey(): IdempotencyKeyHandle {
  const [initialKey] = useState(newIdempotencyKey)
  const keyRef = useRef(initialKey)
  const [handle] = useState<IdempotencyKeyHandle>(() => ({
    current: () => keyRef.current,
    rotate: () => {
      keyRef.current = newIdempotencyKey()
    },
  }))
  return handle
}
