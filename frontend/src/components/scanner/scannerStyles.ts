/**
 * Clases compartidas del escáner. Solo tokens: cambian con el tema sin `dark:`.
 * Objetivos táctiles de 44px o más, foco visible y `active:scale-[0.97]`.
 */

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'
const PRESS = 'transition-[background-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100'

/** La acción grande de la lectura: un toque, 54px. */
export const BIG_ACTION_BASE = `inline-flex min-h-[54px] w-full items-center justify-center gap-2 rounded-[14px] px-4 text-base font-semibold ${PRESS} ${FOCUS} disabled:active:scale-100`

/** Registrar la entrada: celeste de marca. */
export const BIG_ACTION_PRIMARY = `${BIG_ACTION_BASE} bg-brand text-brand-fg pointer-fine:hover:bg-brand-hover disabled:bg-brand/70`

/** Registrar la salida: la misma acción, en versión discreta. */
export const BIG_ACTION_QUIET = `${BIG_ACTION_BASE} border border-border bg-surface text-fg pointer-fine:hover:bg-surface-2 disabled:opacity-60`

/** Texto de acento bajo la acción ("Escanear otro código"). */
export const LINK_ACTION = `inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold text-accent ${PRESS} ${FOCUS} pointer-fine:hover:bg-surface-2`

/** Botón redondo de ícono sobre el video (cámara, linterna, últimos registros). */
export const STAGE_ICON_BUTTON = `flex size-11 shrink-0 items-center justify-center rounded-full bg-black/45 text-white ${PRESS} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white pointer-fine:hover:bg-black/65`

/** Botón de píldora con texto sobre el video ("Escribir el código"). */
export const STAGE_PILL_BUTTON = `inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-full bg-black/45 px-4 text-sm font-semibold whitespace-nowrap text-white ${PRESS} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white pointer-fine:hover:bg-black/65`

/** Botón de acción principal sobre el video ("Activar cámara"). */
export const STAGE_PRIMARY_BUTTON = `inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-full bg-brand px-5 text-sm font-semibold whitespace-nowrap text-brand-fg ${PRESS} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white pointer-fine:hover:bg-brand-hover`

/**
 * Texto secundario sobre el visor (video oscuro, siempre del mismo color en los dos temas): usa el token
 * del tono "muted" del pase, que está pensado para ese fondo.
 */
export const STAGE_MUTED_TEXT = 'text-pass-tone-muted'
