/** Sin toques en el teclado: vuelve al inicio y limpia lo escrito. */
export const KIOSK_IDLE_RESET_MS = 60_000
/**
 * Vigía: tiempo máximo fuera del inicio sin actividad (toques del visitante o
 * eventos de la llamada) antes de reiniciar la vista. Cubre cualquier estado
 * pegado que los demás timers no vean.
 */
export const KIOSK_WATCHDOG_MS = 6 * 60_000
/** "¿Terminar la llamada?": sin confirmar en este tiempo el botón vuelve a su estado normal. */
export const KIOSK_END_CALL_CONFIRM_MS = 5_000
/** Cuánto se muestra "Se perdió la conexión" antes de volver solo al inicio. */
export const KIOSK_CONNECTION_LOST_NOTICE_MS = 8_000
/** Sin conexión por más de esto en plena llamada: se da por cortada. */
export const KIOSK_CALL_OFFLINE_GRACE_MS = 10_000
/** Un error del transporte sin señales de vida en este tiempo corta la llamada. */
export const KIOSK_TRANSPORT_ERROR_GRACE_MS = 8_000
/**
 * Timeout del `POST /concierge/voice/sessions`: el backend espera a OpenAI hasta
 * 8 s y tiene sus propios límites; el cliente no debe cortar antes que él.
 */
export const KIOSK_VOICE_START_REQUEST_TIMEOUT_MS = 25_000
/** Tope para que la voz llegue a `session.started` tras enviar el offer. */
export const KIOSK_VOICE_CONNECT_TIMEOUT_MS = 20_000
/**
 * Red de seguridad del cliente: el backend ya corta en `maxCallSeconds`; si su
 * `call_ended` no llega, el kiosko cuelga a `maxCallSeconds` + este margen.
 */
export const KIOSK_CALL_MAX_MARGIN_MS = 15_000
/**
 * Tras terminar una llamada (por cualquier causa) el resultado queda a la vista y la vista
 * vuelve sola al inicio con esta inactividad: cualquier toque, scroll o tecla reinicia la cuenta.
 */
export const KIOSK_CALL_ENDED_IDLE_MS = 15_000
/**
 * `session.closed` por el canal de voz sin `call_ended` por el socket: se da
 * este margen al socket (que trae el motivo real) antes de cerrar por su cuenta.
 */
export const KIOSK_SESSION_CLOSED_GRACE_MS = 3_000
/**
 * Transcripción en vivo: sin deltas del mismo hablante por este tiempo el turno se
 * da por terminado (el protocolo no marca fin de turno) y el siguiente fragmento abre uno nuevo.
 */
export const KIOSK_TRANSCRIPT_TURN_GAP_MS = 1_500
/**
 * Transcripción por línea de tiempo (`start_ms`/`end_ms` de la sesión): un fragmento se une al turno
 * del mismo hablante si el hueco entre ambos es menor o igual a esto.
 */
export const KIOSK_TRANSCRIPT_TIMELINE_GAP_MS = 1_200

/** Rechaza con `message` si `promise` no termina en `timeoutMs` (la original sigue su curso). */
export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(message))
    }, timeoutMs)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(message))
      },
    )
  })
}
