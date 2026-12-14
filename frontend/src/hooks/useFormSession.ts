import { useState } from 'react'

interface FormSession<T> {
  /** Destino que se muestra; se conserva mientras la hoja se cierra para no vaciarla a mitad de la animación. */
  target: T
  /** Cambia en cada apertura: úsalo como `key` del cuerpo del formulario para montarlo de nuevo. */
  key: number
  isOpen: boolean
}

/**
 * Una sesión por apertura de un formulario en hoja. `target` pasa a `null` al cerrar y vuelve con un
 * valor al abrir. Reabrir con el MISMO objeto (una constante compartida como `{ mode: 'create' }`)
 * también cuenta como apertura nueva, así que el cuerpo se monta de nuevo y su estado, incluida la
 * `Idempotency-Key`, no se arrastra de un intento a otro.
 */
export function useFormSession<T extends object>(target: T | null): { target: T; key: number } | null {
  const [session, setSession] = useState<FormSession<T> | null>(null)

  if (target === null) {
    if (session?.isOpen) setSession({ ...session, isOpen: false })
  } else if (!session || !session.isOpen || session.target !== target) {
    setSession({ target, key: (session?.key ?? 0) + 1, isOpen: true })
  }

  return session ? { target: session.target, key: session.key } : null
}
