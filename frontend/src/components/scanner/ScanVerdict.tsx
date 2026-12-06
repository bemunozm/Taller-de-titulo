import {
  ArrowLeftEndOnRectangleIcon,
  CheckIcon,
  ClockIcon,
  LockClosedIcon,
  MagnifyingGlassIcon,
  QrCodeIcon,
  WifiIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline'
import clsx from 'clsx'
import type { ComponentType, Ref, SVGProps } from 'react'
import type { ScanVerdict as ScanVerdictData, ScanVerdictIcon, ScanVerdictTone } from '@/helpers/scanVerdict'

type Icon = ComponentType<SVGProps<SVGSVGElement>>

const ICONS: Record<ScanVerdictIcon, Icon> = {
  check: CheckIcon,
  exit: ArrowLeftEndOnRectangleIcon,
  clock: ClockIcon,
  x: XMarkIcon,
  search: MagnifyingGlassIcon,
  qr: QrCodeIcon,
  wifi: WifiIcon,
  lock: LockClosedIcon,
}

interface ToneClasses {
  box: string
  title: string
  badge: string
}

// El círculo usa el color de fondo del tema para el ícono: oscuro sobre los tonos claros del tema oscuro y blanco en el claro.
const TONE_CLASSES: Record<ScanVerdictTone, ToneClasses> = {
  success: { box: 'bg-success/14', title: 'text-success', badge: 'bg-success text-bg' },
  accent: { box: 'bg-accent/13', title: 'text-accent', badge: 'bg-accent text-bg' },
  warning: { box: 'bg-warning/16', title: 'text-warning', badge: 'bg-warning text-bg' },
  danger: { box: 'bg-danger/13', title: 'text-danger', badge: 'bg-danger text-bg' },
  neutral: { box: 'bg-surface-2', title: 'text-fg', badge: 'bg-fg-muted text-bg' },
}

interface ScanVerdictProps {
  verdict: ScanVerdictData
  /** Para llevarle el foco cuando aparece el resultado. */
  ref?: Ref<HTMLDivElement>
  className?: string
}

/**
 * La respuesta a una lectura, en grande: ícono, título y motivo. Es una región
 * `status`: el lector de pantalla la anuncia al aparecer y cuando cambia (p. ej.
 * si el servidor rechaza el registro y el veredicto se actualiza).
 */
export function ScanVerdict({ verdict, ref, className }: ScanVerdictProps) {
  const tone = TONE_CLASSES[verdict.tone]
  const VerdictIcon = ICONS[verdict.icon]

  return (
    <div
      ref={ref}
      role="status"
      aria-live="polite"
      tabIndex={-1}
      className={clsx('flex items-center gap-3.5 rounded-[18px] p-4 outline-none', tone.box, className)}
    >
      <span
        aria-hidden="true"
        className={clsx('flex size-11 shrink-0 items-center justify-center rounded-full', tone.badge)}
      >
        <VerdictIcon className="size-6" strokeWidth={2.4} />
      </span>
      <div className="min-w-0">
        <p className={clsx('text-[19px] leading-tight font-semibold', tone.title)}>{verdict.title}</p>
        <p className="mt-0.5 text-[13.5px] leading-snug text-fg-muted">{verdict.reason}</p>
      </div>
    </div>
  )
}
