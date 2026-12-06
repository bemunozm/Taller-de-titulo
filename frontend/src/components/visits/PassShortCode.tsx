import { CheckIcon, ClipboardDocumentIcon } from '@heroicons/react/24/outline'
import { useEffect, useState } from 'react'
import { toast } from 'react-toastify'
import { formatShortCode } from '@/helpers/shortCode'

/** Cuánto se muestra el visto de "copiado" antes de volver al ícono de copiar. */
const COPIED_FEEDBACK_MS = 2_000

interface PassShortCodeProps {
  /** El código corto de la visita (`visit.shortCode`), con o sin guion. */
  code: string
}

/**
 * El código para dictar, bajo el QR del pase: "O DICTA ESTE CÓDIGO" y las 8
 * letras agrupadas (`K7MQ-2RX9`) con un botón para copiarlo. Va sobre el fondo
 * oscuro del pase. Funciona donde el QR no se puede leer: portería y kiosko.
 */
export function PassShortCode({ code }: PassShortCodeProps) {
  const [copied, setCopied] = useState(false)
  const formatted = formatShortCode(code)

  useEffect(() => {
    if (!copied) return undefined
    const timer = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS)
    return () => clearTimeout(timer)
  }, [copied])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(formatted)
      setCopied(true)
    } catch {
      toast.error('No pudimos copiar el código. Escríbelo a mano.')
    }
  }

  return (
    <div className="flex flex-col items-center gap-1.5">
      <p className="text-[10.5px] font-semibold tracking-[0.09em] text-[#9cc3e2]">O DICTA ESTE CÓDIGO</p>
      <div className="flex items-center gap-2.5">
        <p className="font-mono text-[28px] leading-none font-bold tracking-[0.08em] text-white">{formatted}</p>
        <button
          type="button"
          aria-label={copied ? 'Código copiado' : 'Copiar el código'}
          onClick={() => void copy()}
          className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-white/13 text-white transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white pointer-fine:hover:bg-white/20 motion-reduce:transition-none motion-reduce:active:scale-100"
        >
          {copied ? (
            <CheckIcon aria-hidden="true" className="size-[18px] text-pass-tone-success" strokeWidth={2.6} />
          ) : (
            <ClipboardDocumentIcon aria-hidden="true" className="size-[18px]" />
          )}
        </button>
      </div>
      <span role="status" className="sr-only">
        {copied ? 'Código copiado' : ''}
      </span>
    </div>
  )
}
