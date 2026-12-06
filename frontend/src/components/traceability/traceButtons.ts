/**
 * Clases de los botones de Trazabilidad. Solo tokens: cambian con el tema sin
 * `dark:`. 44px de alto mínimo, foco visible, hover solo con puntero fino.
 */

const BASE =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold whitespace-nowrap ' +
  'transition-[background-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ' +
  'disabled:opacity-50 disabled:active:scale-100 motion-reduce:transition-none motion-reduce:active:scale-100'

/** Botón con borde sobre fondo de superficie. */
export const SECONDARY_BUTTON = `${BASE} border border-border bg-surface text-fg pointer-fine:hover:bg-surface-2`

/** Acción principal (celeste de marca). */
export const PRIMARY_BUTTON = `${BASE} bg-brand text-brand-fg pointer-fine:hover:bg-brand-hover active:bg-brand-active`

/** Acción de texto en color de acento. */
export const TEXT_BUTTON = `${BASE} text-accent pointer-fine:hover:bg-surface-2`
