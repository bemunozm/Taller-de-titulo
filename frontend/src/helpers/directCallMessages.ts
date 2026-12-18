import { DIRECT_CALL_PENDING_DECISION_MS, type DirectCallEndCause } from '@/helpers/directCall'

/**
 * Textos de la llamada directa visita-residente (§17). La UI elige el texto por causa o problema, nunca muestra el
 * mensaje crudo del servidor.
 */

/** Por qué no se pudo hablar desde la app del residente. */
export type ResidentCallProblem =
  /** Otro residente tomó la llamada primero (409 `direct_call_taken`). */
  | 'taken'
  /** Este mismo residente ya habló con la visita: una sola llamada directa por solicitud (409 `direct_call_taken`). */
  | 'already-talked'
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
  'already-talked': 'Ya hablaste con esta visita: se puede hablar una sola vez por solicitud. Aún puedes responder.',
  'visitor-gone': 'La visita ya colgó: no se puede hablar con ella ahora.',
  'not-waiting': 'Esta solicitud ya no espera respuesta.',
  forbidden: 'No puedes hablar con esta visita.',
  'mic-denied': 'Permite el micrófono para hablar con la visita: toca el candado junto a la dirección de la página o revisa los permisos de la app.',
  'mic-missing': 'No encontramos un micrófono en este equipo.',
  'mic-busy': 'Otra aplicación o llamada está usando el micrófono. Ciérrala e intenta de nuevo.',
  'connect-failed': `No se pudo conectar el audio. Puede que tu red (por ejemplo, un Wi-Fi de trabajo) bloquee las llamadas: prueba con datos móviles. ${pendingDecisionNotice()}`,
  network: 'No se pudo conectar con el servidor. Revisa tu conexión.',
  'rate-limited': 'Demasiados intentos. Espera un momento e intenta de nuevo.',
  unsupported: 'Este navegador no permite llamadas. Abre la app en Chrome o Safari.',
  failed: 'No se pudo iniciar la llamada con la visita.',
}

export function describeResidentCallProblem(problem: ResidentCallProblem): string {
  return RESIDENT_PROBLEMS[problem]
}

/**
 * Tras colgar sin decidir, la solicitud espera poco (`DIRECT_CALL_PENDING_DECISION_MS`, o menos si vence antes):
 * "Si no decides en 2 min, la solicitud vence." Sin cuenta regresiva.
 */
export function pendingDecisionNotice(pendingDecisionMs: number = DIRECT_CALL_PENDING_DECISION_MS): string {
  const minutes = Math.max(1, Math.round(pendingDecisionMs / 60_000))
  return `Si no decides en ${minutes} min, la solicitud vence.`
}

/**
 * Lo que ve el residente cuando la conversación termina sin su decisión: por qué terminó y que la solicitud vence
 * pronto si no responde (`null` con una decisión: la tarjeta ya muestra su resultado).
 */
export function describeResidentCallEnd(cause: DirectCallEndCause | null, pendingDecisionMs?: number): string | null {
  const pending = pendingDecisionNotice(pendingDecisionMs)
  switch (cause) {
    case 'decided':
      return null
    case 'resident_hangup':
      return `Colgaste. ${pending}`
    case 'visitor_hangup':
      return `La visita colgó. ${pending}`
    case 'connect_timeout':
      return `No se pudo conectar el audio. Puede que tu red bloquee las llamadas. ${pending}`
    case 'max_duration':
      return `Se cumplió el máximo de 3 minutos de conversación. ${pending}`
    case 'visitor_left':
      return 'La visita se fue: ya no está esperando en la llamada.'
    case 'revoked':
    case 'shutdown':
    case 'voice_gone':
      return 'La llamada terminó.'
    default:
      return `La llamada terminó. ${pending}`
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
  /** While the call lives and the kiosk has entrance cameras (`entranceCamerasVisible`). */
  cameraNotice: 'El residente puede verte por la cámara de la entrada.',
} as const
