import { useEffect, useId, useRef, useState, type ComponentType, type SVGProps } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { ClockIcon, MicrophoneIcon, ShieldCheckIcon, SparklesIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/Button'
import { PrivacyPolicyDialog } from '@/components/privacy/PrivacyPolicyDialog'
import { getKioskPrivacyNoticeParts } from '@/helpers/kioskPrivacyNotice'
import { getPrivacyPolicyDisplayUrl, getPrivacyPolicyUrl } from '@/helpers/privacyPolicy'

type Icon = ComponentType<SVGProps<SVGSVGElement>>

/** Un ícono por oración del aviso (`06-avisos-y-carteles.md` §C.1), en el mismo orden: asistente IA, voz, datos y plazo, responsable. */
const NOTICE_ICONS: readonly [Icon, Icon, Icon, Icon] = [SparklesIcon, MicrophoneIcon, ClockIcon, ShieldCheckIcon]

interface KioskPrivacyNoticeProps {
  /** Casa o departamento que marcó el visitante. */
  houseNumber: string
  /** Tras "Continuar", mientras se pide el micrófono y se abre la sesión. */
  isStarting: boolean
  onContinue: () => void
  onCancel: () => void
}

/**
 * Aviso previo al micrófono del kiosko (Ley 21.719, art. 14 ter;
 * `docs/modulos/privacidad-ley-21719.md` §5.2). `getUserMedia` se pide recién
 * con "Continuar"; "Cancelar" (o Escape) vuelve al teclado sin crear sesión. Pantalla fija sin scroll de página:
 * las oraciones del aviso se reparten el alto que sobra (solo ellas se desplazarían por dentro en un equipo muy bajo).
 */
export function KioskPrivacyNotice({ houseNumber, isStarting, onContinue, onCancel }: KioskPrivacyNoticeProps) {
  const titleId = useId()
  const descriptionId = useId()
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [isPolicyOpen, setIsPolicyOpen] = useState(false)

  const noticeParts = getKioskPrivacyNoticeParts()
  const policyUrl = getPrivacyPolicyUrl()
  const displayUrl = getPrivacyPolicyDisplayUrl()

  // El foco llega al aviso: un lector de pantalla lo lee antes que los botones.
  useEffect(() => {
    headingRef.current?.focus()
  }, [])

  // Escape = Cancelar, salvo con la política abierta (ahí Escape cierra el diálogo).
  useEffect(() => {
    if (isPolicyOpen) {
      return
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCancel()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [isPolicyOpen, onCancel])

  return (
    <section aria-labelledby={titleId} aria-describedby={descriptionId} className="mx-auto flex min-h-0 w-full max-w-md flex-1 flex-col">
      {/* Encabezado */}
      <div className="shrink-0 text-center">
        <p className="font-mono text-xs font-medium tracking-[0.2em] text-blue-400 uppercase">Casa/Depto. {houseNumber}</p>
        <h2
          ref={headingRef}
          id={titleId}
          tabIndex={-1}
          className="mt-1 flex items-center justify-center gap-2 text-2xl font-semibold tracking-tight text-white focus:outline-none"
        >
          <ShieldCheckIcon aria-hidden="true" className="size-7 shrink-0 text-blue-400" />
          Antes de hablar con Sofía
        </h2>
      </div>

      {/* Aviso (§5.2) */}
      <div className="mt-3 flex min-h-0 flex-1 flex-col rounded-2xl border border-zinc-800 bg-zinc-900 p-3 shadow-xl">
        <ul id={descriptionId} role="list" className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain">
          {noticeParts.map((part, position) => {
            const PartIcon = NOTICE_ICONS[position]
            return (
              <li key={part} className="flex gap-3">
                <span className="flex size-8 flex-none items-center justify-center rounded-lg bg-blue-400/10 text-blue-400">
                  <PartIcon aria-hidden="true" className="size-5" />
                </span>
                <p className="text-sm/5 text-pretty text-zinc-100">{part}</p>
              </li>
            )
          })}
        </ul>

        {/* Política: QR para el teléfono del visitante o lectura en el kiosko */}
        <div className="mt-2 grid shrink-0 grid-cols-[auto_1fr] items-center gap-3 rounded-xl bg-white/5 p-2">
          {/* Fondo blanco fijo: el QR debe leerse también en modo oscuro. */}
          <div className="w-fit rounded-lg bg-white p-1.5 ring-1 ring-zinc-950/10">
            <QRCodeSVG
              value={policyUrl}
              size={72}
              level="M"
              role="img"
              title="Código QR del aviso de privacidad"
              aria-label="Código QR del aviso de privacidad"
            />
          </div>
          <div className="min-w-0 text-left">
            <p className="text-sm/5 font-semibold text-white">Aviso de privacidad</p>
            <p className="font-mono text-xs/4 font-medium break-all text-zinc-300">{displayUrl}</p>
            <Button outline onClick={() => setIsPolicyOpen(true)} className="mt-1 min-h-11 items-center! text-sm!">
              Ver aviso de privacidad
            </Button>
          </div>
        </div>
      </div>

      {/* Acciones */}
      <div className="mt-3 grid shrink-0 grid-cols-2 gap-3">
        <Button outline onClick={onCancel} className="min-h-14 items-center! text-lg!">
          Cancelar
        </Button>
        <Button color="blue" onClick={onContinue} disabled={isStarting} className="min-h-14 items-center! text-lg!">
          {isStarting ? 'Conectando…' : 'Continuar'}
        </Button>
      </div>
      <p aria-live="polite" className="mt-1 min-h-5 shrink-0 text-center text-xs text-zinc-400">
        {isStarting ? 'Pidiendo acceso al micrófono…' : ''}
      </p>

      <PrivacyPolicyDialog open={isPolicyOpen} onClose={() => setIsPolicyOpen(false)} />
    </section>
  )
}
