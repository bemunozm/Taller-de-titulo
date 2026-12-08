import { XMarkIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useEffect, useRef, type ReactNode } from 'react'
import { DetailShell } from '@/components/traceability/DetailShell'
import { useIsDesktop } from '@/hooks/useMediaQuery'

export type PanelActionsLayout = 'panel' | 'bar'

interface DetailPanelFrameProps {
  /** Nombre accesible del detalle, p. ej. "Detalle de la unidad". */
  label: string
  /** Se vuelve a cambiar solo el contenido al cambiar de registro: el panel no se anima otra vez. */
  recordKey: string
  /**
   * Cierra el detalle. Sin él (el residente ve su única familia siempre abierta) el panel no trae botón de cerrar.
   */
  onClose?: () => void
  /** Pasa el foco al panel al montarse. `false` cuando el panel ya estaba ahí al cargar la página. Por defecto sí. */
  autoFocus?: boolean
  /** Título y subtítulo del registro. */
  heading: ReactNode
  children: ReactNode
  /** Las acciones del pie: en PC una fila al pie del panel; en celular una barra fija abajo. `null` si no hay. */
  renderActions: (layout: PanelActionsLayout) => ReactNode
}

const NOOP = () => undefined

const CLOSE_BUTTON =
  'flex size-11 shrink-0 items-center justify-center rounded-xl text-fg-muted transition-[background-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 pointer-fine:hover:text-fg motion-reduce:transition-none motion-reduce:active:scale-100'

function DesktopFrame({ label, recordKey, onClose, autoFocus = true, heading, children, renderActions }: DetailPanelFrameProps) {
  const panelRef = useRef<HTMLElement | null>(null)

  // Al abrir el foco pasa al panel; al cambiar de registro ya está dentro.
  useEffect(() => {
    if (autoFocus) panelRef.current?.focus({ preventScroll: true })
    // Solo al montar: al cambiar de registro el foco ya está dentro.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <aside
      ref={panelRef}
      tabIndex={-1}
      aria-label={label}
      className="flex max-h-[calc(100svh-3rem)] w-full animate-panel-in flex-col overflow-hidden rounded-[22px] border border-hairline bg-surface shadow-card focus:outline-none motion-reduce:animate-camera-fade"
    >
      <div key={recordKey} className="flex min-h-0 flex-1 animate-camera-fade flex-col motion-reduce:animate-none">
        <div className={clsx('flex shrink-0 items-start justify-between gap-2 px-5 pt-[18px]', onClose ? 'pr-2.5' : 'pr-5')}>
          <div className="min-w-0 flex-1 pt-0.5">{heading}</div>
          {onClose ? (
            <button type="button" onClick={onClose} aria-label="Cerrar detalle" className={CLOSE_BUTTON}>
              <XMarkIcon aria-hidden="true" className="size-5" />
            </button>
          ) : null}
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-[18px] overflow-y-auto overscroll-contain px-5 py-[18px]">{children}</div>
        {renderActions('panel')}
      </div>
    </aside>
  )
}

/**
 * Marco del detalle de una unidad o de una familia: en PC, un panel junto a la lista con las acciones
 * al pie; en celular, una página completa con "Volver" y las acciones fijas abajo.
 */
export function DetailPanelFrame(props: DetailPanelFrameProps) {
  const isDesktop = useIsDesktop()

  if (isDesktop) return <DesktopFrame {...props} />

  return (
    <DetailShell label={props.label} onClose={props.onClose ?? NOOP} slideIn lead={props.heading} actions={props.renderActions('bar')}>
      {props.children}
    </DetailShell>
  )
}
