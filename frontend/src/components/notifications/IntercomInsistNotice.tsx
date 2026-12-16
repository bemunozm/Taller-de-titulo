/** Título de la segunda (y última) solicitud de una misma llamada. */
export const INSIST_REQUEST_TITLE = 'La visita insiste'

interface IntercomInsistNoticeProps {
  /** Mensaje breve que la visita dejó para el residente; puede faltar. */
  message: string | null | undefined
  className?: string
}

/**
 * Aviso de la segunda solicitud de una llamada al residente: la visita insiste tras un rechazo (o se volvió a
 * avisar tras no responder). Muestra su mensaje, si dejó uno, y que es la última solicitud: después de esta
 * respuesta Sofía no vuelve a avisar.
 */
export function IntercomInsistNotice({ message, className }: IntercomInsistNoticeProps) {
  return (
    <div role="note" className={className}>
      {message ? (
        <p className="text-sm leading-snug">
          Mensaje de la visita: <q className="font-semibold [overflow-wrap:anywhere]">{message}</q>
        </p>
      ) : null}
      <p className="text-xs font-semibold">Es la última solicitud de esta llamada.</p>
    </div>
  )
}
