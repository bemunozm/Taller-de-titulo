import { CheckIcon } from '@heroicons/react/16/solid'
import clsx from 'clsx'
import { useEffect, useRef } from 'react'

interface InlineConfirmProps {
  /** Lo que se logró ("Vehículo registrado"); `null` deja la línea vacía y oculta. */
  message: string | null
  className?: string
}

/**
 * Confirmación en el lugar, sin aviso flotante: una línea con visto que se anuncia a quien usa lector de
 * pantalla. El contenedor `role="status"` está siempre en el árbol para que el cambio de texto se anuncie.
 * Al aparecer se hace visible dentro de la zona con scroll (`nearest`: solo se mueve lo necesario), para que no
 * quede fuera de pantalla si la persona había bajado en la lista.
 */
export function InlineConfirm({ message, className }: InlineConfirmProps) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (message) ref.current?.scrollIntoView?.({ block: 'nearest' })
  }, [message])

  return (
    <div ref={ref} role="status" className={clsx('empty:hidden', className)}>
      {message ? (
        <p className="flex items-center gap-2 text-sm font-semibold text-success motion-safe:animate-char-in">
          <CheckIcon aria-hidden="true" className="size-4 shrink-0" />
          {message}
        </p>
      ) : null}
    </div>
  )
}
