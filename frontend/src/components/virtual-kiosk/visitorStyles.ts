const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'
const PRESS = 'transition-[background-color,transform,opacity,border-color] duration-150 ease-(--ease-out) motion-reduce:transition-none motion-reduce:active:scale-100 active:scale-[0.98]'

/** Acción principal: objetivo táctil de 48 px en todos los anchos. */
export const VISITOR_PRIMARY_BUTTON = `inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-brand px-5 text-base font-semibold text-brand-fg pointer-fine:hover:bg-brand-hover active:bg-brand-active disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-fg-muted disabled:active:scale-100 ${PRESS} ${FOCUS}`

/** Acción secundaria (volver, reintentar): contorno suave sobre la superficie. */
export const VISITOR_SECONDARY_BUTTON = `inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl border border-border bg-surface px-5 text-base font-semibold text-fg pointer-fine:hover:bg-surface-2 ${PRESS} ${FOCUS}`

/** Enlace de texto de 44 px de alto (volver, aviso de privacidad). */
export const VISITOR_TEXT_LINK = `inline-flex min-h-11 items-center gap-1 rounded-xl px-2 text-sm font-medium text-fg-muted pointer-fine:hover:text-fg ${FOCUS}`

export const VISITOR_ENTER = 'motion-safe:animate-step-in'
