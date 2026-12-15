import type { KioskQrAccess } from '@/api/ConciergeAPI'
import { accessSubject } from '@/helpers/kioskResidentResponse'
import type { VisitorMessage } from '@/helpers/visitorMessages'
import type { VisitorCallOutcome, VisitorCallProblem } from '@/services/visitorCallController'

/**
 * Textos de "Llamar a una casa" del kiosco virtual. Viven aparte de `visitorMessages.ts` para que solo los
 * descargue quien entra a llamar: la ruta de solo-código no los carga. La UI elige el texto por código o por
 * resultado, nunca muestra el mensaje crudo del servidor.
 */

/** La casa no se puede llamar: el servidor no dice si no existe, no tiene residentes o alcanzó su tope. */
export const HOUSE_UNAVAILABLE_MESSAGE =
  'No fue posible llamar a esa casa en este momento. Revisa el número o pide ayuda en portería.'

export interface VisitorCallProblemMessage extends VisitorMessage {
  /** Qué ofrecer: reintentar la llamada tal cual, o solo volver. */
  retry: boolean
}

const CALL_PROBLEM_MESSAGES: Record<VisitorCallProblem, VisitorCallProblemMessage> = {
  line_busy: {
    tone: 'warning',
    title: 'La línea está ocupada',
    detail: 'La línea está ocupada. Intenta de nuevo en un momento.',
    retry: true,
  },
  house_unavailable: {
    tone: 'warning',
    title: 'No pudimos llamar a esa casa',
    detail: HOUSE_UNAVAILABLE_MESSAGE,
    retry: false,
  },
  daily_limit_reached: {
    tone: 'warning',
    title: 'Hoy ya no se pueden hacer más llamadas',
    detail: 'Se alcanzó el máximo de llamadas de hoy desde este acceso. Pide ayuda en portería.',
    retry: false,
  },
  too_many_calls: {
    tone: 'warning',
    // También cualquier 429 sin `code` (p. ej. bloqueo por enlace inválido repetido).
    title: 'Demasiados intentos',
    detail: 'Hubo demasiadas llamadas o intentos seguidos desde esta conexión. Intenta más tarde o pide ayuda en portería.',
    retry: false,
  },
  call_already_active: {
    tone: 'warning',
    title: 'Ya tienes una llamada en curso',
    detail: 'Si la abriste en otra pestaña, termínala ahí. Si no, espera un momento e inténtalo de nuevo.',
    retry: true,
  },
  'mic-denied': {
    tone: 'warning',
    title: 'Necesitamos tu micrófono',
    detail:
      'Sin micrófono Sofía no puede escucharte. Toca el candado o el ícono junto a la dirección de la página, permite el micrófono y vuelve a intentarlo.',
    retry: true,
  },
  'mic-missing': {
    tone: 'warning',
    title: 'No encontramos un micrófono',
    detail: 'Este equipo no tiene un micrófono disponible. Conecta uno o pide ayuda en portería.',
    retry: true,
  },
  'mic-busy': {
    tone: 'warning',
    title: 'El micrófono está ocupado',
    detail: 'Otra aplicación o una llamada lo está usando. Ciérrala y vuelve a intentarlo.',
    retry: true,
  },
  offline: {
    tone: 'warning',
    title: 'No hay conexión',
    detail: 'No hay conexión. Revisa tu internet e inténtalo de nuevo.',
    retry: true,
  },
  'voice-unavailable': {
    tone: 'warning',
    title: 'No pudimos conectar la llamada',
    detail: 'El servicio de voz no está respondiendo. Inténtalo de nuevo en un momento o pide ayuda en portería.',
    retry: true,
  },
  session: {
    tone: 'warning',
    title: 'No pudimos validar tu sesión',
    detail: 'Vuelve a escanear el QR del afiche e inténtalo de nuevo.',
    retry: true,
  },
  unexpected: {
    tone: 'warning',
    title: 'Algo salió mal',
    detail: 'No pudimos iniciar la llamada. Inténtalo de nuevo o avisa en portería.',
    retry: true,
  },
}

export function describeCallProblem(problem: VisitorCallProblem): VisitorCallProblemMessage {
  return CALL_PROBLEM_MESSAGES[problem]
}

/** El navegador no puede hacer llamadas (p. ej. el navegador embebido de un lector de QR). */
export const CALL_UNSUPPORTED_MESSAGE: VisitorMessage = {
  tone: 'warning',
  title: 'Este navegador no permite llamadas',
  detail: 'Abre esta página en Safari o Chrome para llamar. Puedes copiar el enlace y pegarlo ahí.',
}

/**
 * Resultado de la llamada. Fail-closed: solo `admitted` (aprobada Y apertura ordenada) habla de entrar; una
 * aprobación sin apertura manda a portería.
 */
const CALL_OUTCOME_MESSAGES: Record<VisitorCallOutcome, VisitorMessage> = {
  admitted: {
    tone: 'success',
    title: 'Puedes pasar',
    detail: 'El residente autorizó tu ingreso. La puerta se está abriendo.',
  },
  'approved-not-opened': {
    tone: 'warning',
    title: 'Espera en portería',
    detail: 'El residente autorizó tu ingreso, pero la puerta no se abrió sola. Espera en portería.',
  },
  denied: {
    tone: 'danger',
    title: 'Esta vez no fue posible',
    detail: 'El residente no autorizó el ingreso. Si crees que es un error, comunícate con quien visitas.',
  },
  'no-response': {
    tone: 'warning',
    title: 'Nadie respondió',
    detail: 'El residente no respondió a tiempo. Inténtalo más tarde o pide ayuda en portería.',
  },
  closed: {
    tone: 'warning',
    title: 'La solicitud no se completó',
    detail: 'La llamada terminó antes de tener una respuesta. Puedes llamar de nuevo o pedir ayuda en portería.',
  },
  finished: {
    tone: 'success',
    title: 'La llamada terminó',
    detail: 'Si todavía necesitas ingresar, puedes llamar de nuevo o pedir ayuda en portería.',
  },
  'hung-up': {
    tone: 'success',
    title: 'Terminaste la llamada',
    detail: 'Si todavía necesitas ingresar, puedes llamar de nuevo o pedir ayuda en portería.',
  },
  'connection-lost': {
    tone: 'warning',
    title: 'Se cortó la llamada',
    detail: 'Se perdió la conexión. Revisa tu internet y vuelve a llamar, o pide ayuda en portería.',
  },
}

/**
 * Con `access` (lo informa el backend al aprobar) nombra lo que se abre: "La puerta se está abriendo" si viene a pie,
 * "El portón se está abriendo" si viene en vehículo. Sin él se mantiene el texto de siempre.
 */
export function describeCallOutcome(outcome: VisitorCallOutcome, access: KioskQrAccess | null = null): VisitorMessage {
  const message = CALL_OUTCOME_MESSAGES[outcome]
  if (access === null) return message
  const subject = accessSubject(access)
  if (outcome === 'admitted') {
    return { ...message, detail: `El residente autorizó tu ingreso. ${subject} se está abriendo.` }
  }
  if (outcome === 'approved-not-opened') {
    return {
      ...message,
      detail: `El residente autorizó tu ingreso, pero ${subject.toLowerCase()} no se abrió ${access === 'vehicular' ? 'solo' : 'sola'}. Espera en portería.`,
    }
  }
  return message
}
