import { useEffect, useRef, type ComponentType, type ReactNode, type SVGProps } from 'react'
import { CheckCircleIcon, ExclamationTriangleIcon, XCircleIcon } from '@heroicons/react/24/outline'
import type { VisitorTone } from '@/helpers/visitorMessages'
import { VISITOR_ENTER } from './visitorStyles'

type Icon = ComponentType<SVGProps<SVGSVGElement>>

const TONES: Record<VisitorTone, { icon: Icon; circle: string }> = {
  success: { icon: CheckCircleIcon, circle: 'bg-success/12 text-success ring-success/30' },
  warning: { icon: ExclamationTriangleIcon, circle: 'bg-warning/12 text-warning ring-warning/30' },
  danger: { icon: XCircleIcon, circle: 'bg-danger/10 text-danger ring-danger/30' },
}

interface VisitorNoticeProps {
  tone: VisitorTone
  title: string
  detail: string
  /** Botón u otra acción bajo el mensaje. */
  children?: ReactNode
  /** El foco llega al mensaje al aparecer (reemplaza la pantalla donde estaba el foco). */
  focusOnMount?: boolean
}

/**
 * Mensaje de pantalla casi completa para el visitante (resultado del canje, afiche sin vigencia, sin conexión).
 * Se anuncia a los lectores de pantalla: `alert` si hay que actuar, `status` si salió bien.
 */
export function VisitorNotice({ tone, title, detail, children, focusOnMount = true }: VisitorNoticeProps) {
  const { icon: ToneIcon, circle } = TONES[tone]
  const ref = useRef<HTMLElement>(null)

  useEffect(() => {
    if (focusOnMount) ref.current?.focus({ preventScroll: true })
  }, [focusOnMount])

  return (
    <section
      ref={ref}
      tabIndex={-1}
      role={tone === 'success' ? 'status' : 'alert'}
      className={`flex flex-1 flex-col items-center justify-center py-10 text-center outline-none ${VISITOR_ENTER}`}
    >
      <div className={`flex size-24 items-center justify-center rounded-full ring-1 ${circle}`}>
        <ToneIcon aria-hidden="true" className="size-14" strokeWidth={1.5} />
      </div>
      <h1 className="mt-8 text-[1.75rem] leading-tight font-semibold tracking-[-0.02em] text-balance">{title}</h1>
      <p className="mt-3 max-w-xs text-base text-pretty text-fg-muted">{detail}</p>
      {children ? <div className="mt-8 w-full">{children}</div> : null}
    </section>
  )
}
