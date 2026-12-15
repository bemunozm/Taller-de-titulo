import { useEffect, useId, useRef, type ComponentType, type SVGProps } from 'react'
import { ArrowPathIcon, ArrowTopRightOnSquareIcon, ClockIcon, MicrophoneIcon, ShieldCheckIcon, SparklesIcon } from '@heroicons/react/24/outline'
import { getKioskPrivacyNoticeParts } from '@/helpers/kioskPrivacyNotice'
import { PRIVACY_POLICY_ROUTE } from '@/helpers/privacyPolicy'
import { VISITOR_ENTER, VISITOR_PRIMARY_BUTTON, VISITOR_SECONDARY_BUTTON, VISITOR_TEXT_LINK } from '../visitorStyles'

type Icon = ComponentType<SVGProps<SVGSVGElement>>

/** Un ícono por oración del aviso, en su orden: asistente de IA, voz, datos y plazo, responsable. */
const NOTICE_ICONS: readonly [Icon, Icon, Icon, Icon] = [SparklesIcon, MicrophoneIcon, ClockIcon, ShieldCheckIcon]

interface VisitorPrivacyNoticeProps {
  houseNumber: string
  /** Tras "Continuar", mientras el navegador pide el micrófono. */
  isStarting: boolean
  onContinue: () => void
  onCancel: () => void
}

/**
 * Aviso previo al micrófono en el celular del visitante (Ley 21.719, art. 14 ter). El texto es EXACTAMENTE el del
 * kiosko fijo (`getKioskPrivacyNoticeParts`); cambia solo la presentación: tema del sistema, desplazamiento
 * normal de la página y zoom permitido. El micrófono se pide recién con "Continuar"; "Cancelar" (o Escape)
 * vuelve sin pedirlo y sin crear nada.
 */
export function VisitorPrivacyNotice({ houseNumber, isStarting, onContinue, onCancel }: VisitorPrivacyNoticeProps) {
  const titleId = useId()
  const descriptionId = useId()
  const headingRef = useRef<HTMLHeadingElement>(null)
  const parts = getKioskPrivacyNoticeParts()

  // El foco llega al título: un lector de pantalla lee el aviso antes que los botones.
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onCancel])

  return (
    <section aria-labelledby={titleId} aria-describedby={descriptionId} className={`flex flex-1 flex-col pt-6 ${VISITOR_ENTER}`}>
      <p className="text-xs font-semibold tracking-[0.14em] text-fg-muted uppercase">
        Casa <span className="font-mono tracking-normal text-fg normal-case">{houseNumber}</span>
      </p>
      <h1
        ref={headingRef}
        id={titleId}
        tabIndex={-1}
        className="mt-2 text-[1.75rem] leading-tight font-semibold tracking-[-0.02em] text-balance outline-none"
      >
        Antes de hablar con Sofía
      </h1>

      <ul id={descriptionId} role="list" className="mt-5 flex flex-col gap-4 rounded-[22px] border border-hairline bg-surface p-4 shadow-card">
        {parts.map((part, position) => {
          const PartIcon = NOTICE_ICONS[position]
          return (
            <li key={part} className="flex gap-3">
              <span className="flex size-9 flex-none items-center justify-center rounded-xl bg-selected text-accent">
                <PartIcon aria-hidden="true" className="size-5" />
              </span>
              <p className="min-w-0 text-[0.9375rem] leading-snug text-pretty text-fg [overflow-wrap:anywhere]">{part}</p>
            </li>
          )
        })}
      </ul>

      <a href={PRIVACY_POLICY_ROUTE} target="_blank" rel="noopener noreferrer" className={`mt-2 -ml-2 self-start ${VISITOR_TEXT_LINK}`}>
        Leer el aviso de privacidad completo
        <ArrowTopRightOnSquareIcon aria-hidden="true" className="size-4" />
        <span className="sr-only">(se abre en otra pestaña)</span>
      </a>

      <p className="mt-3 text-sm text-pretty text-fg-muted">
        Al continuar, tu navegador te pedirá permiso para usar el micrófono.
      </p>

      <div className="mt-4 flex flex-col gap-3">
        <button type="button" onClick={onContinue} disabled={isStarting} className={VISITOR_PRIMARY_BUTTON}>
          {isStarting ? (
            <>
              <ArrowPathIcon aria-hidden="true" className="size-5 motion-safe:animate-spin" />
              Conectando…
            </>
          ) : (
            'Continuar'
          )}
        </button>
        <button type="button" onClick={onCancel} className={VISITOR_SECONDARY_BUTTON}>
          Cancelar
        </button>
      </div>
      <p aria-live="polite" className="mt-2 min-h-5 text-center text-sm text-fg-muted">
        {isStarting ? 'Pidiendo acceso al micrófono…' : ''}
      </p>
    </section>
  )
}
