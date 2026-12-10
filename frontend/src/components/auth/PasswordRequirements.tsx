import { CheckIcon, MinusIcon } from '@heroicons/react/16/solid'
import clsx from 'clsx'

interface Requirement {
  label: string
  isMet: (password: string) => boolean
}

const SPECIAL = /[!@#$%^&*()_+\-=[\]{};':"\\|,.<>?]/

const REQUIREMENTS: ReadonlyArray<Requirement> = [
  { label: 'Al menos 8 caracteres', isMet: (password) => password.length >= 8 },
  { label: 'Una mayúscula y una minúscula', isMet: (password) => /[A-Z]/.test(password) && /[a-z]/.test(password) },
  { label: 'Un número', isMet: (password) => /\d/.test(password) },
  { label: 'Un símbolo, por ejemplo ! o #', isMet: (password) => SPECIAL.test(password) },
  { label: 'Sin espacios', isMet: (password) => password.length > 0 && !/\s/.test(password) },
]

/** Lo que pide la contraseña, con un visto en cada requisito que ya se cumple. */
export function PasswordRequirements({ password }: { password: string }) {
  return (
    <ul aria-label="Requisitos de la contraseña" className="flex flex-col gap-1.5">
      {REQUIREMENTS.map((requirement) => {
        const met = requirement.isMet(password)
        return (
          <li key={requirement.label} className={clsx('flex items-center gap-2 text-[13px]', met ? 'text-success' : 'text-fg-muted')}>
            {met ? <CheckIcon aria-hidden="true" className="size-4 shrink-0" /> : <MinusIcon aria-hidden="true" className="size-4 shrink-0" />}
            {requirement.label}
            <span className="sr-only">{met ? ' (cumplido)' : ' (pendiente)'}</span>
          </li>
        )
      })}
    </ul>
  )
}
