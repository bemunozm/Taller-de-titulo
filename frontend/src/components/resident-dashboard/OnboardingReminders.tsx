import { ChevronRightIcon } from '@heroicons/react/16/solid'
import { Link } from 'react-router-dom'
import type { OnboardingReminder, OnboardingReminderId } from '@/helpers/onboarding'

interface OnboardingRemindersProps {
  reminders: ReadonlyArray<OnboardingReminder>
  /** Abre la hoja de invitación (los recordatorios que no llevan a otra pantalla). */
  onInvite: () => void
  /** Descarta un recordatorio que lo permite (queda guardado por persona). */
  onDismiss?: (id: OnboardingReminderId) => void
}

const ACTION_CLASS =
  'inline-flex min-h-11 shrink-0 items-center gap-0.5 rounded-lg px-2 text-[13px] font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2'

/**
 * Lo que quedó pendiente de la configuración inicial, sin dramatismo: una tarjeta discreta que desaparece
 * sola cuando ya no queda nada.
 */
export function OnboardingReminders({ reminders, onInvite, onDismiss }: OnboardingRemindersProps) {
  if (reminders.length === 0) return null

  return (
    <section aria-labelledby="onboarding-reminders-title" className="rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
      <h2 id="onboarding-reminders-title" className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
        Para terminar de configurar tu cuenta
      </h2>
      <ul className="mt-2 flex flex-col divide-y divide-zinc-100 dark:divide-zinc-800">
        {reminders.map((reminder) => (
          <li key={reminder.id} className="flex items-center gap-3 py-2.5">
            <div className="flex min-w-0 flex-1 flex-col">
              <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">{reminder.title}</p>
              <p className="text-xs leading-snug text-zinc-500 dark:text-zinc-400">{reminder.detail}</p>
            </div>
            {reminder.to ? (
              <Link to={reminder.to} className={ACTION_CLASS} aria-label={`${reminder.actionLabel}: ${reminder.title}`}>
                {reminder.actionLabel}
                <ChevronRightIcon aria-hidden="true" className="size-4" />
              </Link>
            ) : (
              <button type="button" onClick={onInvite} className={ACTION_CLASS} aria-label={`${reminder.actionLabel}: ${reminder.title}`}>
                {reminder.actionLabel}
                <ChevronRightIcon aria-hidden="true" className="size-4" />
              </button>
            )}
            {reminder.dismissible && onDismiss ? (
              <button
                type="button"
                onClick={() => onDismiss(reminder.id)}
                aria-label={`Descartar: ${reminder.title}`}
                className="inline-flex min-h-11 shrink-0 items-center rounded-lg px-2 text-[13px] font-medium text-zinc-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 dark:text-zinc-400"
              >
                Descartar
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}
