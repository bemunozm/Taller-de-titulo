import { ViewfinderCircleIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { Link } from 'react-router-dom'
import type { FaceReminder } from '@/helpers/biometrics'

interface FaceReminderRowProps {
  reminder: FaceReminder
  onDismiss?: () => void
}

/**
 * Invitación discreta al pie de "Tu casa" para registrar el rostro: una sugerencia, no una urgencia (sin color de
 * alerta). En celular el texto ocupa el ancho y las acciones bajan a su propia línea; desde `sm` quedan a la derecha.
 */
export function FaceReminderRow({ reminder, onDismiss }: FaceReminderRowProps) {
  const label = `${reminder.actionLabel}: ${reminder.title}`
  return (
    <div
      role="group"
      aria-label="Reconocimiento en el acceso"
      className="grid grid-cols-[1.25rem_minmax(0,1fr)] items-start gap-x-3 border-t border-hairline pt-3 sm:grid-cols-[1.25rem_minmax(0,1fr)_auto] sm:items-center"
    >
      <ViewfinderCircleIcon aria-hidden="true" className="mt-0.5 size-5 text-fg-muted sm:mt-0" />
      <div className="min-w-0">
        <p className="text-sm leading-snug font-semibold text-fg">{reminder.title}</p>
        <p className="mt-0.5 text-sm text-fg-muted">{reminder.detail}</p>
      </div>
      <div className="col-start-2 -ml-2 flex items-center gap-1 sm:col-start-3 sm:ml-0">
        {reminder.to ? (
          <Link
            to={reminder.to}
            aria-label={label}
            className="inline-flex min-h-11 items-center rounded-lg px-2 text-sm font-semibold whitespace-nowrap text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:underline"
          >
            {reminder.actionLabel}
          </Link>
        ) : null}
        {reminder.dismissible && onDismiss ? (
          <button
            type="button"
            onClick={onDismiss}
            aria-label={`Descartar: ${reminder.title}`}
            className="inline-flex size-11 items-center justify-center rounded-lg text-fg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 pointer-fine:hover:text-fg"
          >
            <XMarkIcon aria-hidden="true" className="size-5" />
          </button>
        ) : null}
      </div>
    </div>
  )
}
