import { useRef } from 'react'
import clsx from 'clsx'
import { MagnifyingGlassIcon, XMarkIcon } from '@heroicons/react/20/solid'

interface CameraSearchFieldProps {
  value: string
  onChange: (value: string) => void
  onClear: () => void
  className?: string
}

/** Buscador de cámaras. 16px en celular: con menos, iOS hace zoom al enfocarlo. */
export function CameraSearchField({ value, onChange, onClear, className }: CameraSearchFieldProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)

  return (
    <label
      className={clsx(
        'flex h-11 items-center gap-2 rounded-[10px] border border-border bg-surface px-3 text-fg-muted',
        'transition-[border-color,box-shadow] duration-150 ease-(--ease-out) motion-reduce:transition-none',
        'focus-within:border-accent focus-within:ring-[3px] focus-within:ring-selected',
        className,
      )}
    >
      <MagnifyingGlassIcon aria-hidden="true" className="size-[18px] shrink-0" />
      <input
        ref={inputRef}
        type="search"
        aria-label="Buscar cámara"
        placeholder="Buscar por nombre o ubicación"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete="off"
        className="min-w-0 flex-1 bg-transparent text-base text-fg outline-none placeholder:text-fg-muted lg:text-sm [&::-webkit-search-cancel-button]:appearance-none"
      />
      {value !== '' ? (
        <button
          type="button"
          aria-label="Borrar texto de búsqueda"
          onClick={() => {
            onClear()
            inputRef.current?.focus()
          }}
          className={clsx(
            'relative flex size-7 shrink-0 items-center justify-center rounded-full bg-surface-2 text-fg',
            'after:absolute after:-inset-2 active:scale-[0.97] motion-reduce:active:scale-100',
            'transition-[scale,background-color] duration-150 ease-(--ease-out) motion-reduce:transition-none',
            'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
          )}
        >
          <XMarkIcon aria-hidden="true" className="size-4" />
        </button>
      ) : null}
    </label>
  )
}
