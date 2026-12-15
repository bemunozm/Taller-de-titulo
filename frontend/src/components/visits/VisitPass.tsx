import clsx from 'clsx'
import { useId, type ReactNode } from 'react'
import { VisitStatusBadge } from './VisitStatusBadge'

/** Texto secundario sobre el fondo oscuro del pase; los pies lo usan para sus notas. */
export const PASS_MUTED_TEXT_CLASS = 'text-[#c9ddf0]'
/** Texto de etiquetas y datos secundarios sobre el pase oscuro. */
export const PASS_LABEL_TEXT_CLASS = 'text-[#9cc3e2]'

interface VisitPassProps {
  name: string
  /** Estado efectivo a mostrar. */
  status: string
  /** CUÁNDO: "Hoy, 18:00 a 23:00". */
  when: string
  /** LLEGA: "A pie" o la patente. */
  how: string
  /** INGRESOS: "1 disponible". */
  uses: string
  /** Etiqueta del tercer dato. */
  usesLabel?: string
  /** Etiqueta superior; "PASE DE VISITA" por defecto. */
  label?: string
  /**
   * `list`: tarjeta de la grilla. `detail`: pase abierto (nombre más grande).
   * `preview`: versión compacta, de una línea, para la vista previa del formulario.
   */
  size?: 'list' | 'detail' | 'preview'
  /** Atenuado, para el historial. */
  dimmed?: boolean
  /** Contenido bajo la línea perforada: acciones, QR, notas. */
  footer?: ReactNode
  /** Color de las muescas: el del fondo donde está montado el pase. */
  notchColor?: string
  className?: string
}

const SIZE_CLASSES = {
  list: { root: 'gap-3.5 rounded-[22px] p-5', name: 'text-[22px]' },
  detail: { root: 'gap-4 rounded-[22px] p-5', name: 'text-[26px]' },
  preview: { root: 'gap-2 rounded-[18px] p-4', name: 'text-xl' },
} as const

/**
 * Pase de visita: tarjeta oscura tipo billetera con brillo celeste, los tres
 * datos que importan y una línea perforada con muescas sobre el pie. Siempre
 * texto claro sobre fondo oscuro, en los dos temas.
 */
export function VisitPass({
  name,
  status,
  when,
  how,
  uses,
  usesLabel = 'INGRESOS',
  label = 'PASE DE VISITA',
  size = 'list',
  dimmed = false,
  footer,
  notchColor = 'var(--c-bg)',
  className,
}: VisitPassProps) {
  const nameId = useId()
  const sizeClasses = SIZE_CLASSES[size]
  const isPreview = size === 'preview'

  return (
    <article
      aria-labelledby={nameId}
      className={clsx(
        'relative flex flex-col border border-pass-border bg-pass text-white shadow-card',
        'bg-[radial-gradient(120%_90%_at_100%_0%,color-mix(in_srgb,var(--c-brand-light)_30%,transparent),transparent_58%)]',
        sizeClasses.root,
        dimmed && 'opacity-60',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <span className={clsx('text-[10.5px] font-semibold tracking-[0.09em]', PASS_LABEL_TEXT_CLASS)}>{label}</span>
        <VisitStatusBadge status={status} variant="onPass" />
      </div>

      <h2 id={nameId} className={clsx('leading-[1.15] font-semibold tracking-[-0.01em] break-words text-white', sizeClasses.name)}>
        {name}
      </h2>

      {isPreview ? (
        <p className={clsx('text-sm break-words', PASS_MUTED_TEXT_CLASS)}>
          {when} · {how} · {uses}
        </p>
      ) : (
        <dl className="grid grid-cols-[1.5fr_1fr_1fr] gap-3">
          <PassFact term="CUÁNDO" value={when} />
          <PassFact term="LLEGA" value={how} />
          <PassFact term={usesLabel} value={uses} />
        </dl>
      )}

      {!isPreview && footer ? (
        <>
          <div aria-hidden="true" className="relative -mx-5 border-t-2 border-dashed border-white/22">
            <span
              className="absolute -top-3 -left-3 size-[22px] rounded-full"
              style={{ backgroundColor: notchColor }}
            />
            <span
              className="absolute -top-3 -right-3 size-[22px] rounded-full"
              style={{ backgroundColor: notchColor }}
            />
          </div>
          {footer}
        </>
      ) : null}
    </article>
  )
}

interface PassFactProps {
  term: string
  value: string
}

function PassFact({ term, value }: PassFactProps) {
  return (
    <div className="min-w-0">
      <dt className={clsx('text-[10.5px] font-semibold tracking-[0.09em]', PASS_LABEL_TEXT_CLASS)}>{term}</dt>
      <dd className="text-sm font-semibold break-words text-white">{value}</dd>
    </div>
  )
}
