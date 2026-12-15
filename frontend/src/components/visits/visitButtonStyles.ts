/**
 * Clases de los botones de la vista de visitas que no son el celeste de marca
 * (ese es `<Button color="brand">`). Solo tokens: cambian con el tema sin `dark:`.
 * 44px de alto mínimo, foco visible, hover solo con puntero fino.
 */

const BASE =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold whitespace-nowrap ' +
  'transition-[background-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ' +
  'disabled:opacity-50 disabled:active:scale-100 motion-reduce:transition-none motion-reduce:active:scale-100'

/** Botón con borde sobre fondo de superficie. */
export const SECONDARY_BUTTON = `${BASE} border border-border bg-surface text-fg pointer-fine:hover:bg-surface-2`

/** Botón translúcido para usar sobre el pase oscuro. */
export const ON_PASS_BUTTON = `${BASE} bg-white/13 text-white pointer-fine:hover:bg-white/20 focus-visible:outline-white`

/** Acción de texto en color de acento ("Editar visita"). */
export const TEXT_BUTTON = `${BASE} text-accent pointer-fine:hover:bg-surface-2`

/** Acción de texto destructiva ("Cancelar visita"). */
export const DANGER_TEXT_BUTTON = `${BASE} text-danger pointer-fine:hover:bg-surface-2`

/** Ajustes para que `<Button color="brand">` calce con el diseño (alto táctil, texto centrado, radio de 12px). */
export const BRAND_BUTTON_FIT = 'min-h-11 items-center! rounded-xl! px-4! text-sm!'
