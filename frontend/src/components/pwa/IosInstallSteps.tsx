import type { ComponentType, SVGProps } from 'react'
import { ArrowUpOnSquareIcon, DevicePhoneMobileIcon, PlusCircleIcon } from '@heroicons/react/24/outline'

interface Step {
  title: string
  detail: string
  icon: ComponentType<SVGProps<SVGSVGElement>>
}

/**
 * Los tres toques para agregar Vigilia a la pantalla de inicio de un iPhone o iPad.
 * El nombre de la opción de iOS varía según la versión y el idioma ("Agregar a inicio" o
 * "Agregar a pantalla de inicio"): se nombra la primera y se avisa de la segunda.
 */
const IOS_INSTALL_STEPS: readonly Step[] = [
  {
    title: 'Toca el botón Compartir',
    detail: 'Está en la barra de abajo de Safari: el cuadrado con una flecha hacia arriba.',
    icon: ArrowUpOnSquareIcon,
  },
  {
    title: 'Elige “Agregar a inicio”',
    detail:
      'Desliza la lista hacia arriba si no lo ves. En algunos iPhone dice “Agregar a pantalla de inicio”. Deja activado “Abrir como app web” y toca Agregar.',
    icon: PlusCircleIcon,
  },
  {
    title: 'Abre Vigilia desde su icono',
    detail: 'Desde ahí, toca “Activar avisos”. Si la abres desde Safari, no funciona.',
    icon: DevicePhoneMobileIcon,
  },
]

/** Guía de 3 pasos para iPhone y iPad, con la nota de qué pasa mientras tanto. */
export function IosInstallSteps() {
  return (
    <div className="flex flex-col gap-4">
      <ol className="flex flex-col gap-3.5">
        {IOS_INSTALL_STEPS.map((step, index) => {
          const Icon = step.icon
          return (
            <li key={step.title} className="flex items-start gap-3.5">
              <span className="relative flex size-11 shrink-0 items-center justify-center rounded-xl bg-selected text-accent">
                <Icon aria-hidden="true" className="size-6" />
                <span
                  aria-hidden="true"
                  className="absolute -top-1.5 -left-1.5 flex size-5 items-center justify-center rounded-full bg-brand text-[11px] font-bold text-brand-fg"
                >
                  {index + 1}
                </span>
              </span>
              <div className="min-w-0 pt-0.5">
                <p className="text-[15px] font-semibold text-fg">
                  <span className="sr-only">Paso {index + 1}: </span>
                  {step.title}
                </p>
                <p className="text-[13px] leading-snug text-fg-muted">{step.detail}</p>
              </div>
            </li>
          )
        })}
      </ol>
      <p className="rounded-xl bg-surface-2 px-3.5 py-3 text-[13px] leading-snug text-fg-muted">
        Mientras tanto verás los avisos al abrir Vigilia. Necesita iPhone o iPad con iOS 16.4 o más nuevo.
      </p>
    </div>
  )
}
