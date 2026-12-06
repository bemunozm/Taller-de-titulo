/**
 * Aspecto compartido de las hojas inferiores. Lo usan `BottomSheet` (modal) y el panel en línea
 * del escáner (que no atrapa el foco porque la cámara sigue viva detrás), para que se vean iguales.
 */

/** Esquinas superiores redondeadas, fondo de página y sombra. */
export const SHEET_MOBILE_SURFACE_CLASS = 'rounded-t-[22px] bg-bg shadow-2xl'

/** Zona de arrastre de la agarradera: alta para el dedo, sin scroll nativo del navegador. */
export const SHEET_HANDLE_ZONE_CLASS = 'flex h-7 shrink-0 touch-none items-center justify-center'

export const SHEET_HANDLE_BAR_CLASS = 'h-1 w-10 rounded-full bg-border'

/** Botón de cerrar de 44 px de la cabecera. */
export const SHEET_CLOSE_BUTTON_CLASS =
  'flex size-11 items-center justify-center rounded-xl text-fg-muted transition-[background-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 pointer-fine:hover:text-fg motion-reduce:transition-none motion-reduce:active:scale-100'
