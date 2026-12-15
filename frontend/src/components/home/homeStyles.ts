/** Clases compartidas de Inicio: solo tokens del tema, 44 px de alto táctil y foco visible. */
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'

export const HOME_CARD_CLASS = 'rounded-[22px] border border-hairline bg-surface p-5 shadow-card sm:p-[22px]'

/** Acción principal de Inicio (Nueva visita, Invitar visita): celeste de marca, 44 px de alto. */
export const HOME_PRIMARY_LINK =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-brand px-4 text-sm font-semibold whitespace-nowrap text-brand-fg ' +
  'transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ' +
  'pointer-fine:hover:bg-brand-hover motion-reduce:transition-none motion-reduce:active:scale-100'

/** Acción secundaria de Inicio (Escanear código, Agregar vehículo). */
export const HOME_SECONDARY_LINK = SECONDARY_BUTTON

/** Enlace de una cabecera de tarjeta: texto de acento con flecha y alto táctil de 44 px. */
export const HOME_LINK_CLASS =
  'inline-flex min-h-11 min-w-11 items-center justify-end gap-1 rounded-lg text-sm font-semibold text-accent ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ' +
  'pointer-fine:hover:underline'

/**
 * Acción al final de una fila de Inicio. Celular: solo la flecha, con 44 px de objetivo. Desde `sm`: botón con
 * borde y texto.
 */
export const HOME_ROW_ACTION =
  'inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-sm font-semibold whitespace-nowrap text-fg-muted ' +
  'transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ' +
  'motion-reduce:transition-none motion-reduce:active:scale-100 ' +
  'sm:size-auto sm:min-h-11 sm:border sm:border-border sm:bg-surface sm:px-4 sm:text-fg pointer-fine:hover:bg-surface-2'
