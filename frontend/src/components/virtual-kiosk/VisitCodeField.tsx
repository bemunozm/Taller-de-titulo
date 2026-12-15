import { forwardRef, type ClipboardEvent, type ChangeEvent } from 'react'
import { formatShortCode } from '@/helpers/shortCode'
import { applyPaste, typedCode } from '@/helpers/visitorCode'

interface VisitCodeFieldProps {
  id: string
  /** Código normalizado (hasta 8 símbolos del alfabeto). */
  value: string
  onChange: (code: string) => void
  /** El texto pegado no trae un código que se pueda leer. */
  onPasteRejected: () => void
  describedBy?: string
  invalid?: boolean
  disabled?: boolean
}

/**
 * Campo del código de visita para el teclado del propio celular: se agrupa solo (`XXXX-XXXX`), ignora lo que
 * no es del alfabeto y acepta pegar el código con o sin guion, espacios o minúsculas (también dentro de un
 * mensaje). Fuente de 28 px: por debajo de 16 px iOS acerca la página al enfocar.
 */
export const VisitCodeField = forwardRef<HTMLInputElement, VisitCodeFieldProps>(function VisitCodeField(
  { id, value, onChange, onPasteRejected, describedBy, invalid = false, disabled = false },
  ref,
) {
  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    onChange(typedCode(event.target.value))
  }

  const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    event.preventDefault()
    const next = applyPaste(value, event.clipboardData.getData('text'))
    if (next === null) onPasteRejected()
    else onChange(next)
  }

  return (
    <input
      ref={ref}
      id={id}
      name="visit-code"
      type="text"
      inputMode="text"
      enterKeyHint="go"
      autoCapitalize="characters"
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      data-1p-ignore
      data-lpignore="true"
      placeholder="XXXX-XXXX"
      value={formatShortCode(value)}
      onChange={handleChange}
      onPaste={handlePaste}
      disabled={disabled}
      aria-invalid={invalid}
      aria-describedby={describedBy}
      className="h-16 [@media(max-height:480px)]:h-12 w-full min-w-0 rounded-2xl border border-border bg-surface px-3 text-center font-mono text-[1.75rem] font-medium tracking-[0.1em] text-fg uppercase shadow-card transition-[border-color,box-shadow] duration-150 ease-(--ease-out) outline-none placeholder:text-fg-muted/45 focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent aria-invalid:border-danger aria-invalid:focus-visible:ring-danger disabled:opacity-50 motion-reduce:transition-none"
    />
  )
})
