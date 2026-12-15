import type { ComponentType, SVGProps } from 'react'
import { ChevronRightIcon, PhoneIcon, TicketIcon } from '@heroicons/react/24/outline'
import { VISITOR_ENTER } from './visitorStyles'

export type VisitorActionId = 'code' | 'call'

interface VisitorAction {
  id: VisitorActionId
  title: string
  description: string
  icon: ComponentType<SVGProps<SVGSVGElement>>
}

/**
 * Cada acción del inicio es un ítem de esta lista: sumar otra es agregar un elemento y su pantalla. El código va
 * primero: quien ya tiene uno entra en un paso; llamar es el camino de quien llega sin invitación.
 */
const VISITOR_ACTIONS: ReadonlyArray<VisitorAction> = [
  {
    id: 'code',
    title: 'Tengo un código de visita',
    description: 'El que te enviaron, por ejemplo K7MQ-2RX9',
    icon: TicketIcon,
  },
  {
    id: 'call',
    title: 'Llamar a una casa',
    description: 'Habla con la conserje digital para que avise a quien visitas',
    icon: PhoneIcon,
  },
]

interface VisitorHomeProps {
  condominiumName: string
  onSelect: (action: VisitorActionId) => void
}

export function VisitorHome({ condominiumName, onSelect }: VisitorHomeProps) {
  return (
    <section aria-labelledby="visitor-home-title" className={`flex flex-1 flex-col pt-10 ${VISITOR_ENTER}`}>
      <p className="text-xs font-semibold tracking-[0.14em] text-fg-muted uppercase">Estás en</p>
      <h1
        id="visitor-home-title"
        className="mt-2 text-[2rem] leading-[1.1] font-semibold tracking-[-0.02em] text-balance [overflow-wrap:anywhere]"
      >
        {condominiumName}
      </h1>
      <p className="mt-3 text-base text-pretty text-fg-muted">
        Abre la puerta desde tu celular. No necesitas instalar nada ni crear una cuenta.
      </p>

      <ul className="mt-8 flex flex-col gap-3">
        {VISITOR_ACTIONS.map((action, index) => {
          const Icon = action.icon
          return (
            <li key={action.id} className={VISITOR_ENTER} style={{ animationDelay: `${60 + index * 60}ms` }}>
              <button
                type="button"
                onClick={() => onSelect(action.id)}
                className="flex min-h-[76px] w-full items-center gap-4 rounded-[22px] border border-hairline bg-surface p-4 text-left shadow-card transition-[transform,border-color] duration-150 ease-(--ease-out) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 pointer-fine:hover:border-border"
              >
                <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-selected text-accent">
                  <Icon aria-hidden="true" className="size-6" />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-base font-semibold text-fg">{action.title}</span>
                  <span className="text-sm text-fg-muted">{action.description}</span>
                </span>
                <ChevronRightIcon aria-hidden="true" className="size-5 shrink-0 text-fg-muted" />
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
