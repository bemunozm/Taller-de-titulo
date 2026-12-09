import * as Headless from '@headlessui/react'
import { ChevronLeftIcon, XMarkIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useEffect, useRef, type ReactNode } from 'react'
import { useIsDesktop } from '@/hooks/useMediaQuery'

interface DetailShellProps {
  /** Nombre accesible del detalle, p. ej. "Detalle del paso de vehículo". */
  label: string
  onClose: () => void
  /** Foto de evidencia (va arriba, a todo el ancho). */
  evidence?: ReactNode
  /** Encabezado: etiquetas, frase y explicación. */
  lead?: ReactNode
  /** Acciones: en PC van bajo el encabezado; en celular, en una barra fija al pie. */
  actions?: ReactNode
  /** Celular: la página entra desde la derecha (con "reducir movimiento", solo un fundido). */
  slideIn?: boolean
  /** Sin foto de evidencia: el botón de cerrar va simple (sin el círculo oscuro) y el encabezado le deja lugar. */
  plainClose?: boolean
  children?: ReactNode
}

const PLAIN_CLOSE_BUTTON =
  'flex size-11 items-center justify-center rounded-full text-fg-muted transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 motion-reduce:transition-none motion-reduce:active:scale-100'

const CLOSE_BUTTON =
  'flex size-11 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white pointer-fine:hover:bg-black/70 motion-reduce:transition-none motion-reduce:active:scale-100'

/**
 * Marco del detalle de un registro. En PC es un panel con su propio scroll
 * junto a la lista (el contenedor lo fija con `sticky`); en celular, una
 * página completa con botón "Volver" y las acciones fijas abajo.
 */
export function DetailShell({ label, onClose, evidence, lead, actions, slideIn = false, plainClose = false, children }: DetailShellProps) {
  const isDesktop = useIsDesktop()
  const panelRef = useRef<HTMLElement | null>(null)

  // Al abrir (o al cambiar de registro: el padre remonta con `key`) el foco pasa al detalle.
  useEffect(() => {
    if (isDesktop) panelRef.current?.focus({ preventScroll: true })
  }, [isDesktop])

  if (isDesktop) {
    return (
      <aside
        ref={panelRef}
        tabIndex={-1}
        aria-label={label}
        className="max-h-[calc(100svh-3rem)] overflow-y-auto overscroll-contain rounded-[22px] border border-hairline bg-surface shadow-card focus:outline-none"
      >
        <div className="relative">
          {evidence}
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar detalle"
            className={`${plainClose ? PLAIN_CLOSE_BUTTON : CLOSE_BUTTON} absolute ${plainClose ? 'top-2 right-2' : 'top-3 right-3'}`}
          >
            <XMarkIcon aria-hidden="true" className="size-5" />
          </button>
        </div>
        <div className={clsx('flex flex-col gap-5 p-5', plainClose && 'pt-5 [&>*:first-child]:pr-10')}>
          {lead}
          {actions}
          {children}
        </div>
      </aside>
    )
  }

  return (
    <Headless.Dialog open onClose={onClose} className="relative z-50">
      <Headless.DialogPanel
        className={clsx('fixed inset-0 flex flex-col bg-bg', slideIn && 'animate-page-in motion-reduce:animate-camera-fade')}
      >
        <header className="flex min-h-14 shrink-0 items-center gap-1 border-b border-hairline bg-surface px-2 pt-[env(safe-area-inset-top)]">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-11 items-center gap-1 rounded-xl px-2 text-sm font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <ChevronLeftIcon aria-hidden="true" className="size-5" />
            Volver
          </button>
          <Headless.DialogTitle className="min-w-0 flex-1 truncate pr-3 text-center text-sm font-semibold text-fg">
            {label}
          </Headless.DialogTitle>
          <span aria-hidden="true" className="w-[76px] shrink-0" />
        </header>
        <div className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
          {evidence}
          <div className="flex flex-col gap-5 p-4">
            {lead}
            {children}
          </div>
        </div>
        {actions ? (
          <div className="flex shrink-0 flex-col gap-2 border-t border-hairline bg-surface px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {actions}
          </div>
        ) : null}
      </Headless.DialogPanel>
    </Headless.Dialog>
  )
}
