import type { ComponentType, SVGProps } from 'react'
import { BellAlertIcon, PhoneIcon, TruckIcon, UserPlusIcon, ViewfinderCircleIcon } from '@heroicons/react/24/outline'
import { ChevronRightIcon } from '@heroicons/react/16/solid'
import { Link } from 'react-router-dom'
import type { OnboardingReminder, OnboardingReminderId } from '@/helpers/onboarding'
import { HomeCard } from './HomeCard'
import { HOME_ROW_ACTION } from './homeStyles'

type Icon = ComponentType<SVGProps<SVGSVGElement>>

const ICONS: Record<OnboardingReminderId, Icon> = {
  vehicles: TruckIcon,
  household: UserPlusIcon,
  phone: PhoneIcon,
  device: BellAlertIcon,
  face: ViewfinderCircleIcon,
  'face-finish': ViewfinderCircleIcon,
  'face-review': ViewfinderCircleIcon,
}

interface SetupRemindersProps {
  reminders: ReadonlyArray<OnboardingReminder>
  /** Abre la hoja de invitación (el recordatorio que no lleva a otra pantalla). */
  onInvite: () => void
  /** Descarta un recordatorio que lo permite (queda guardado por persona). */
  onDismiss: (id: OnboardingReminderId) => void
}

function ReminderAction({ reminder, onInvite }: { reminder: OnboardingReminder; onInvite: () => void }) {
  const content = (
    <>
      <span className="max-sm:sr-only">{reminder.actionLabel}</span>
      <ChevronRightIcon aria-hidden="true" className="size-5 sm:hidden" />
    </>
  )
  const label = `${reminder.actionLabel}: ${reminder.title}`
  if (reminder.to) {
    return (
      <Link to={reminder.to} aria-label={label} className={HOME_ROW_ACTION}>
        {content}
      </Link>
    )
  }
  return (
    <button type="button" onClick={onInvite} aria-label={label} className={HOME_ROW_ACTION}>
      {content}
    </button>
  )
}

/**
 * "Te falta completar": lo que quedó pendiente de la configuración inicial, en la misma fila que el resto de
 * Inicio. Sin pendientes no se dibuja nada.
 */
export function SetupReminders({ reminders, onInvite, onDismiss }: SetupRemindersProps) {
  if (reminders.length === 0) return null

  return (
    <HomeCard id="setup" title="Te falta completar">
      <ul className="flex flex-col divide-y divide-hairline">
        {reminders.map((reminder) => {
          const Icon = ICONS[reminder.id]
          return (
            <li
              key={reminder.id}
              className="grid grid-cols-[2.5rem_minmax(0,1fr)_auto] items-center gap-x-3.5 py-3.5 first:pt-1 last:pb-0"
            >
              <span aria-hidden="true" className="row-span-2 flex size-10 shrink-0 items-center justify-center self-center rounded-full bg-selected text-accent">
                <Icon className="size-5" />
              </span>
              <div className="col-start-2 row-start-1 min-w-0">
                <p className="text-base leading-snug font-semibold text-fg">{reminder.title}</p>
                <p className="mt-0.5 text-sm text-fg-muted">{reminder.detail}</p>
              </div>
              {/* La acción principal va antes que "Descartar" en el DOM (y en el foco); la rejilla los coloca como se leen. */}
              <div className="col-start-3 row-span-2 row-start-1 self-center">
                <ReminderAction reminder={reminder} onInvite={onInvite} />
              </div>
              {reminder.dismissible ? (
                <button
                  type="button"
                  onClick={() => onDismiss(reminder.id)}
                  aria-label={`Descartar: ${reminder.title}`}
                  className="col-start-2 row-start-2 -ml-1 inline-flex min-h-11 items-center self-start justify-self-start rounded-lg px-1 text-sm font-medium text-fg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:text-fg"
                >
                  Descartar
                </button>
              ) : null}
            </li>
          )
        })}
      </ul>
    </HomeCard>
  )
}
