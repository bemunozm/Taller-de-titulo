import { ArrowLeftIcon, CheckIcon } from '@heroicons/react/16/solid'
import clsx from 'clsx'
import { useEffect, useRef, type ComponentType, type ReactNode, type Ref, type SVGProps } from 'react'
import { Button } from '@/components/ui/Button'
import { SECONDARY_BUTTON, TEXT_BUTTON } from '@/components/visits/visitButtonStyles'
import { useVisualViewportBox } from '@/hooks/useVisualViewportBox'

// ---------------------------------------------------------------------------------------------
// Marco de la página: cabecera fija, contenido con su propio scroll y pie fuera del scroll
// ---------------------------------------------------------------------------------------------

interface OnboardingFrameProps {
  /** Posición del paso actual, desde 0. */
  stepIndex: number
  stepCount: number
  stepTitle: string
  /** Los pasos en orden, para la lista lateral de PC. */
  steps?: ReadonlyArray<{ id: string; title: string }>
  /** Normalmente un `StepScaffold`, que aporta la zona con scroll y el pie. */
  children: ReactNode
}

/**
 * Tres zonas con el alto de la pantalla: cabecera (logo, "Paso n de 8", barra), contenido que se desplaza por
 * dentro y pie propio, opaco y fuera del scroll. Nada queda detrás del pie. En celular, con el teclado abierto
 * el marco se acota a la zona visible (como las hojas) y la cabecera se esconde para dar sitio. En PC (desde
 * 1024 px) la lista de pasos va al costado y el contenido vive en una tarjeta; la cabecera pasa a ser solo para
 * lectores de pantalla.
 */
export function OnboardingFrame({ stepIndex, stepCount, stepTitle, steps, children }: OnboardingFrameProps) {
  const position = stepIndex + 1
  const percent = Math.round((position / stepCount) * 100)
  const keyboard = useVisualViewportBox(true)

  return (
    <div
      data-keyboard={keyboard ? '' : undefined}
      style={keyboard ? { top: keyboard.top, height: keyboard.height, bottom: 'auto' } : undefined}
      className="group fixed inset-0 flex flex-col overflow-hidden bg-bg text-fg"
    >
      <header className="mx-auto flex w-full max-w-xl shrink-0 flex-col gap-3 px-5 pt-[max(1.25rem,env(safe-area-inset-top))] pb-3 sm:pt-8 max-lg:group-data-[keyboard]:hidden lg:sr-only">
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
          className="flex h-1.5 gap-1"
        >
          {Array.from({ length: stepCount }, (_unused, slot) => (
            <span
              key={slot}
              className={clsx(
                'h-full flex-1 rounded-full transition-colors duration-300 ease-(--ease-out) motion-reduce:transition-none',
                slot < position ? 'bg-brand' : 'bg-surface-2',
              )}
            />
          ))}
        </div>
        <span className="sr-only">{percent} % completado</span>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row lg:justify-center lg:gap-16 lg:px-8 lg:py-10">
        {steps ? <StepRail steps={steps} currentIndex={stepIndex} /> : null}
        <main className="flex min-h-0 w-full min-w-0 flex-1 flex-col lg:max-w-[686px] lg:overflow-hidden lg:rounded-[22px] lg:bg-surface lg:shadow-card">
          {children}
        </main>
      </div>
    </div>
  )
}

/** Lista de los pasos al costado (solo PC). Repite lo que ya dice la barra de avance, por eso no se lee dos veces. */
function StepRail({ steps, currentIndex }: { steps: ReadonlyArray<{ id: string; title: string }>; currentIndex: number }) {
  return (
    <div aria-hidden="true" className="hidden lg:flex lg:w-52 lg:shrink-0 lg:flex-col lg:gap-9 lg:pt-1">
      <span className="text-lg font-bold tracking-tight">
        Vigil<span className="text-brand-light">IA+</span>
      </span>
      <ol className="flex flex-col gap-3.5">
        {steps.map((step, slot) => {
          const done = slot < currentIndex
          const current = slot === currentIndex
          return (
            <li key={step.id} className={clsx('flex items-center gap-3 text-sm', current ? 'font-semibold text-fg' : 'text-fg-muted')}>
              <span
                className={clsx(
                  'flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
                  done && 'bg-success/15 text-success',
                  current && 'bg-brand text-brand-fg',
                  !done && !current && 'bg-surface-2 text-fg-muted',
                )}
              >
                {done ? <CheckIcon className="size-4" /> : slot + 1}
              </span>
              {step.title}
            </li>
          )
        })}
      </ol>
      <p className="text-xs leading-snug text-fg-muted">Puedes cerrar y seguir después: retomamos en el paso donde quedaste.</p>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Un paso: título y contenido con scroll propio, y el pie de acciones aparte
// ---------------------------------------------------------------------------------------------

type Icon = ComponentType<SVGProps<SVGSVGElement>>

/**
 * Botón principal del pie: una sola línea siempre (el pie mantiene su alto) y relleno justo para que quepa junto a
 * la flecha y "Ahora no" en celulares de 360 a 430 px.
 */
const PRIMARY_FOOTER_BUTTON = 'min-h-11 items-center! rounded-xl! px-2.5! text-sm! whitespace-nowrap max-[359px]:text-[13px]! lg:px-4!'

export interface StepPrimaryAction {
  label: string
  /** Versión visual más corta para menos de 360 px; el nombre accesible sigue siendo `label`. */
  shortLabel?: string
  onClick: () => void
  disabled?: boolean
  /** Icono antes del texto (decorativo). */  icon?: Icon
  /** Para devolverle el foco al botón (la captura del rostro lo deshabilita mientras revisa una foto). */
  buttonRef?: Ref<HTMLButtonElement>
  /** Texto mientras se guarda; el botón queda deshabilitado. */
  pending?: boolean
  pendingLabel?: string
}

interface StepScaffoldProps {
  /** Sin icono, la cabecera lleva solo el título. */
  icon?: Icon
  title: string
  /** En celular, el título (y el texto de apoyo) solo para lectores de pantalla: la pantalla ya se explica sola (la cámara en vivo). En PC se ve siempre. */
  hideHeading?: boolean
  /** En celular el contenido toma el alto de la zona con scroll y un hijo flexible (la cámara) se ajusta a lo que sobra; si ni así cabe, hace scroll. */
  fill?: boolean
  /** Pantalla de logro: cabecera centrada con el icono grande en un círculo de éxito (el resultado de un registro). */
  hero?: boolean
  lead?: ReactNode
  children: ReactNode
  primary: StepPrimaryAction
  /** `null` en el primer paso. */
  onBack: (() => void) | null
  /** "Ahora no": solo en los pasos opcionales que aún no se hicieron. */
  onSkip?: (() => void) | null
  /** Texto de la salida; por defecto "Ahora no". */
  skipLabel?: string
  /** `secondary`: botón con borde (una salida que también cuenta como terminar). */
  skipVariant?: 'text' | 'secondary'
  /** Zona sobre la fila de botones, dentro del pie (la casilla de Privacidad). */
  footerTop?: ReactNode
}

/**
 * Estructura común de los pasos. Devuelve dos hermanos dentro del marco: la zona que hace scroll y el pie. El pie
 * no es hijo de la zona con scroll ni usa `sticky`: es una franja propia, opaca y de alto estable, con UNA sola
 * fila (Atrás, "Ahora no" y el botón principal). El título recibe el foco al entrar.
 */
export function StepScaffold({
  icon: StepIcon,
  title,
  hideHeading = false,
  fill = false,
  hero = false,
  lead,
  children,
  primary,
  onBack,
  onSkip,
  skipLabel = 'Ahora no',
  skipVariant = 'text',
  footerTop,
}: StepScaffoldProps) {
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true })
  }, [])

  const primaryBusy = primary.pending === true

  return (
    <>
      <div data-onboarding-scroll="" className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
        <div
          className={clsx(
            'mx-auto flex w-full max-w-xl flex-col gap-6 px-5 pt-5 pb-8 sm:pt-8 lg:max-w-none lg:px-8 lg:pt-8 motion-safe:animate-step-in',
            fill && 'max-lg:h-full max-lg:gap-3 max-lg:pb-4',
          )}
        >
          <div className={clsx('flex flex-col gap-3', fill && 'max-lg:gap-1', hero && 'items-center text-center', hideHeading && 'max-lg:sr-only')}>
            {StepIcon ? (
              hero ? (
                <span aria-hidden="true" className="mb-2 flex size-20 items-center justify-center rounded-full bg-success/15 text-success ring-8 ring-success/10">
                  <StepIcon className="size-9" />
                </span>
              ) : (
                <span aria-hidden="true" className="flex size-12 items-center justify-center rounded-2xl bg-selected text-accent">
                  <StepIcon className="size-6" />
                </span>
              )
            ) : null}
            <h1
              ref={headingRef}
              tabIndex={-1}
              className={clsx(
                'text-[26px] leading-tight font-semibold tracking-[-0.015em] text-balance text-fg outline-none sm:text-3xl',
                fill && 'max-lg:text-2xl',
              )}
            >
              {title}
            </h1>
            {lead ? <div className={clsx('text-[15px] leading-relaxed text-fg-muted', fill && 'max-lg:text-sm max-lg:leading-snug')}>{lead}</div> : null}
          </div>
          {children}
        </div>
      </div>

      <footer data-onboarding-footer="" className="shrink-0 border-t border-hairline bg-surface shadow-[0_-8px_20px_-14px_rgb(15_23_42/0.25)] lg:shadow-none">
        <div className="mx-auto flex w-full max-w-xl flex-col gap-3 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] group-data-[keyboard]:pb-3 sm:px-5 lg:max-w-none lg:px-8 lg:pt-4 lg:pb-5">
          {footerTop}
          <div className="flex items-center gap-2 lg:gap-2.5">
            {onBack ? (
              <button type="button" onClick={onBack} className={clsx(SECONDARY_BUTTON, 'min-w-11 shrink-0 max-lg:px-3!')} aria-label="Atrás">
                <ArrowLeftIcon aria-hidden="true" className="size-4" />
                {/* Con "Ahora no" al lado, en celular queda solo la flecha: el botón principal necesita el sitio. */}
                <span className={onSkip ? 'hidden lg:inline' : 'hidden min-[400px]:inline'}>Atrás</span>
              </button>
            ) : null}
            {onSkip ? (
              <button
                type="button"
                onClick={onSkip}
                disabled={primaryBusy}
                className={clsx(skipVariant === 'secondary' ? SECONDARY_BUTTON : TEXT_BUTTON, 'shrink-0 max-lg:px-2.5!')}
              >
                {skipLabel}
              </button>
            ) : null}
            <Button
              ref={primary.buttonRef}
              type="button"
              color="brand"
              disabled={primary.disabled || primaryBusy}
              onClick={primary.onClick}
              className={clsx(PRIMARY_FOOTER_BUTTON, 'min-w-0 flex-1 lg:ml-auto lg:flex-none lg:min-w-48')}
            >
              {primaryBusy ? (
                (primary.pendingLabel ?? 'Guardando…')
              ) : primary.shortLabel ? (
                <>
                  {/* El nombre accesible es siempre el completo; la versión corta solo se ve en pantallas muy angostas. */}
                  <span className="max-[359px]:sr-only">{primary.label}</span>
                  <span aria-hidden="true" className="hidden max-[359px]:inline">
                    {primary.shortLabel}
                  </span>
                </>
              ) : primary.icon ? (
                <>
                  <primary.icon aria-hidden="true" className="size-4 shrink-0" />
                  {primary.label}
                </>
              ) : (
                primary.label
              )}
            </Button>
          </div>
        </div>
      </footer>
    </>
  )
}
