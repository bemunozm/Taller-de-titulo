import type { DirectCallEndCause } from '@/helpers/directCall'

/**
 * Textos de la llamada directa visita-residente (§17). La UI elige el texto por causa o problema, nunca muestra el
 * mensaje crudo del servidor.
 */

/** Por qué no se pudo hablar desde la app del residente. */
export type ResidentCallProblem =
  /** Otro residente tomó la llamada primero (409). */
  | 'taken'
  /** La visita ya no está en la llamada de voz (409). */
  | 'visitor-gone'
  /** La solicitud ya no espera respuesta (409). */
  | 'not-waiting'
  | 'forbidden'
  | 'mic-denied'
  | 'mic-missing'
  | 'mic-busy'
  /** WHIP/WHEP no conectaron: probablemente una red que bloquea el audio. */
  | 'connect-failed'
  | 'network'
  | 'rate-limited'
  | 'unsupported'
  | 'failed'

const RESIDENT_PROBLEMS: Record<ResidentCallProblem, string> = {
  taken: 'Otro residente ya está hablando con la visita.',
  'visitor-gone': 'La visita ya colgó: no se puede hablar con ella ahora.',
  'not-waiting': 'Esta solicitud ya no espera respuesta.',
  forbidden: 'No puedes hablar con esta visita.',
  'mic-denied': 'Permite el micrófono para hablar con la visita: toca el candado junto a la dirección de la página o revisa los permisos de la app.',
  'mic-missing': 'No encontramos un micrófono en este equipo.',
  'mic-busy': 'Otra aplicación o llamada está usando el micrófono. Ciérrala e intenta de nuevo.',
  'connect-failed':
    'No se pudo conectar el audio. Puede que tu red (por ejemplo, un Wi-Fi de trabajo) bloquee las llamadas: prueba con datos móviles.',
  network: 'No se pudo conectar con el servidor. Revisa tu conexión.',
  'rate-limited': 'Demasiados intentos. Espera un momento e intenta de nuevo.',
  unsupported: 'Este navegador no permite llamadas. Abre la app en Chrome o Safari.',
  failed: 'No se pudo iniciar la llamada con la visita.',
}

export function describeResidentCallProblem(problem: ResidentCallProblem): string {
  return RESIDENT_PROBLEMS[problem]
}

/** Lo que ve el residente cuando la conversación termina sin su decisión (la solicitud sigue esperando). */
export function describeResidentCallEnd(cause: DirectCallEndCause | null): string | null {
  switch (cause) {
    case 'decided':
      return null
    case 'resident_hangup':
      return 'Colgaste. Aún puedes dejarla entrar o rechazar.'
    case 'visitor_hangup':
      return 'La visita colgó. Aún puedes dejarla entrar o rechazar.'
    case 'connect_timeout':
      return 'No se pudo conectar el audio. Puede que tu red bloquee las llamadas. Aún puedes responder.'
    case 'max_duration':
      return 'Se cumplió el máximo de 3 minutos de conversación. Aún puedes responder.'
    case 'visitor_left':
      return 'La visita se fue: ya no está esperando en la llamada.'
    default:
      return 'La llamada terminó.'
  }
}

/** El visitante, tras terminar la conversación sin decisión: por qué terminó (la decisión llega después). */
export function describeVisitorCallEnd(cause: DirectCallEndCause | null): string {
  switch (cause) {
    case 'visitor_hangup':
      return 'Colgaste. El residente todavía puede dejarte entrar.'
    case 'resident_hangup':
      return 'El residente terminó la conversación.'
    case 'connect_timeout':
      return 'No pudimos conectar el audio con el residente.'
    case 'max_duration':
      return 'Se cumplió el tiempo máximo de la conversación.'
    default:
      return 'La conversación terminó.'
  }
}

export const VISITOR_DIRECT_CALL_TEXT = {
  ringingTitle: 'Te estamos comunicando con el residente',
  ringingDetail: 'Un momento. Cuando lo escuches, habla con normalidad.',
  ringingProblem: 'Estamos teniendo problemas para conectar el audio. Espera un momento.',
  connectedTitle: 'Hablando con el residente',
  connectedDetail: 'Habla con normalidad, cerca del micrófono.',
  connectedNoAudio: 'Aún no llega el audio del residente. Espera un momento.',
  pendingTitle: 'Esperando la decisión del residente',
  decidedTitle: 'El residente ya decidió',
  decidedDetail: 'Un momento, estamos confirmando su respuesta.',
} as const
