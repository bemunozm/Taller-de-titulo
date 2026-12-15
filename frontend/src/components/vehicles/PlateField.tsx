import { CheckIcon, ExclamationTriangleIcon, LockClosedIcon } from '@heroicons/react/16/solid'
import clsx from 'clsx'
import { useState, type ReactNode } from 'react'
import { getPlateStatus, getPlateSlots, PLATE_MAX_LENGTH, type PlateTone } from '@/helpers/plateField'
import { normalizePlate } from '@/helpers/visitsView'

interface PlateFieldProps {
  /** `id` del campo: lo usa la etiqueta "Patente" del formulario. */
  id: string
  /** Patente normalizada (solo A-Z y 0-9). */
  value: string
  onChange: (value: string) => void
  /** Sin `condominium.view-all` la patente no se cambia al editar. */
  locked?: boolean
  lockedHint?: string
  /** Ya existe un vehículo con esa patente (409 del servidor). */
  duplicate?: boolean
  /** Enlace "Ver ese vehículo" junto al aviso de duplicada. */
  onViewDuplicate?: () => void
  /** Error del formulario. */
  error?: string
  autoFocus?: boolean
}

const RING: Record<PlateTone, string> = {
  neutral: 'group-focus-within:ring-4 group-focus-within:ring-accent/25',
  success: 'ring-4 ring-success/30',
  warning: 'ring-4 ring-warning/30',
  danger: 'ring-4 ring-danger/30',
}

const MESSAGE_TONE: Record<PlateTone, string> = {
  neutral: 'text-fg-muted',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
}

/**
 * El campo de la patente ES la patente: lo que se escribe aparece dibujado sobre ella, con los puntos
 * en su sitio, porque el portón exige una coincidencia exacta y un error de tipeo debe saltar a la vista.
 * Debajo, un `<input>` real (transparente) recibe el teclado, el pegado y el foco, así que funciona con
 * lectores de pantalla y teclados móviles. Pegar "kj-tr 42" lo limpia.
 */
export function PlateField({ id, value, onChange, locked = false, lockedHint, duplicate = false, onViewDuplicate, error, autoFocus }: PlateFieldProps) {
  const [focused, setFocused] = useState(false)
  const status = getPlateStatus({ value, focused, locked, lockedHint, duplicate, error })
  const slots = getPlateSlots(value, focused)
  // El espacio que espera el siguiente carácter se marca mientras se escribe.
  const activeSlot = focused && !locked && value.length < slots.length ? value.length : -1
  const messageId = `${id}-message`

  let icon: ReactNode = null
  if (status.kind === 'valid') icon = <CheckIcon aria-hidden="true" className="size-4 shrink-0 animate-char-in motion-reduce:animate-none" />
  else if (status.kind === 'uncommon') icon = <ExclamationTriangleIcon aria-hidden="true" className="size-4 shrink-0" />
  else if (status.kind === 'locked') icon = <LockClosedIcon aria-hidden="true" className="size-4 shrink-0" />

  return (
    <div className="group relative flex flex-col items-center gap-2.5 rounded-[18px] bg-surface-2 px-4 pt-5 pb-3.5">
      <span
        className={clsx(
          'inline-flex flex-col items-center rounded-xl border-[2.5px] border-[#0b1f33] bg-white px-4 pt-2.5 pb-1.5 font-mono font-bold text-[#0b1f33] sm:px-5',
          'transition-shadow duration-150 ease-(--ease-out) motion-reduce:transition-none',
          locked ? 'opacity-60' : RING[status.tone],
        )}
      >
        <span aria-hidden="true" className="flex gap-[0.04em] text-[28px] leading-none sm:text-[34px]">
          {slots.map((slot, index) => (
            <span key={`slot-${index}`} className="inline-flex">
              {slot.dotBefore ? <i className="px-[0.02em] not-italic opacity-35">·</i> : null}
              {slot.char ? (
                <span key={`${index}-${slot.char}`} className="animate-char-in motion-reduce:animate-none">
                  {slot.char}
                </span>
              ) : (
                <span className={index === activeSlot ? 'text-accent' : 'text-[#c3ced8]'}>_</span>
              )}
            </span>
          ))}
        </span>
        <em aria-hidden="true" className="mt-1 font-sans text-[9px] leading-none font-semibold tracking-[0.3em] not-italic">
          CHILE
        </em>
      </span>

      <input
        id={id}
        type="text"
        value={value}
        readOnly={locked}
        autoFocus={autoFocus}
        autoComplete="off"
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="done"
        aria-invalid={status.kind === 'error' || status.kind === 'duplicate' ? true : undefined}
        aria-describedby={status.message ? messageId : undefined}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(event) => onChange(normalizePlate(event.target.value).slice(0, PLATE_MAX_LENGTH))}
        // 16 px: con menos, iOS hace zoom al enfocar.
        className="absolute inset-0 size-full cursor-text rounded-[18px] text-base text-transparent opacity-0 caret-transparent outline-none read-only:cursor-not-allowed"
      />

      <p
        id={messageId}
        aria-live="polite"
        className={clsx('relative z-10 flex min-h-5 items-center justify-center gap-1.5 text-center text-[13px] leading-snug font-semibold', MESSAGE_TONE[status.tone])}
      >
        {icon}
        <span>
          {status.message}
          {status.kind === 'duplicate' && onViewDuplicate ? (
            <>
              {' '}
              <button
                type="button"
                onClick={onViewDuplicate}
                className="inline-flex min-h-11 items-center rounded px-1 font-semibold text-accent underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:underline"
              >
                · Ver ese vehículo
              </button>
            </>
          ) : null}
        </span>
      </p>
    </div>
  )
}
