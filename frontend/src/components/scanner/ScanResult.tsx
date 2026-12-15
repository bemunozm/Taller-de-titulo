import { ArrowLeftEndOnRectangleIcon, ArrowPathIcon, ArrowRightEndOnRectangleIcon, ExclamationCircleIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useEffect, useRef } from 'react'
import { PASS_LABEL_TEXT_CLASS, VisitPass } from '@/components/visits/VisitPass'
import { TEXT_BUTTON } from '@/components/visits/visitButtonStyles'
import type { ScanAction, ScanVerdict as ScanVerdictData } from '@/helpers/scanVerdict'
import { formatUnitLabel, getInitials, getVisitPassFacts } from '@/helpers/visitsView'
import type { RegisterState, ScanOutcome } from '@/hooks/qrScannerMachine'
import { useVisitPermissions } from '@/hooks/useVisitPermissions'
import type { Visit } from '@/types/index'
import { BIG_ACTION_PRIMARY, BIG_ACTION_QUIET, LINK_ACTION } from './scannerStyles'
import { ScanVerdict } from './ScanVerdict'

const ACTION_COPY: Record<ScanAction, { label: string; failure: string }> = {
  'check-in': { label: 'Registrar entrada', failure: 'No se pudo registrar la entrada' },
  'check-out': { label: 'Registrar salida', failure: 'No se pudo registrar la salida' },
}

interface ScanResultProps {
  outcome: ScanOutcome
  verdict: ScanVerdictData
  register: RegisterState
  /** La visita cambió tras un fallo: se avisa antes de ofrecer la acción nueva. */
  actionChanged?: boolean
  /** La acción nueva espera un instante: un toque reflejo no la registra. */
  actionLocked?: boolean
  onRegister: (action: ScanAction) => void
  /** "Escanear otro código": cierra el resultado y la cámara vuelve a buscar. */
  onDismiss: () => void
  /** Reintenta con el mismo código tras un error de red. */
  onRetry: () => void
  /** Abre la entrada del código escrito. */
  onManual: () => void
  /** Color de las muescas del pase: el del fondo donde está montado. */
  notchColor?: string
  className?: string
}

/**
 * Lo que sigue a una lectura: el veredicto, el pase de la visita (el mismo
 * objeto que ve el residente, con el anfitrión y su casa) y UNA acción grande.
 * El foco llega al veredicto al aparecer.
 */
export function ScanResult({
  outcome,
  verdict,
  register,
  actionChanged = false,
  actionLocked = false,
  onRegister,
  onDismiss,
  onRetry,
  onManual,
  notchColor,
  className,
}: ScanResultProps) {
  const verdictRef = useRef<HTMLDivElement>(null)
  const { canCheckIn, canCheckOut } = useVisitPermissions()

  useEffect(() => {
    verdictRef.current?.focus({ preventScroll: true })
  }, [])

  const isSaving = register.status === 'saving'
  const action = verdict.action
  const canAct = action === 'check-in' ? canCheckIn : action === 'check-out' ? canCheckOut : false

  return (
    <div className={clsx('flex flex-col gap-3.5', className)}>
      <ScanVerdict ref={verdictRef} verdict={verdict} />

      {outcome.kind === 'visit' ? (
        <ScannedPass visit={outcome.visit} readAt={outcome.readAt} dimmed={verdict.tone === 'danger'} notchColor={notchColor} />
      ) : null}

      {actionChanged ? (
        <p role="alert" className="flex items-start gap-3 rounded-[14px] border border-border bg-surface p-3 text-sm font-semibold text-fg">
          <ExclamationCircleIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-warning" />
          Esta visita cambió. Revisa antes de registrar.
        </p>
      ) : null}

      {action && !canAct ? (
        <p className="rounded-xl bg-surface-2 p-3 text-sm text-fg-muted">
          Tu cuenta no puede registrar {action === 'check-in' ? 'entradas' : 'salidas'}. Avisa a la administración.
        </p>
      ) : null}

      {action && canAct ? (
        <div className="flex flex-col gap-2">
          <button
            type="button"
            className={action === 'check-in' ? BIG_ACTION_PRIMARY : BIG_ACTION_QUIET}
            disabled={isSaving || actionLocked}
            aria-busy={isSaving}
            onClick={() => onRegister(action)}
          >
            {isSaving ? (
              'Registrando…'
            ) : (
              <>
                {action === 'check-in' ? (
                  <ArrowRightEndOnRectangleIcon aria-hidden="true" className="size-5" strokeWidth={2.2} />
                ) : (
                  <ArrowLeftEndOnRectangleIcon aria-hidden="true" className="size-5" strokeWidth={2.2} />
                )}
                {ACTION_COPY[action].label}
              </>
            )}
          </button>

          {register.status === 'error' ? (
            <div role="alert" className="flex items-start gap-3 rounded-[14px] border border-border bg-surface p-3">
              <ExclamationCircleIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-danger" />
              <p className="text-sm text-fg">
                <b className="font-semibold">{ACTION_COPY[action].failure}</b>
                <span className="block text-fg-muted">{register.message}</span>
              </p>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-col gap-1">
        {verdict.id === 'cannot-verify' ? (
          <button type="button" className={BIG_ACTION_PRIMARY} onClick={onRetry}>
            <ArrowPathIcon aria-hidden="true" className="size-5" />
            Reintentar
          </button>
        ) : null}
        {verdict.id === 'unknown-code' ? (
          <button type="button" className={LINK_ACTION} onClick={onManual}>
            Escribir el código
          </button>
        ) : null}
        <button type="button" className={clsx(TEXT_BUTTON, 'w-full')} disabled={isSaving} onClick={onDismiss}>
          Escanear otro código
        </button>
      </div>
    </div>
  )
}

interface ScannedPassProps {
  visit: Visit
  readAt: Date
  dimmed: boolean
  notchColor?: string
}

function ScannedPass({ visit, readAt, dimmed, notchColor }: ScannedPassProps) {
  const facts = getVisitPassFacts(visit, readAt)
  const hostName = visit.host?.name?.trim() || null
  const unit = formatUnitLabel(visit.family?.unit)

  return (
    <VisitPass
      size="detail"
      name={visit.visitorName}
      status={facts.status}
      when={facts.when}
      how={facts.how}
      uses={facts.uses}
      usesLabel={facts.usesLabel}
      dimmed={dimmed}
      notchColor={notchColor}
      footer={
        hostName || unit ? (
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="flex size-[34px] shrink-0 items-center justify-center rounded-full bg-white/14 text-xs font-bold text-white"
            >
              {getInitials(hostName ?? unit ?? '')}
            </span>
            <p className="min-w-0 text-[13px] leading-snug text-white">
              <b className="font-semibold">{hostName ? `Visita a ${hostName}` : 'Visita'}</b>
              {unit ? <span className={clsx('block', PASS_LABEL_TEXT_CLASS)}>{unit}</span> : null}
            </p>
          </div>
        ) : undefined
      }
    />
  )
}
