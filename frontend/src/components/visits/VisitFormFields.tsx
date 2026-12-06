import { ExclamationCircleIcon } from '@heroicons/react/16/solid'
import clsx from 'clsx'
import type { ReactNode } from 'react'
import { fieldErrorId } from './visitFieldUtils'

interface FormFieldProps {
  /** `id` del control: enlaza la etiqueta y el mensaje de error. */
  id: string
  label: string
  error?: string
  hint?: string
  className?: string
  children: ReactNode
}

/** Etiqueta, control, pista y error de un campo; el error se enlaza con `aria-describedby`. */
export function FormField({ id, label, error, hint, className, children }: FormFieldProps) {
  return (
    <div className={clsx('flex min-w-0 flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-[13px] font-semibold text-fg">
        {label}
      </label>
      {children}
      {error ? <FieldError id={fieldErrorId(id)} message={error} /> : null}
      {!error && hint ? <p className="text-xs text-fg-muted">{hint}</p> : null}
    </div>
  )
}

interface FieldErrorProps {
  id: string
  message: string
}

export function FieldError({ id, message }: FieldErrorProps) {
  return (
    <p id={id} className="flex items-start gap-1.5 text-xs text-danger">
      <ExclamationCircleIcon aria-hidden="true" className="mt-px size-3.5 shrink-0" />
      {message}
    </p>
  )
}
