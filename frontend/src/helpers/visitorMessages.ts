import type { KioskQrAccess, KioskQrDenialReason } from '@/api/ConciergeAPI'
import type { VisitorFailureKind } from '@/services/visitorSessionClient'

export type VisitorTone = 'success' | 'warning' | 'danger'

export interface VisitorMessage {
  tone: VisitorTone
  title: string
  detail: string
}

/** Un código que el servidor rechaza sin más: se corrige en el mismo campo. No dice si existe, venció o aún no vale. */
export const INVALID_CODE_MESSAGE =
  'Ese código no sirve. Revisa las letras y los números, o pídele un pase nuevo a quien visitas.'

export const ACCESS_GONE_MESSAGE: VisitorMessage = {
  tone: 'danger',
  title: 'Este código de acceso ya no está vigente',
  detail: 'Pide ayuda en portería.',
}

export const PASTE_NOT_FOUND_MESSAGE ='No encontramos un código en lo que pegaste. Escríbelo a mano.'

const DENIED_MESSAGES: Record<Exclude<KioskQrDenialReason, 'invalid'>, VisitorMessage> = {
  not_yet_valid: {
    tone: 'warning',
    title: 'Todavía no puedes ingresar',
    detail: 'Tu visita aún no está vigente. Vuelve a intentarlo a la hora indicada.',
  },
  expired: {
    tone: 'danger',
    title: 'Tu código venció',
    detail: 'Pídele a quien visitas que te envíe un código nuevo.',
  },
  already_inside: {
    tone: 'warning',
    title: 'Tu ingreso ya quedó registrado',
    detail: 'Este código ya se usó para ingresar. Si la puerta no se abrió, avisa en portería.',
  },
  no_uses_left: {
    tone: 'warning',
    title: 'Tu código no tiene más ingresos',
    detail: 'Este código ya no admite más entradas. Pídele a quien visitas que te envíe uno nuevo.',
  },
  host_inactive: {
    tone: 'danger',
    title: 'No podemos autorizar tu ingreso',
    detail: 'Avisa en portería.',
  },
}

export function describeDenied(reason: Exclude<KioskQrDenialReason, 'invalid'>): VisitorMessage {
  return DENIED_MESSAGES[reason]
}

/** `access` dice qué se abre: el portón de autos o la puerta de personas. */
export function describeGranted(access: KioskQrAccess, doorOpened: boolean): VisitorMessage {
  if (!doorOpened) {
    return {
      tone: 'warning',
      title: 'Tu ingreso quedó registrado',
      detail: 'Pero la puerta no respondió. Avisa en portería: ya les avisamos.',
    }
  }
  return {
    tone: 'success',
    title: 'Acceso autorizado',
    detail: access === 'vehicular' ? 'El portón se está abriendo.' : 'La puerta se está abriendo.',
  }
}

/** Falla de red o del servicio: se muestra con un reintento manual, sin códigos de error. */
export function describeFailure(kind: VisitorFailureKind): string {
  switch (kind) {
    case 'offline':
      return 'No hay conexión. Revisa tu internet e inténtalo de nuevo.'
    case 'rate-limited':
      // También el 429 por enlace inválido repetido (bloqueo por IP): no se reintenta solo, se deriva a portería.
      return 'Hubo muchos intentos seguidos. Intenta más tarde o pide ayuda en portería.'
    case 'server':
      return 'El servicio no está respondiendo. Inténtalo de nuevo en un momento.'
    case 'session':
      return 'No pudimos validar tu sesión. Vuelve a escanear el QR del afiche e inténtalo de nuevo.'
    case 'unexpected':
      return 'Algo salió mal. Inténtalo de nuevo o avisa en portería.'
  }
}
