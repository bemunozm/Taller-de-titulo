import { ComputerDesktopIcon, MoonIcon, SunIcon } from '@heroicons/react/20/solid'
import clsx from 'clsx'
import { useRef, type ComponentType, type KeyboardEvent, type SVGProps } from 'react'
import { useTheme } from '@/hooks/useTheme'
import type { ThemePreference } from '@/helpers/theme'

interface ThemeOption {
  value: ThemePreference
  /** Nombre accesible del control compacto (solo iconos). */
  name: string
  /** Texto visible en la variante con etiquetas. */
  label: string
  icon: ComponentType<SVGProps<SVGSVGElement>>
}

const THEME_OPTIONS: ReadonlyArray<ThemeOption> = [
  { value: 'light', name: 'Claro', label: 'Claro', icon: SunIcon },
  { value: 'dark', name: 'Oscuro', label: 'Oscuro', icon: MoonIcon },
  { value: 'system', name: 'Según el equipo', label: 'Sistema', icon: ComputerDesktopIcon },
]

interface ThemePickerProps {
  /**
   * `compact`: tres iconos de 36 px de alto (zona de clic de 44 px) para una fila de menú.
   * `labeled`: a todo el ancho y con el nombre de cada opción, para una hoja.
   */
  variant?: 'compact' | 'labeled'
  className?: string
}

/**
 * Claro, oscuro o según el equipo, como un grupo de opciones: se entra con Tab, se cambia con las flechas
 * (también Inicio y Fin) y la opción elegida queda marcada. La preferencia vive solo en este equipo.
 */
export function ThemePicker({ variant = 'compact', className }: ThemePickerProps) {
  const { preference, setPreference } = useTheme()
  const buttons = useRef<Array<HTMLButtonElement | null>>([])
  const labeled = variant === 'labeled'

  const choose = (index: number) => {
    const option = THEME_OPTIONS[(index + THEME_OPTIONS.length) % THEME_OPTIONS.length]
    if (!option) return
    setPreference(option.value)
    buttons.current[THEME_OPTIONS.indexOf(option)]?.focus()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const current = THEME_OPTIONS.findIndex((option) => option.value === preference)
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        event.preventDefault()
        choose(current + 1)
        break
      case 'ArrowLeft':
      case 'ArrowUp':
        event.preventDefault()
        choose(current - 1)
        break
      case 'Home':
        event.preventDefault()
        choose(0)
        break
      case 'End':
        event.preventDefault()
        choose(THEME_OPTIONS.length - 1)
        break
      default:
    }
  }

  return (
    <div
      role="radiogroup"
      aria-label="Tema"
      onKeyDown={handleKeyDown}
      className={clsx(
        'gap-0.5 rounded-[10px] bg-surface-2 p-[3px]',
        labeled ? 'grid w-full grid-cols-3' : 'inline-flex h-9 items-center',
        className,
      )}
    >
      {THEME_OPTIONS.map((option, index) => {
        const checked = option.value === preference
        const Icon = option.icon
        return (
          <button
            key={option.value}
            ref={(element) => {
              buttons.current[index] = element
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={labeled ? undefined : option.name}
            tabIndex={checked ? 0 : -1}
            onClick={() => setPreference(option.value)}
            className={clsx(
              'relative inline-flex items-center justify-center gap-2 rounded-lg text-sm',
              'transition-[background-color,color,box-shadow,scale] duration-150 ease-(--ease-out) active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
              labeled
                ? 'min-h-11 px-2'
                : 'h-[30px] w-11 before:absolute before:inset-x-0 before:-inset-y-[7px] before:content-[""]',
              checked
                ? 'bg-surface font-semibold text-fg shadow-[0_1px_2px_rgba(4,10,18,0.25)]'
                : 'font-medium text-fg-muted pointer-fine:hover:text-fg',
            )}
          >
            <Icon aria-hidden="true" className="size-4 shrink-0" />
            {labeled ? option.label : null}
          </button>
        )
      })}
    </div>
  )
}
