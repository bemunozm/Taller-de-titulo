import { ExclamationCircleIcon } from '@heroicons/react/16/solid'
import { CheckIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useRef, type KeyboardEvent, type Ref } from 'react'
import { FEEDBACK_CATEGORY_OPTIONS, FEEDBACK_MESSAGE_MAX } from '@/helpers/feedback'
import type { FeedbackCategory } from '@/types/feedback'

interface FeedbackFieldsProps {
  idPrefix: string
  category: FeedbackCategory
  onCategoryChange: (category: FeedbackCategory) => void
  message: string
  onMessageChange: (message: string) => void
  includeTechnical: boolean
  onIncludeTechnicalChange: (value: boolean) => void
  /** Error de validación del texto (vacío al enviar). */
  messageError: string | null
  /** Error del envío (429, 502, 503 o de red), con el mensaje del servidor. */
  sendError: string | null
  disabled: boolean
  textareaRef: Ref<HTMLTextAreaElement>
  /** Alto del texto: en una hoja alta el campo crece; en el panel lateral también. */
  className?: string
}

/** Tipo, texto, datos técnicos y notas del formulario de comentarios. El envío lo decide quien lo contiene. */
export function FeedbackFields({
  idPrefix,
  category,
  onCategoryChange,
  message,
  onMessageChange,
  includeTechnical,
  onIncludeTechnicalChange,
  messageError,
  sendError,
  disabled,
  textareaRef,
  className,
}: FeedbackFieldsProps) {
  const chips = useRef<Array<HTMLButtonElement | null>>([])
  const typeLabelId = `${idPrefix}-type`
  const messageId = `${idPrefix}-message`
  const counterId = `${idPrefix}-counter`
  const errorId = `${idPrefix}-message-error`
  const noteId = `${idPrefix}-note`

  const handleChipKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    const current = FEEDBACK_CATEGORY_OPTIONS.findIndex((option) => option.value === category)
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
    if (step === 0) return
    event.preventDefault()
    const next = (current + step + FEEDBACK_CATEGORY_OPTIONS.length) % FEEDBACK_CATEGORY_OPTIONS.length
    const option = FEEDBACK_CATEGORY_OPTIONS[next]
    if (!option) return
    onCategoryChange(option.value)
    chips.current[next]?.focus()
  }

  return (
    <div className={clsx('flex min-h-0 flex-col gap-5', className)}>
      <div className="flex flex-col gap-2">
        <span id={typeLabelId} className="text-[13px] font-semibold text-fg">
          ¿De qué se trata?
        </span>
        <div role="radiogroup" aria-labelledby={typeLabelId} onKeyDown={handleChipKeys} className="flex flex-wrap gap-2">
          {FEEDBACK_CATEGORY_OPTIONS.map((option, index) => {
            const checked = option.value === category
            return (
              <button
                key={option.value}
                ref={(element) => {
                  chips.current[index] = element
                }}
                type="button"
                role="radio"
                aria-checked={checked}
                tabIndex={checked ? 0 : -1}
                disabled={disabled}
                onClick={() => onCategoryChange(option.value)}
                className={clsx(
                  'inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium',
                  'transition-[background-color,border-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
                  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60',
                  checked
                    ? 'border-accent bg-selected font-semibold text-accent'
                    : 'border-border bg-surface text-fg pointer-fine:hover:bg-surface-2',
                )}
              >
                {option.label}
              </button>
            )
          })}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-1.5">
        <label htmlFor={messageId} className="text-[13px] font-semibold text-fg">
          Tu comentario
        </label>
        <div
          className={clsx(
            'relative flex min-h-44 flex-1 flex-col rounded-xl border bg-surface',
            'transition-[border-color,box-shadow] duration-150 ease-(--ease-out) motion-reduce:transition-none',
            'focus-within:border-accent focus-within:ring-[3px] focus-within:ring-selected',
            messageError ? 'border-danger' : 'border-border',
          )}
        >
          <textarea
            ref={textareaRef}
            id={messageId}
            value={message}
            maxLength={FEEDBACK_MESSAGE_MAX}
            disabled={disabled}
            onChange={(event) => onMessageChange(event.target.value)}
            aria-describedby={clsx(counterId, noteId, messageError && errorId)}
            aria-invalid={messageError ? true : undefined}
            aria-required="true"
            className="min-h-0 flex-1 resize-none rounded-xl bg-transparent px-3.5 pt-3 pb-9 text-base text-fg outline-none placeholder:text-fg-muted/70 disabled:opacity-60 lg:text-sm"
          />
          <span id={counterId} className="pointer-events-none absolute right-3.5 bottom-2.5 text-xs text-fg-muted tabular-nums">
            {message.length} / {FEEDBACK_MESSAGE_MAX}
          </span>
        </div>
        {messageError ? (
          <p id={errorId} className="flex items-start gap-1.5 text-xs text-danger">
            <ExclamationCircleIcon aria-hidden="true" className="mt-px size-3.5 shrink-0" />
            {messageError}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-3">
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-fg">
          <input
            type="checkbox"
            checked={includeTechnical}
            disabled={disabled}
            onChange={(event) => onIncludeTechnicalChange(event.target.checked)}
            className="size-5 shrink-0 cursor-pointer rounded-md border-border accent-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          />
          Incluir información técnica (pantalla y navegador)
        </label>
        <p id={noteId} className="text-xs text-fg-muted">
          No incluyas contraseñas ni datos de otras personas.
        </p>
      </div>

      {sendError ? (
        <p role="alert" className="flex items-start gap-1.5 text-sm text-danger">
          <ExclamationCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          {sendError}
        </p>
      ) : null}
    </div>
  )
}

interface FeedbackSentProps {
  headingRef: Ref<HTMLParagraphElement>
}

/** Lo que se ve tras enviar: un visto y el agradecimiento, sin promesas de plazo. */
export function FeedbackSent({ headingRef }: FeedbackSentProps) {
  return (
    <div role="status" className="flex min-h-64 flex-1 flex-col items-center justify-center gap-3 text-center">
      <span aria-hidden="true" className="flex size-14 items-center justify-center rounded-full bg-success/12 text-success">
        <CheckIcon className="size-7" />
      </span>
      <p ref={headingRef} tabIndex={-1} className="text-lg font-semibold text-fg outline-none">
        Gracias, recibimos tu comentario.
      </p>
      <p className="text-sm text-fg-muted">Lo lee el equipo de Vigilia.</p>
    </div>
  )
}
