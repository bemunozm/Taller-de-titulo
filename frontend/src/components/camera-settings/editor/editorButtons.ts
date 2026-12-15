const BASE =
  'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl px-3 text-[13px] font-semibold whitespace-nowrap ' +
  'transition-[background-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ' +
  'disabled:opacity-45 disabled:active:scale-100 motion-reduce:transition-none motion-reduce:active:scale-100 sm:min-h-10'

/** Botón de la barra del editor (Deshacer, Quitar punto…). */
export const EDITOR_BUTTON = `${BASE} bg-surface-2 text-fg pointer-fine:hover:bg-border`

/** Botón de la barra que borra algo. */
export const EDITOR_DANGER_BUTTON = `${BASE} bg-danger text-surface pointer-fine:hover:opacity-90`

/** Acción de texto, sin fondo ("Borrar todas"). */
export const EDITOR_TEXT_BUTTON = `${BASE} text-accent pointer-fine:hover:bg-surface-2`
