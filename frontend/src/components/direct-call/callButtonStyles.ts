/**
 * Botones de la consola de la llamada (pop-up del residente). Solo tokens: cambian con el tema sin `dark:`.
 * 48 px de alto mínimo (56 en celular para "Dejar entrar"), foco visible, hover solo con puntero fino.
 */
const BASE =
  'inline-flex min-h-12 items-center justify-center gap-2 rounded-xl px-5 text-base font-semibold whitespace-nowrap ' +
  'transition-[background-color,color,scale,opacity] duration-150 ease-(--ease-out) active:scale-[0.97] ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ' +
  'disabled:opacity-50 disabled:active:scale-100 motion-reduce:transition-none motion-reduce:active:scale-100'

/** "Dejar entrar": la acción principal. */
export const CALL_ADMIT_BUTTON = `${BASE} max-md:min-h-14 bg-brand text-brand-fg pointer-fine:hover:bg-brand-hover`

/** "Rechazar": borde sobre la superficie. */
export const CALL_REJECT_BUTTON = `${BASE} border border-border bg-surface text-fg pointer-fine:hover:bg-surface-2`

/** "Colgar": termina la conversación, no decide la solicitud. */
export const CALL_HANGUP_BUTTON = `${BASE} bg-danger text-bg pointer-fine:hover:opacity-90`
