import { ExclamationCircleIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react'
import {
  normalizeShortCode,
  SHORT_CODE_GROUP_LENGTH,
  SHORT_CODE_LENGTH,
} from '@/helpers/shortCode'
import { BIG_ACTION_PRIMARY } from './scannerStyles'

interface ManualCodeEntryProps {
  /** Se llama sola al completar los 8 caracteres, y con "Verificar". */
  onSubmit: (code: string) => void
  /** Se está verificando: no se puede editar ni enviar de nuevo. */
  busy: boolean
  /** Por qué el código no sirvió, bajo el campo. */
  error: string | null
  /** La persona editó el código: el error ya no aplica. */
  onEdit: () => void
  className?: string
}

/** Cabe pegar el código con guion o espacios (`K7MQ-2RX9`, `K7MQ 2RX9`); lo que sobre se descarta al normalizar. */
const MANUAL_INPUT_MAX_LENGTH = 16

function missingText(missing: number): string {
  return missing === 1 ? 'Falta 1 carácter' : `Faltan ${missing} caracteres`
}

/**
 * Entrada del código corto cuando la cámara no lee: 8 casillas en dos grupos.
 * Es UN solo campo de texto (acepta pegar con o sin guion y en minúsculas) con
 * las casillas dibujadas encima: el teclado y el lector de pantalla ven un
 * campo normal. Se verifica solo al completar los 8.
 */
export function ManualCodeEntry({ onSubmit, busy, error, onEdit, className }: ManualCodeEntryProps) {
  const [value, setValue] = useState('')
  const [focused, setFocused] = useState(false)
  const inputId = useId()
  const introId = useId()
  const hintId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const errorId = useId()

  // Tras verificar (el campo se deshabilita mientras tanto) el foco vuelve para corregir.
  useEffect(() => {
    if (!busy && error) inputRef.current?.focus()
  }, [busy, error])

  const isComplete = value.length === SHORT_CODE_LENGTH
  const missing = SHORT_CODE_LENGTH - value.length

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const next = normalizeShortCode(event.target.value).slice(0, SHORT_CODE_LENGTH)
    // Un carácter de más (o no válido) con los 8 ya escritos no cambia el código: no se vuelve a enviar.
    if (next === value) return
    setValue(next)
    onEdit()
    if (next.length === SHORT_CODE_LENGTH && !busy) onSubmit(next)
  }

  const cell = (index: number) => {
    const isCurrent = focused && !busy && index === Math.min(value.length, SHORT_CODE_LENGTH - 1) && !isComplete
    return (
      <span
        key={index}
        aria-hidden="true"
        className={clsx(
          'flex h-[50px] w-9 items-center justify-center rounded-[10px] border-2 bg-surface font-mono text-xl font-bold text-fg transition-colors duration-150 min-[400px]:w-10',
          error ? 'border-danger' : isCurrent ? 'border-accent' : 'border-border',
        )}
      >
        {value[index] ?? ''}
      </span>
    )
  }

  const indices = Array.from({ length: SHORT_CODE_LENGTH }, (_, index) => index)

  return (
    <div className={clsx('flex flex-col gap-3', className)}>
      <label htmlFor={inputId} className="sr-only">
        Código del pase
      </label>
      <p id={introId} className="text-sm text-fg-muted">
        Son las 8 letras y números que aparecen bajo el código del pase.
      </p>

      <div className="relative">
        <div className="flex items-center justify-between gap-1.5" aria-hidden="true">
          {indices.slice(0, SHORT_CODE_GROUP_LENGTH).map(cell)}
          <span className="h-0.5 w-2.5 shrink-0 rounded-full bg-border" />
          {indices.slice(SHORT_CODE_GROUP_LENGTH).map(cell)}
        </div>
        <input
          id={inputId}
          ref={inputRef}
          type="text"
          value={value}
          disabled={busy}
          maxLength={MANUAL_INPUT_MAX_LENGTH}
          onChange={handleChange}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          autoFocus
          // Dentro de una hoja modal, el foco inicial de Headless UI busca este atributo.
          data-autofocus=""
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          inputMode="text"
          enterKeyHint="go"
          aria-describedby={error ? `${introId} ${hintId} ${errorId}` : `${introId} ${hintId}`}
          aria-invalid={error ? true : undefined}
          className="absolute inset-0 size-full cursor-text bg-transparent text-transparent caret-transparent opacity-0 outline-none"
        />
      </div>

      {error ? (
        <p id={errorId} role="alert" className="flex items-center gap-2 text-sm text-danger">
          <ExclamationCircleIcon aria-hidden="true" className="size-[18px] shrink-0" />
          {error}
        </p>
      ) : null}

      <button type="button" className={BIG_ACTION_PRIMARY} disabled={!isComplete || busy} onClick={() => onSubmit(value)}>
        {busy ? 'Verificando…' : 'Verificar'}
      </button>
      <p id={hintId} className="text-center text-xs text-fg-muted">
        {isComplete ? 'Código completo' : missingText(missing)}
      </p>
    </div>
  )
}
