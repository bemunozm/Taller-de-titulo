import * as Headless from '@headlessui/react'
import { XMarkIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { createContext, useCallback, useContext, useMemo, useRef, type ReactNode, type Ref } from 'react'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { useMatchMedia } from '@/hooks/useMatchMedia'
import { SHEET_BODY_ATTRIBUTE, useSheetDrag } from '@/hooks/useSheetDrag'
import { useVisualViewportBox } from '@/hooks/useVisualViewportBox'
import {
  SHEET_CLOSE_BUTTON_CLASS,
  SHEET_HANDLE_BAR_CLASS,
  SHEET_HANDLE_ZONE_CLASS,
  SHEET_MOBILE_SURFACE_CLASS,
} from './sheetStyles'

/** Ancho del diálogo en escritorio. En celular la hoja siempre ocupa todo el ancho. */
export type BottomSheetSize = 'sm' | 'md' | 'lg' | 'xl' | 'wide' | 'media'

const DESKTOP_WIDTH: Record<BottomSheetSize, string> = {
  sm: 'w-96',
  md: 'w-full max-w-md',
  lg: 'w-full max-w-xl',
  xl: 'w-full max-w-[940px]',
  // Editores con la imagen de una cámara al lado de los ajustes.
  wide: 'w-full max-w-[1180px]',
  // Video en vivo como protagonista (llamada con la visita).
  media: 'w-full max-w-5xl',
}

interface SheetContextValue {
  isDesktop: boolean
  spacious: boolean
  /** Celular a pantalla completa: sin agarradera y con la zona segura superior. */
  fullScreen: boolean
  requestClose: () => void
}

const SheetContext = createContext<SheetContextValue | null>(null)

function useSheetContext(): SheetContextValue {
  const context = useContext(SheetContext)
  if (!context) throw new Error('Los componentes de la hoja deben usarse dentro de <BottomSheet>.')
  return context
}

interface BottomSheetProps {
  open: boolean
  onClose: () => void
  /**
   * `false` mientras hay una acción en curso: Escape, el fondo, el botón de cerrar y el
   * arrastre no cierran (la hoja vuelve a su sitio).
   */
  dismissible?: boolean
  /** Ancho en escritorio. */
  size?: BottomSheetSize
  /** Media query desde la que la hoja se muestra como diálogo centrado. Por defecto, el escritorio del shell. */
  desktopQuery?: string
  /** Escritorio: `center` (diálogo centrado) o `top-right` (panel bajo el botón de la barra superior). */
  desktopPlacement?: 'center' | 'top-right'
  /** Fondo del diálogo en escritorio; en celular siempre es el de la página. */
  desktopSurface?: 'bg' | 'surface'
  /** Más aire en escritorio (formularios). */
  spacious?: boolean
  /**
   * Celular: `sheet` (anclada abajo, hasta el 92 % del alto) o `fullscreen` (ocupa toda la pantalla, sin
   * agarradera ni cierre deslizando; se cierra con el botón de la cabecera).
   */
  mobileLayout?: 'sheet' | 'fullscreen'
  /**
   * Guardia de cierre (cambios sin guardar). Si viene, Escape, el fondo, el botón de cerrar y el arrastre
   * NO cierran: llaman a esto para que quien la usa pregunte. Se ignora mientras `dismissible` es `false`.
   */
  onCloseAttempt?: () => void
  /**
   * `panel`: el foco parte en la hoja y no se abre el teclado sin querer.
   * `first-control`: en el primer control enfocable.
   */
  initialFocus?: 'panel' | 'first-control'
  /** Clases extra del panel. */
  className?: string
  /** Normalmente `BottomSheetHeader`, `BottomSheetBody` y `BottomSheetFooter`. */
  children: ReactNode
}

/**
 * Hoja inferior única de la app. Celular: anclada abajo, a todo el ancho, con agarradera y
 * cierre deslizando hacia abajo. Escritorio: diálogo centrado (o anclado arriba a la derecha).
 *
 * Se apoya en el `Dialog` de Headless UI: trampa de foco, `aria-modal`, Escape, bloqueo del
 * scroll de la página y restauración del foco. Solo hay scroll vertical y solo dentro de
 * `BottomSheetBody`; cabecera y pie quedan fijos. Entra y sale con `transform` y `opacity`.
 */
export function BottomSheet({
  open,
  onClose,
  dismissible = true,
  size = 'md',
  desktopQuery,
  desktopPlacement = 'center',
  desktopSurface = 'bg',
  spacious = false,
  mobileLayout = 'sheet',
  onCloseAttempt,
  initialFocus = 'panel',
  className,
  children,
}: BottomSheetProps) {
  const shellDesktop = useIsDesktop()
  const matchesDesktopQuery = useMatchMedia(desktopQuery ?? null)
  const isDesktop = desktopQuery === undefined ? shellDesktop : matchesDesktopQuery
  const panelRef = useRef<HTMLElement | null>(null)
  const backdropRef = useRef<HTMLDivElement | null>(null)

  const fullScreen = !isDesktop && mobileLayout === 'fullscreen'

  const requestClose = useCallback(() => {
    if (!dismissible) return
    if (onCloseAttempt) onCloseAttempt()
    else onClose()
  }, [dismissible, onClose, onCloseAttempt])

  // Con guardia, el gesto no cierra: la hoja vuelve a su sitio y se pregunta.
  const handleDragDismiss = useCallback(() => {
    if (!onCloseAttempt) {
      onClose()
      return
    }
    const panel = panelRef.current
    const backdrop = backdropRef.current
    const reduceMotion = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (panel) {
      panel.style.transition = reduceMotion ? '' : 'transform 300ms cubic-bezier(0.32, 0.72, 0, 1)'
      panel.style.transform = ''
    }
    if (backdrop) {
      backdrop.style.transition = ''
      backdrop.style.opacity = ''
    }
    onCloseAttempt()
  }, [onClose, onCloseAttempt])

  const drag = useSheetDrag({ backdropRef, enabled: !isDesktop && !fullScreen, dismissible, onDismiss: handleDragDismiss })
  const { bindSheet } = drag
  const setPanel = useCallback(
    (element: HTMLElement | null) => {
      panelRef.current = element
      bindSheet(element)
    },
    [bindSheet],
  )

  // El teclado en pantalla no achica el layout: se acota la hoja a la zona visible.
  const visibleBox = useVisualViewportBox(open && !isDesktop)

  const context = useMemo<SheetContextValue>(
    () => ({ isDesktop, spacious, fullScreen, requestClose }),
    [isDesktop, spacious, fullScreen, requestClose],
  )

  return (
    <Headless.Dialog
      open={open}
      onClose={requestClose}
      initialFocus={initialFocus === 'panel' ? panelRef : undefined}
      className="relative z-50"
    >
      <Headless.DialogBackdrop
        ref={backdropRef}
        transition
        className="fixed inset-0 bg-black/55 transition-opacity duration-300 ease-(--ease-sheet) data-closed:opacity-0 data-leave:duration-220"
      />
      <div
        style={visibleBox ? { top: visibleBox.top, height: visibleBox.height, bottom: 'auto' } : undefined}
        className={clsx(
          'fixed inset-0 flex justify-center',
          isDesktop
            ? desktopPlacement === 'top-right'
              ? 'items-start justify-end pt-16 pr-8'
              : 'items-center p-8'
            : 'items-end',
        )}
      >
        <Headless.DialogPanel
          ref={setPanel}
          tabIndex={-1}
          data-layout={isDesktop ? 'desktop' : 'mobile'}
          transition
          {...drag.handlers}
          className={clsx(
            'flex min-w-0 flex-col overflow-hidden shadow-2xl outline-none',
            'transition-[translate,opacity] ease-(--ease-sheet) motion-reduce:transition-opacity',
            isDesktop
              ? [
                  'max-h-[min(90dvh,860px)] rounded-[22px] border border-border duration-250 data-closed:translate-y-2 data-closed:opacity-0 data-leave:duration-150',
                  desktopPlacement === 'top-right' && 'data-closed:-translate-y-2',
                  desktopSurface === 'surface' ? 'bg-surface' : 'bg-bg',
                  DESKTOP_WIDTH[size],
                ]
              : fullScreen
                ? 'h-full max-h-full w-full bg-bg duration-300 data-closed:translate-y-full data-closed:opacity-0 data-leave:duration-220 motion-reduce:data-closed:translate-y-0'
                : [
                    'max-h-[min(92dvh,100%)] w-full duration-300 data-closed:translate-y-full data-closed:opacity-0 data-leave:duration-220 motion-reduce:data-closed:translate-y-0',
                    SHEET_MOBILE_SURFACE_CLASS,
                  ],
            className,
          )}
        >
          <SheetContext.Provider value={context}>
            {isDesktop || fullScreen ? null : <SheetHandle />}
            {children}
          </SheetContext.Provider>
        </Headless.DialogPanel>
      </div>
    </Headless.Dialog>
  )
}

/** Agarradera de la hoja: zona de arrastre de 28 px con la barrita centrada. Solo decorativa para lectores de pantalla. */
export function SheetHandle() {
  return (
    <div aria-hidden="true" className={SHEET_HANDLE_ZONE_CLASS}>
      <span className={SHEET_HANDLE_BAR_CLASS} />
    </div>
  )
}

interface BottomSheetHeaderProps {
  title: ReactNode
  /** Texto de apoyo bajo el título; se asocia al diálogo con `aria-describedby`. */
  description?: ReactNode
  /** El título solo para lectores de pantalla (el contenido ya se explica solo). */
  hideTitle?: boolean
  /** Para enfocar el título por código (queda con `tabIndex={-1}`), p. ej. al llegar a una vista de éxito. */
  titleRef?: Ref<HTMLHeadingElement>
  /** Botón de cerrar a la derecha. Desactívalo si el cuerpo ya trae su propio "Cancelar" o "Listo". */
  showClose?: boolean
  /** Nombre accesible del botón de cerrar. */
  closeLabel?: string
  className?: string
}

/** Cabecera fija: título asociado al diálogo y botón de cerrar de 44 px. También inicia el arrastre. */
export function BottomSheetHeader({
  title,
  description,
  hideTitle = false,
  titleRef,
  showClose = true,
  closeLabel = 'Cerrar',
  className,
}: BottomSheetHeaderProps) {
  const { isDesktop, spacious, fullScreen, requestClose } = useSheetContext()
  const hasVisibleText = !hideTitle || description !== undefined

  return (
    <header
      className={clsx(
        'flex shrink-0 touch-none items-start justify-between gap-3',
        isDesktop
          ? spacious
            ? 'px-7 pt-7 pb-4'
            : 'px-5 pt-5 pb-3'
          : fullScreen
            ? 'px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-2'
            : 'px-4 pb-2',
        !hasVisibleText && !showClose && 'sr-only',
        className,
      )}
    >
      <div className={clsx('flex min-w-0 flex-1 flex-col gap-1', !hasVisibleText && 'sr-only')}>
        <Headless.DialogTitle
          ref={titleRef}
          tabIndex={titleRef ? -1 : undefined}
          className={clsx(
            titleRef && 'outline-none',
            hideTitle
              ? 'sr-only'
              : clsx('font-semibold text-fg', spacious && isDesktop ? 'text-[22px] tracking-[-0.01em]' : 'text-xl'),
          )}
        >
          {title}
        </Headless.DialogTitle>
        {description !== undefined ? (
          <Headless.Description className="text-sm text-fg-muted">{description}</Headless.Description>
        ) : null}
      </div>
      {showClose ? (
        <button
          type="button"
          onClick={requestClose}
          aria-label={closeLabel}
          className={clsx(SHEET_CLOSE_BUTTON_CLASS, '-mr-2 shrink-0', hasVisibleText ? '-mt-1.5' : '-mt-1')}
        >
          <XMarkIcon aria-hidden="true" className="size-[22px]" />
        </button>
      ) : null}
    </header>
  )
}

interface BottomSheetBodyProps {
  /** Descuenta la zona segura inferior (barra de inicio del iPhone): úsalo si la hoja no lleva pie. */
  safeArea?: boolean
  className?: string
  children: ReactNode
}

/**
 * Único lugar con scroll: solo vertical, contenido en la hoja (`overscroll-behavior: contain`).
 * Arrastrarlo hacia abajo con el scroll arriba del todo cierra la hoja.
 */
export function BottomSheetBody({ safeArea = false, className, children }: BottomSheetBodyProps) {
  const { isDesktop, spacious } = useSheetContext()

  return (
    <div
      {...{ [SHEET_BODY_ATTRIBUTE]: '' }}
      className={clsx(
        'min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain',
        isDesktop ? (spacious ? 'px-7' : 'px-5') : 'px-4',
        safeArea ? 'pb-[max(1.5rem,env(safe-area-inset-bottom))]' : isDesktop ? 'pb-5' : 'pb-4',
        className,
      )}
    >
      {children}
    </div>
  )
}

interface BottomSheetFooterProps {
  className?: string
  children: ReactNode
}

/** Pie fijo con las acciones; respeta la zona segura inferior y sube con el teclado. */
export function BottomSheetFooter({ className, children }: BottomSheetFooterProps) {
  const { isDesktop, spacious } = useSheetContext()

  return (
    <footer
      className={clsx(
        'shrink-0 touch-none',
        isDesktop
          ? spacious
            ? 'px-7 pt-4 pb-7'
            : 'border-t border-hairline px-5 pt-3 pb-5'
          : 'border-t border-hairline px-4 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]',
        className,
      )}
    >
      {children}
    </footer>
  )
}
