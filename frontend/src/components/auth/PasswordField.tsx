import { EyeIcon, EyeSlashIcon } from '@heroicons/react/24/outline'
import { useState, type InputHTMLAttributes } from 'react'
import { FormField } from '@/components/visits/VisitFormFields'
import { fieldA11y, fieldClasses } from '@/components/visits/visitFieldUtils'

interface PasswordFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'id' | 'className'> {
  id: string
  label: string
  error?: string
  hint?: string
}

/** Campo de contraseña con botón para mostrarla u ocultarla (el estilo de los formularios del rediseño). */
export function PasswordField({ id, label, error, hint, ...inputProps }: PasswordFieldProps) {
  const [visible, setVisible] = useState(false)

  return (
    <FormField id={id} label={label} error={error} hint={hint}>
      <div className="relative">
        <input
          {...inputProps}
          id={id}
          type={visible ? 'text' : 'password'}
          aria-required="true"
          className={`${fieldClasses(!!error)} pr-12`}
          {...fieldA11y(id, error)}
        />
        <button
          type="button"
          onClick={() => setVisible((current) => !current)}
          aria-label={visible ? 'Ocultar contraseña' : 'Mostrar contraseña'}
          aria-pressed={visible}
          className="absolute inset-y-0 right-0 flex w-12 items-center justify-center rounded-r-xl text-fg-muted focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent pointer-fine:hover:text-fg"
        >
          {visible ? <EyeSlashIcon aria-hidden="true" className="size-5" /> : <EyeIcon aria-hidden="true" className="size-5" />}
        </button>
      </div>
    </FormField>
  )
}
