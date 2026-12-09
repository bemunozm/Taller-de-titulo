import { MagnifyingGlassIcon, XMarkIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useRef } from 'react'

interface TraceSearchProps {
  value: string
  onChange: (value: string) => void
  /** Nombre accesible y texto de ayuda, p. ej. "Buscar patente". */
  label: string
  /** Texto de ayuda más corto que el nombre accesible, para anchos reducidos. */
  placeholder?: string
  className?: string
}

/** Buscador de Trazabilidad. 16px en celular: con menos, iOS hace zoom al enfocarlo. */
export function TraceSearch({ value, onChange, label, placeholder, className }: TraceSearchProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)

  return (
    <label
      className={clsx(
        'flex h-11 min-w-0 items-center gap-2 rounded-xl border border-border bg-surface pr-1.5 pl-3.5 text-fg-muted',
        'transition-[border-color,box-shadow] duration-150 ease-(--ease-out) motion-reduce:transition-none',
        'focus-within:border-accent focus-within:ring-[3px] focus-within:ring-selected',
        className,
      )}
    >
      <MagnifyingGlassIcon aria-hidden="true" className="size-[18px] shrink-0" />
      <input
        ref={inputRef}
        type="search"
        aria-label={label}
        placeholder={placeholder ?? label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete="off"
        className="min-w-0 flex-1 bg-transparent text-base text-fg outline-none placeholder:text-fg-muted lg:text-sm [&::-webkit-search-cancel-button]:hidden"
      />
      {value !== '' ? (
        <button
          type="button"
          aria-label="Borrar texto de búsqueda"
          onClick={() => {
            onChange('')
            inputRef.current?.focus()
          }}
          className="flex size-8 shrink-0 items-center justify-center rounded-lg text-fg-muted focus-visible:outline-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2"
        >
          <XMarkIcon aria-hidden="true" className="size-4" />
        </button>
      ) : null}
    </label>
  )
}
