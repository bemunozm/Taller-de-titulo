import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { ArrowPathIcon, ChevronLeftIcon } from '@heroicons/react/24/outline'
import { formatCountdown } from '@/helpers/kioskQr'
import { isCompleteCode } from '@/helpers/visitorCode'
import { describeFailure, INVALID_CODE_MESSAGE, PASTE_NOT_FOUND_MESSAGE } from '@/helpers/visitorMessages'
import { useKeyboardAwareForm } from '@/hooks/visitor/useKeyboardAwareForm'
import type { VisitorCodeProblem, VisitorPhase } from '@/hooks/visitor/useVisitCodeEntry'
import { VisitCodeField } from './VisitCodeField'
import { VISITOR_ENTER, VISITOR_PRIMARY_BUTTON, VISITOR_TEXT_LINK } from './visitorStyles'

interface VisitCodeScreenProps {
  phase: VisitorPhase
  code: string
  problem: VisitorCodeProblem | null
  pausedSeconds: number
  onCodeChange: (code: string) => void
  onSubmit: () => void
  onBack: () => void
}

/**
 * Pantalla "Escribe tu código de visita". El campo y el botón van juntos y arriba, sin centrar en vertical:
 * con el teclado del sistema abierto siguen a la vista. Al enfocar (y al abrirse el teclado) se acercan solos.
 */
export function VisitCodeScreen({ phase, code, problem, pausedSeconds, onCodeChange, onSubmit, onBack }: VisitCodeScreenProps) {
  const fieldId = useId()
  const helpId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const [pasteRejected, setPasteRejected] = useState(false)

  const isPaused = pausedSeconds > 0
  const isBusy = phase === 'redeeming'
  const canSubmit = isCompleteCode(code) && !isBusy && !isPaused

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true })
  }, [])

  // El teclado del sistema reduce el área visible: el formulario se acerca para no quedar tapado.
  useKeyboardAwareForm(formRef, inputRef)

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (canSubmit) onSubmit()
  }

  const handleChange = (next: string) => {
    setPasteRejected(false)
    onCodeChange(next)
  }

  const failure = problem?.kind === 'failed' ? problem.failure : null
  let help = 'Son 8 letras y números. Puedes pegarlo tal cual lo recibiste.'
  if (pasteRejected) help = PASTE_NOT_FOUND_MESSAGE
  else if (problem?.kind === 'invalid') help = INVALID_CODE_MESSAGE

  return (
    <section aria-labelledby="visitor-code-title" className={`flex flex-1 flex-col pt-4 ${VISITOR_ENTER}`}>
      <div>
        <button type="button" onClick={onBack} className={`-ml-2 ${VISITOR_TEXT_LINK}`}>
          <ChevronLeftIcon aria-hidden="true" className="size-4" />
          Volver
        </button>
      </div>

      <h1 id="visitor-code-title" className="mt-3 text-[1.75rem] leading-tight font-semibold tracking-[-0.02em] text-balance">
        Escribe tu código de visita
      </h1>
      <p className="mt-2 text-base text-pretty text-fg-muted">Lo recibiste de quien visitas, con la forma K7MQ-2RX9.</p>

      <form ref={formRef} onSubmit={handleSubmit} noValidate className="mt-6 flex scroll-mb-6 flex-col gap-3 [@media(max-height:480px)]:mt-3 [@media(max-height:480px)]:gap-2">
        <label htmlFor={fieldId} className="text-sm font-medium text-fg">
          Código de visita
        </label>
        <VisitCodeField
          ref={inputRef}
          id={fieldId}
          value={code}
          onChange={handleChange}
          onPasteRejected={() => setPasteRejected(true)}
          describedBy={helpId}
          invalid={problem?.kind === 'invalid' || pasteRejected}
          disabled={isBusy || isPaused}
        />
        <p
          id={helpId}
          aria-live="polite"
          className={
            problem?.kind === 'invalid' || pasteRejected ? 'text-sm font-medium text-danger' : 'text-sm text-fg-muted'
          }
        >
          {help}
        </p>

        {isPaused ? (
          <div role="alert" className="rounded-2xl bg-danger/10 p-4 ring-1 ring-danger/30">
            <p className="text-base font-semibold text-danger">Demasiados intentos</p>
            <p className="mt-1 text-sm text-fg">
              Podrás escribir de nuevo en <span aria-hidden="true">{formatCountdown(pausedSeconds)}</span>
              <span className="sr-only">unos segundos</span>.
            </p>
          </div>
        ) : null}

        {failure ? (
          <div role="alert" className="rounded-2xl bg-warning/10 p-4 ring-1 ring-warning/30">
            <p className="text-sm text-fg">{describeFailure(failure)}</p>
          </div>
        ) : null}

        <button type="submit" disabled={!canSubmit} className={VISITOR_PRIMARY_BUTTON}>
          {isBusy ? (
            <>
              <ArrowPathIcon aria-hidden="true" className="size-5 motion-safe:animate-spin" />
              Validando…
            </>
          ) : failure ? (
            'Reintentar'
          ) : (
            'Ingresar'
          )}
        </button>
      </form>
    </section>
  )
}
