import { useId } from 'react'
import type { FaceConsentForm } from '@/hooks/useFaceConsentForm'

/** Las dos casillas de la autorización y el error del envío. */
export function FaceConsentChecks({ form }: { form: FaceConsentForm }) {
  const adultId = useId()
  const readId = useId()
  const checkbox = (id: string, checked: boolean, onChange: (value: boolean) => void, label: string) => (
    <label htmlFor={id} className="flex min-h-11 cursor-pointer items-center gap-3">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={form.pending}
        onChange={(event) => onChange(event.target.checked)}
        className="size-5 shrink-0 accent-(--color-brand)"
      />
      <span className="text-[15px] leading-snug font-medium text-fg">{label}</span>
    </label>
  )

  return (
    <div className="flex flex-col">
      {form.error ? (
        <p role="alert" className="pb-1 text-sm font-medium text-danger">
          {form.error}
        </p>
      ) : null}
      {checkbox(adultId, form.adult, form.setAdult, 'Declaro que soy mayor de 18 años')}
      {checkbox(readId, form.read, form.setRead, 'He leído y autorizo el registro de mi rostro')}
    </div>
  )
}
