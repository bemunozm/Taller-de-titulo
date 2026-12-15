import { useEffect, useId, useRef, type ChangeEvent, type FormEvent } from 'react'
import { ChevronLeftIcon, PhoneIcon } from '@heroicons/react/24/outline'
import { HOUSE_NUMBER_MAX_LENGTH, isValidHouseNumber, normalizeHouseNumber, typedHouseNumber } from '@/helpers/visitorHouse'
import { useKeyboardAwareForm } from '@/hooks/visitor/useKeyboardAwareForm'
import { VISITOR_ENTER, VISITOR_PRIMARY_BUTTON, VISITOR_TEXT_LINK } from '../visitorStyles'

interface VisitorHouseScreenProps {
  value: string
  /** El servidor no pudo llamar a esa casa: se corrige en el mismo campo. */
  problem: string | null
  onChange: (value: string) => void
  /** Recibe el número ya normalizado y válido. */
  onSubmit: (houseNumber: string) => void
  onBack: () => void
}

/**
 * Paso "¿A qué casa vas?". Campo de texto libre (los códigos llevan letras y guion, p. ej. A-303), sin lista ni
 * sugerencias: desde esta página no se pueden enumerar las casas del condominio.
 */
export function VisitorHouseScreen({ value, problem, onChange, onSubmit, onBack }: VisitorHouseScreenProps) {
  const fieldId = useId()
  const helpId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const formRef = useRef<HTMLFormElement>(null)

  const houseNumber = normalizeHouseNumber(value)
  const canSubmit = isValidHouseNumber(houseNumber)

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true })
  }, [])

  useKeyboardAwareForm(formRef, inputRef)

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (canSubmit) onSubmit(houseNumber)
  }

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    onChange(typedHouseNumber(event.target.value))
  }

  return (
    <section aria-labelledby="visitor-house-title" className={`flex flex-1 flex-col pt-4 ${VISITOR_ENTER}`}>
      <div>
        <button type="button" onClick={onBack} className={`-ml-2 ${VISITOR_TEXT_LINK}`}>
          <ChevronLeftIcon aria-hidden="true" className="size-4" />
          Volver
        </button>
      </div>

      <h1 id="visitor-house-title" className="mt-3 text-[1.75rem] leading-tight font-semibold tracking-[-0.02em] text-balance">
        ¿A qué casa vas?
      </h1>
      <p className="mt-2 text-base text-pretty text-fg-muted">
        Sofía, la conserje digital, le avisará a quien visitas para que te abra.
      </p>

      <form
        ref={formRef}
        onSubmit={handleSubmit}
        noValidate
        className="mt-6 flex scroll-mb-6 flex-col gap-3 [@media(max-height:480px)]:mt-3 [@media(max-height:480px)]:gap-2"
      >
        <label htmlFor={fieldId} className="text-sm font-medium text-fg">
          Número de casa o departamento
        </label>
        <input
          ref={inputRef}
          id={fieldId}
          name="house-number"
          type="text"
          inputMode="text"
          enterKeyHint="go"
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          data-1p-ignore
          data-lpignore="true"
          maxLength={HOUSE_NUMBER_MAX_LENGTH}
          placeholder="A-303"
          value={value}
          onChange={handleChange}
          aria-invalid={problem !== null}
          aria-describedby={helpId}
          className="h-16 w-full min-w-0 rounded-2xl border border-border bg-surface px-4 text-center font-mono text-[1.75rem] font-medium tracking-[0.06em] text-fg shadow-card transition-[border-color,box-shadow] duration-150 ease-(--ease-out) outline-none placeholder:text-fg-muted/45 focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent aria-invalid:border-danger aria-invalid:focus-visible:ring-danger motion-reduce:transition-none [@media(max-height:480px)]:h-12"
        />
        <p id={helpId} className="text-sm text-fg-muted">
          Escríbelo como aparece en la dirección, por ejemplo 1203 o A-303.
        </p>

        {problem !== null ? (
          <div role="alert" className="rounded-2xl bg-warning/10 p-4 ring-1 ring-warning/30">
            <p className="text-sm text-fg">{problem}</p>
          </div>
        ) : null}

        <button type="submit" disabled={!canSubmit} className={VISITOR_PRIMARY_BUTTON}>
          <PhoneIcon aria-hidden="true" className="size-5" />
          Llamar
        </button>
      </form>
    </section>
  )
}
