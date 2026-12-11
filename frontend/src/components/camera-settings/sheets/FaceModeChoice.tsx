import clsx from 'clsx'
import { useId, useRef, type KeyboardEvent } from 'react'
import type { GuardianFaceMode } from '@/types/index'

export interface FaceModeOption {
  value: GuardianFaceMode
  title: string
  description: string
}

interface FaceModeChoiceProps {
  /** Id del título de la sección, que nombra el grupo. */
  labelledBy: string
  options: ReadonlyArray<FaceModeOption>
  value: GuardianFaceMode
  onChange: (value: GuardianFaceMode) => void
  /** Todo el grupo es de solo lectura (sin permiso, Guardián apagado o guardando). La opción actual se sigue viendo. */
  disabled?: boolean
  /** Opciones que no se pueden elegir y por qué; el motivo se muestra y se lee junto a la opción. */
  unavailable?: Partial<Record<GuardianFaceMode, string>>
}

/**
 * Grupo de opciones de una sola elección (`radiogroup`): Tab entra al grupo, las flechas, Inicio y Fin pasan de una
 * opción a otra y la eligen. Las opciones no disponibles se muestran con su motivo y las flechas las saltan.
 */
export function FaceModeChoice({ labelledBy, options, value, onChange, disabled = false, unavailable = {} }: FaceModeChoiceProps) {
  const baseId = useId()
  const refs = useRef(new Map<GuardianFaceMode, HTMLDivElement>())

  const isOperable = (mode: GuardianFaceMode) => !disabled && (unavailable[mode] === undefined || mode === value)
  const enabledModes = options.map((option) => option.value).filter(isOperable)

  const move = (event: KeyboardEvent<HTMLDivElement>, from: GuardianFaceMode) => {
    const keyStep: Partial<Record<string, number>> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }
    let target: GuardianFaceMode | undefined
    if (event.key in keyStep) {
      const step = keyStep[event.key] ?? 1
      const at = enabledModes.indexOf(from)
      if (at === -1 || enabledModes.length === 0) return
      target = enabledModes[(at + step + enabledModes.length) % enabledModes.length]
    } else if (event.key === 'Home') {
      target = enabledModes[0]
    } else if (event.key === 'End') {
      target = enabledModes[enabledModes.length - 1]
    } else if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault()
      if (isOperable(from)) onChange(from)
      return
    } else {
      return
    }
    event.preventDefault()
    if (target === undefined) return
    onChange(target)
    refs.current.get(target)?.focus()
  }

  return (
    <div role="radiogroup" aria-labelledby={labelledBy} aria-disabled={disabled || undefined} className="flex flex-col gap-2">
      {options.map((option) => {
        const checked = option.value === value
        const reason = unavailable[option.value]
        const operable = isOperable(option.value)
        const descriptionId = `${baseId}-${option.value}-description`
        const reasonId = `${baseId}-${option.value}-reason`
        return (
          <div
            key={option.value}
            ref={(node) => {
              if (node) refs.current.set(option.value, node)
              else refs.current.delete(option.value)
            }}
            role="radio"
            aria-checked={checked}
            aria-disabled={!operable || undefined}
            aria-describedby={reason ? `${descriptionId} ${reasonId}` : descriptionId}
            // Con ninguna opción operable el grupo igual debe poder leerse con el teclado: la elegida entra en el orden de Tab.
            tabIndex={checked ? 0 : -1}
            onClick={() => {
              if (operable) onChange(option.value)
            }}
            onKeyDown={(event) => move(event, option.value)}
            className={clsx(
              'flex min-h-11 items-start gap-3 rounded-[14px] border px-3.5 py-3 text-left transition-[background-color,border-color] duration-150 ease-(--ease-out) motion-reduce:transition-none',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
              checked ? 'border-accent bg-selected' : 'border-border bg-surface',
              operable ? 'cursor-pointer' : 'cursor-default',
              operable && !checked && 'pointer-fine:hover:bg-surface-2',
              !operable && !checked && 'opacity-70',
            )}
          >
            <span
              aria-hidden="true"
              className={clsx('mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border-2', checked ? 'border-accent' : 'border-border')}
            >
              {checked ? <span className="size-2.5 rounded-full bg-accent" /> : null}
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-sm font-semibold text-fg">{option.title}</span>
              <span id={descriptionId} className="text-[13px] leading-snug text-fg-muted">
                {option.description}
              </span>
              {reason ? (
                <span id={reasonId} className="mt-1 text-[13px] leading-snug font-medium text-fg">
                  {reason}
                </span>
              ) : null}
            </span>
          </div>
        )
      })}
    </div>
  )
}
