import { CheckIcon, QrCodeIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useEffect, useRef } from 'react'
import { formatCheckTime } from '@/helpers/scanVerdict'
import type { RegisteredCheck } from '@/hooks/qrScannerMachine'
import { SCAN_RETURN_MS } from '@/hooks/useQrScanner'
import { BIG_ACTION_PRIMARY } from './scannerStyles'

interface ScanRegisteredProps {
  registered: RegisteredCheck
  /** "Escanear otro ahora": no espera a que la cámara vuelva sola. */
  onContinue: () => void
  className?: string
}

function describeRegistered({ kind, visitorName, at, remainingUses }: RegisteredCheck): string {
  const parts = [visitorName, formatCheckTime(at)]
  if (kind === 'check-in' && remainingUses !== null) {
    parts.push(remainingUses === 1 ? 'le queda 1 ingreso' : `le quedan ${remainingUses} ingresos`)
  }
  return parts.join(' · ')
}

/**
 * Confirmación de una entrada o salida registrada. La cámara vuelve sola a
 * buscar a los 3 segundos; la barra muestra cuánto falta.
 */
export function ScanRegistered({ registered, onContinue, className }: ScanRegisteredProps) {
  const titleRef = useRef<HTMLHeadingElement>(null)
  const seconds = Math.round(SCAN_RETURN_MS / 1000)

  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true })
  }, [])

  return (
    <div className={clsx('flex flex-col gap-3.5', className)}>
      <div role="status" aria-live="polite" className="flex flex-col items-center gap-2.5 pt-3.5 pb-1.5 text-center">
        <span aria-hidden="true" className="flex size-[68px] items-center justify-center rounded-full bg-success text-bg">
          <CheckIcon className="size-9" strokeWidth={2.6} />
        </span>
        <h2 ref={titleRef} tabIndex={-1} className="text-[22px] leading-tight font-semibold text-fg outline-none">
          {registered.kind === 'check-in' ? 'Entrada registrada' : 'Salida registrada'}
        </h2>
        <p className="text-sm text-fg-muted">{describeRegistered(registered)}</p>
      </div>

      <div className="flex flex-col gap-1.5">
        <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-surface-2 motion-reduce:hidden">
          <div className="h-full origin-left animate-countdown-fill rounded-full bg-success motion-reduce:animate-none" />
        </div>
        <p className="text-center text-xs text-fg-muted">La cámara vuelve sola en {seconds} segundos</p>
      </div>

      <button type="button" className={BIG_ACTION_PRIMARY} onClick={onContinue}>
        <QrCodeIcon aria-hidden="true" className="size-5" strokeWidth={2.2} />
        Escanear otro ahora
      </button>
    </div>
  )
}
