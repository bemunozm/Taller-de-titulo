import { ComputerDesktopIcon, MoonIcon, SunIcon } from '@heroicons/react/20/solid'
import clsx from 'clsx'
import { useTheme } from '@/hooks/useTheme'
import type { ThemePreference } from '@/helpers/theme'
import { SegmentedControl, type SegmentedControlOption } from './SegmentedControl'

const THEME_OPTIONS: ReadonlyArray<SegmentedControlOption<ThemePreference>> = [
  { value: 'light', label: 'Claro', icon: SunIcon },
  { value: 'dark', label: 'Oscuro', icon: MoonIcon },
  { value: 'system', label: 'Sistema', icon: ComputerDesktopIcon },
]

interface ThemeSelectorProps {
  className?: string
}

/** Claro / Oscuro / Sistema, para el menú del usuario o la configuración. */
export function ThemeSelector({ className }: ThemeSelectorProps) {
  const { preference, setPreference } = useTheme()

  return (
    <SegmentedControl
      aria-label="Tema"
      options={THEME_OPTIONS}
      value={preference}
      onChange={setPreference}
      className={className}
    />
  )
}

interface ThemeToggleButtonProps {
  className?: string
}

/** Botón de icono para la barra superior: alterna entre claro y oscuro. */
export function ThemeToggleButton({ className }: ThemeToggleButtonProps) {
  const { resolvedTheme, setPreference } = useTheme()
  const isDark = resolvedTheme === 'dark'
  const Icon = isDark ? SunIcon : MoonIcon

  return (
    <button
      type="button"
      aria-label={isDark ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'}
      onClick={() => setPreference(isDark ? 'light' : 'dark')}
      className={clsx(
        'inline-flex size-11 items-center justify-center rounded-lg text-fg-muted sm:size-10',
        'transition-[background-color,color,transform] duration-150 ease-(--ease-out) active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        'pointer-fine:hover:bg-surface-2 pointer-fine:hover:text-fg',
        className,
      )}
    >
      <Icon aria-hidden="true" className="size-5" />
    </button>
  )
}
