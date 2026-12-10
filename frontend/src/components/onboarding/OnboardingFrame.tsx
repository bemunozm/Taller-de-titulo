import { ArrowLeftIcon } from '@heroicons/react/16/solid'
import clsx from 'clsx'
import { useEffect, useRef, type ComponentType, type ReactNode, type SVGProps } from 'react'
import { Button } from '@/components/ui/Button'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON, TEXT_BUTTON } from '@/components/visits/visitButtonStyles'

// ---------------------------------------------------------------------------------------------
// Marco de la página: logo, progreso y la columna donde vive cada paso
// ---------------------------------------------------------------------------------------------

interface OnboardingFrameProps {
  /** Posición del paso actual, desde 0. */
  stepIndex: number
  stepCount: number
  stepTitle: string
  children: ReactNode
}

export function OnboardingFrame({ stepIndex, stepCount, stepTitle, children }: OnboardingFrameProps) {
  const position = stepIndex + 1
  const percent = Math.round((position / stepCount) * 100)

  return (
    <div className="flex min-h-dvh flex-col bg-bg text-fg">
      <header className="mx-auto flex w-full max-w-xl flex-col gap-3 px-5 pt-[max(1.25rem,env(safe-area-inset-top))] pb-2 sm:pt-8">
        <div className="flex items-center justify-between gap-3">
          <span className="text-lg font-bold tracking-tight">
            Vigil<span className="text-brand-light">IA+</span>
          </span>
          <p className="text-[13px] font-medium text-fg-muted">
            Paso {position} de {stepCount}
          </p>
        </div>
        <div
          role="progressbar"
          aria-label="Avance de la configuración"
          aria-valuemin={1}
          aria-valuemax={stepCount}
          aria-valuenow={position}
          aria-valuetext={`Paso ${position} de ${stepCount}: ${stepTitle}`}
          className="h-1.5 overflow-hidden rounded-full bg-surface-2"
        >
          <div
            className="h-full rounded-full bg-brand transition-[width] duration-300 ease-(--ease-out) motion-reduce:transition-none"
            style={{ width: `${percent}%` }}
          />
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col">{children}</main>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Un paso: título, contenido y barra de acciones fija abajo
// ---------------------------------------------------------------------------------------------

type Icon = ComponentType<SVGProps<SVGSVGElement>>

export interface StepPrimaryAction {
  label: string
  onClick: () => void
  disabled?: boolean
  /** Texto mientras se guarda; el botón queda deshabilitado. */
  pending?: boolean
  pendingLabel?: string
}

interface StepScaffoldProps {
  icon: Icon
  title: string
  lead?: ReactNode
  children: ReactNode
  primary: StepPrimaryAction
  /** `null` en el primer paso. */
  onBack: (() => void) | null
  /** "Ahora no": solo en los pasos opcionales que aún no se hicieron. */
  onSkip?: (() => void) | null
  /** Acción extra junto al botón principal (p. ej. "Agregar otro"). */
  secondary?: { label: string; onClick: () => void; disabled?: boolean }
}

/**
 * Estructura común de los pasos. El título recibe el foco al entrar: quien usa lector de pantalla oye en qué
 * paso está y quien navega con teclado parte desde arriba. Los botones quedan fijos al pie, a la altura
 * del pulgar, con la zona segura del iPhone descontada.
 */
export function StepScaffold({ icon: StepIcon, title, lead, children, primary, onBack, onSkip, secondary }: StepScaffoldProps) {
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true })
  }, [])

  const primaryBusy = primary.pending === true

  return (
    <div className="flex flex-1 flex-col motion-safe:animate-step-in">
      <div className="flex flex-col gap-6 px-5 pt-6 pb-8 sm:pt-10">
        <div className="flex flex-col gap-3">
          <span aria-hidden="true" className="flex size-12 items-center justify-center rounded-2xl bg-selected text-accent">
            <StepIcon className="size-6" />
          </span>
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="text-[26px] leading-tight font-semibold tracking-[-0.015em] text-balance text-fg outline-none sm:text-3xl"
          >
            {title}
          </h1>
          {lead ? <div className="text-[15px] leading-relaxed text-fg-muted">{lead}</div> : null}
        </div>
        {children}
      </div>

      <div className="sticky bottom-0 z-10 mt-auto border-t border-hairline bg-bg/95 px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur supports-[backdrop-filter]:bg-bg/85">
        <div className="flex items-center gap-2.5">
          {onBack ? (
            <button type="button" onClick={onBack} className={clsx(SECONDARY_BUTTON, 'shrink-0 px-3.5')} aria-label="Atrás">
              <ArrowLeftIcon aria-hidden="true" className="size-4" />
              <span className="hidden min-[400px]:inline">Atrás</span>
            </button>
          ) : null}
          {secondary ? (
            <button type="button" onClick={secondary.onClick} disabled={secondary.disabled} className={clsx(SECONDARY_BUTTON, 'min-w-0 flex-1')}>
              {secondary.label}
            </button>
          ) : null}
          <Button
            type="button"
            color="brand"
            disabled={primary.disabled || primaryBusy}
            onClick={primary.onClick}
            className={clsx(BRAND_BUTTON_FIT, 'min-w-0 flex-[1.6]')}
          >
            {primaryBusy ? (primary.pendingLabel ?? 'Guardando…') : primary.label}
          </Button>
        </div>
        {onSkip ? (
          <button type="button" onClick={onSkip} disabled={primaryBusy} className={clsx(TEXT_BUTTON, 'mt-1 w-full text-fg-muted')}>
            Ahora no
          </button>
        ) : null}
      </div>
    </div>
  )
}
