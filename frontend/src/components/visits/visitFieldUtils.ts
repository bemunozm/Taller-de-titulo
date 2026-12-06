import clsx from 'clsx'

/**
 * Estilo de los campos del formulario de visitas. 48px de alto y 16px de texto
 * en celular (evita el zoom de iOS al enfocar); 46px y 14px desde `lg`.
 */
export function fieldClasses(invalid: boolean): string {
  return clsx(
    // `min-w-0 max-w-full`: los campos de fecha y hora traen un ancho intrínseco que, sin tope, desborda su columna.
    'block h-12 w-full max-w-full min-w-0 rounded-xl border bg-surface px-3.5 text-base text-fg lg:h-[46px] lg:text-sm',
    'scheme-light dark:scheme-dark placeholder:text-fg-muted/70',
    'transition-[border-color,box-shadow] duration-150 ease-(--ease-out) motion-reduce:transition-none',
    'focus-visible:border-accent focus-visible:ring-[3px] focus-visible:ring-selected focus-visible:outline-none',
    'disabled:opacity-50',
    invalid ? 'border-danger' : 'border-border',
  )
}

export function fieldErrorId(id: string): string {
  return `${id}-error`
}

/** Props de accesibilidad de un control según su error. */
export function fieldA11y(id: string, error: string | undefined): { 'aria-invalid': true | undefined; 'aria-describedby': string | undefined } {
  return {
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? fieldErrorId(id) : undefined,
  }
}
