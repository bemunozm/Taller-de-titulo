import type { PushCopy } from '../notifications/catalog/notification-catalog';

/** Largo máximo del nombre de la visita en el aviso de la pantalla bloqueada. */
export const INTERCOM_PUSH_NAME_MAX = 40;

export const INTERCOM_PUSH_TITLE = 'Visita esperando en la entrada';
export const VIRTUAL_INTERCOM_PUSH_TITLE = 'Visita por el QR del acceso';
/** Segunda y última solicitud de la misma llamada (reenvío o insistencia). */
export const INSIST_INTERCOM_PUSH_TITLE = 'La visita insiste';
/** The visitor asked Sofía to talk with the resident (`pedir_hablar_con_residente`). */
export const TALK_INTERCOM_PUSH_TITLE = 'La visita pide hablar contigo';
const TALK_ACTION_HINT = 'Toca para hablar, aprobar o rechazar.';
const LAST_REQUEST_NOTE = 'Es la última solicitud.';
const ACTION_HINT = 'Toca para aprobar o rechazar.';
const VIRTUAL_PRESENCE_NOTE = 'No confirma que esté en la entrada.';

export interface IntercomCallPushInput {
  /** Nombre que dio la visita (lo transcribe la voz: puede venir vacío o largo). */
  visitorName: string | null | undefined;
  /** La solicitud abre el portón (dijo que viene en vehículo). */
  vehicular: boolean;
  /** Llamada desde el QR impreso del acceso (teléfono de la visita). */
  virtual: boolean;
  /**
   * Segunda y última solicitud de la llamada. En la pantalla bloqueada solo
   * dice que insiste: el mensaje de la visita se ve únicamente dentro de la app.
   */
  insist?: boolean;
  /** The visitor asks to talk with the resident (same request, own notice). */
  talk?: boolean;
}

/** Nombre apto para una línea de aviso: sin caracteres de control, acotado. */
function visitorLabel(name: string | null | undefined): string {
  // eslint-disable-next-line no-control-regex -- se quitan a propósito los caracteres de control.
  const flat = (name ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
  const clean = flat.replace(/\s+/g, ' ').trim();
  if (!clean) {
    return 'Una visita';
  }
  return clean.length > INTERCOM_PUSH_NAME_MAX
    ? `${clean.slice(0, INTERCOM_PUSH_NAME_MAX - 1).trimEnd()}…`
    : clean;
}

/**
 * Texto del aviso con la app cerrada de una visita que espera respuesta
 * (`intercom.call`). Se ve en la pantalla bloqueada: lleva SOLO el nombre que
 * dio la visita y si viene en vehículo. Nunca RUT, patente, teléfono ni la
 * unidad. El QR del acceso avisa que no prueba que la persona esté ahí.
 */
export function buildIntercomCallPushCopy(
  input: IntercomCallPushInput,
): PushCopy {
  const who = visitorLabel(input.visitorName);
  const vehicle = input.vehicular ? ', en vehículo' : '';
  if (input.insist) {
    const presence = input.virtual ? ` ${VIRTUAL_PRESENCE_NOTE}` : '';
    return {
      title: INSIST_INTERCOM_PUSH_TITLE,
      body: `${who} insiste en ingresar${vehicle}. ${LAST_REQUEST_NOTE}${presence} ${ACTION_HINT}`,
    };
  }
  if (input.talk) {
    const presence = input.virtual ? ` ${VIRTUAL_PRESENCE_NOTE}` : '';
    return {
      title: TALK_INTERCOM_PUSH_TITLE,
      body: `${who} pide hablar contigo${vehicle}.${presence} ${TALK_ACTION_HINT}`,
    };
  }
  if (input.virtual) {
    return {
      title: VIRTUAL_INTERCOM_PUSH_TITLE,
      body: `${who} pide ingresar${vehicle}. ${VIRTUAL_PRESENCE_NOTE} ${ACTION_HINT}`,
    };
  }
  return {
    title: INTERCOM_PUSH_TITLE,
    body: `${who} quiere ingresar${vehicle}. ${ACTION_HINT}`,
  };
}
