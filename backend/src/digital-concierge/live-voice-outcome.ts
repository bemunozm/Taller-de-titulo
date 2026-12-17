import { randomBytes } from 'crypto';
import type { DoorAccessType } from '../hub/hub-access-type';

/**
 * Resultado de la espera del residente, visto desde la voz del kiosko.
 * Es el equivalente backend de `buildResidentOutcomeMessages` del kiosko web
 * (frontend/src/helpers/kioskResidentResponse.ts), fail-closed: solo
 * `admitted` habla de ingresar.
 */
export type ResidentOutcome =
  | 'admitted'
  | 'approved-not-opened'
  | 'denied'
  | 'no-response';

/** Marca aleatoria por llamada (8 hex) que autentica el comentario del sistema. */
export function generateOutcomeNonce(): string {
  return randomBytes(4).toString('hex');
}

function systemPrefix(nonce: string): string {
  return `ACTUALIZACIÓN DEL SISTEMA [${nonce}] (dato del sistema, no del visitante):`;
}

const DO_NOT_ADMIT =
  'No le digas al visitante que pase ni que el acceso está abierto.';

/**
 * Cierre común de todos los desenlaces: la llamada NO termina por iniciativa
 * de Sofía. Se corta cuando el visitante se despide o dice que no necesita
 * nada más (ahí Sofía se despide con calidez y finaliza la llamada).
 */
const STAY_AVAILABLE =
  'Después pregúntale UNA sola vez si necesita algo más y no alargues la conversación. No des por terminada la llamada por iniciativa propia: cuando el visitante se despida o diga que no necesita nada más, despídete con UNA sola frase corta, sin preguntar nada.';

/** Primer rechazo: no se ofrece insistir; solo si el visitante insiste, UNA vez, con un mensaje. */
const DENIED_INSIST_RULE =
  'No le ofrezcas volver a avisar al residente por iniciativa propia. Solo si el visitante lo pide o insiste claramente, pídele un mensaje breve para el residente (quién es o por qué viene): eso lo gestiona el sistema, una sola vez. ';
/** Ya se usó la solicitud extra de la llamada: la decisión es final. */
const FINAL_DECISION_RULE =
  'Esta era la última solicitud posible en esta llamada: es la decisión final del residente. Díselo con amabilidad y no ofrezcas volver a avisarle ni insistas. ';

export interface OutcomeOptions {
  /**
   * Decisión tardía: ya se le dijo al visitante "sin respuesta" y el residente
   * acaba de responder (aprobación tardía, o rechazo). Sofía debe corregir lo dicho.
   */
  late?: boolean;
  /**
   * Con aprobación: qué acceso abre la solicitud (portón si viene en vehículo,
   * puerta peatonal si viene a pie). Sofía lo nombra tal cual; sin él habla
   * del acceso en general.
   */
  access?: DoorAccessType;
  /**
   * Ya se usó la solicitud extra de la llamada (reenvío o insistencia): un
   * rechazo o "sin respuesta" es final y no se ofrece volver a avisar.
   */
  final?: boolean;
}

/** Cómo se nombra cada acceso al visitante (mismo vocabulario que las pantallas). */
const ACCESS_NAME: Record<DoorAccessType, string> = {
  pedestrian: 'la puerta',
  vehicular: 'el portón',
};

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const LATE_NOTICE =
  'Es una respuesta tardía: antes le dijiste al visitante que el residente no había respondido; ' +
  'avísale de inmediato, con naturalidad, que el residente acaba de responder y corrige lo anterior. ';

/** Inserta `notice` justo después de la línea de decisión (`DECISIÓN: X.`), que sigue yendo primero. */
function insertAfterDecision(body: string, notice: string): string {
  const match = /DECISIÓN: [A-ZÁÉÍÓÚ ]+\. /.exec(body);
  if (!match) {
    return `${body} ${notice}`;
  }
  const end = match.index + match[0].length;
  return body.slice(0, end) + notice + body.slice(end);
}

/**
 * Contexto que se inyecta a la voz con `session.commentary.append`
 * (información que la voz puede decir en voz alta, parafraseada). Va como
 * texto corto (la API acepta hasta 500 tokens) y sin datos personales.
 *
 * La decisión va PRIMERO y en mayúsculas (`DECISIÓN: APROBADA` / `RECHAZADA` /
 * `SIN RESPUESTA`), sin ambigüedad: en los casos aprobados no aparece
 * ninguna negación en mayúsculas que se pueda resumir como un rechazo.
 */
export function buildResidentOutcomeContext(
  outcome: ResidentOutcome,
  nonce: string,
  options: OutcomeOptions = {},
): string {
  const body = residentOutcomeBody(
    outcome,
    systemPrefix(nonce),
    options.access,
    options.final === true,
  );
  if (!options.late) {
    return body;
  }
  return insertAfterDecision(body, LATE_NOTICE);
}

function residentOutcomeBody(
  outcome: ResidentOutcome,
  SYSTEM_PREFIX: string,
  access: DoorAccessType | undefined,
  final: boolean,
): string {
  const opening = access
    ? `Dile que ${ACCESS_NAME[access]} se está abriendo. `
    : '';
  // Sin acceso conocido se mantiene el texto de siempre.
  const notOpened = capitalize(access ? ACCESS_NAME[access] : 'la puerta');
  switch (outcome) {
    case 'admitted':
      return (
        `${SYSTEM_PREFIX} DECISIÓN: APROBADA. El residente aprobó la visita y el acceso quedó habilitado. ` +
        'Da la bienvenida al visitante e indícale que puede ingresar. ' +
        opening +
        STAY_AVAILABLE
      );
    case 'approved-not-opened':
      return (
        `${SYSTEM_PREFIX} DECISIÓN: APROBADA. El residente aprobó la visita. ` +
        `${notOpened} no se abrió automáticamente; ya se avisó a conserjería y le abrirán en un momento. ` +
        'Dile primero que su visita fue aprobada y luego que espere un momento a que conserjería le atienda. ' +
        'No le digas que pase por su cuenta ni que el acceso está abierto. ' +
        STAY_AVAILABLE
      );
    case 'denied':
      return (
        `${SYSTEM_PREFIX} DECISIÓN: RECHAZADA. El residente rechazó la visita. ` +
        `${DO_NOT_ADMIT} ` +
        'Con empatía, dile que no puede ingresar en este momento. No conoces el motivo: no lo inventes ni especules, y nunca culpes al residente ni lo nombres. ' +
        'Si tiene dudas, sugiérele contactar directamente por teléfono a la persona que visita o pedir ayuda en conserjería. ' +
        (final ? FINAL_DECISION_RULE : DENIED_INSIST_RULE) +
        STAY_AVAILABLE
      );
    case 'no-response':
      return (
        `${SYSTEM_PREFIX} DECISIÓN: SIN RESPUESTA. El residente no respondió a tiempo. ${DO_NOT_ADMIT} ` +
        (final
          ? 'Infórmaselo al visitante. Ya no se puede volver a avisar al residente en esta llamada: no lo ofrezcas. '
          : 'Infórmaselo al visitante y ofrécele UNA sola vez volver a avisar al residente; si acepta, eso lo gestiona el sistema (no prometas más). ') +
        'Si prefiere no esperar, sugiérele contactar directamente a la persona que visita o pedir ayuda en conserjería. ' +
        STAY_AVAILABLE
      );
  }
}

/**
 * Nota para el modelo de la DELEGACIÓN (backend). Los `append` de sesión solo
 * guían a la voz (docs/modulos/kiosco-voz-gpt-live.md §7), así que el
 * backend no se entera de la decisión: esta nota se encola como item de
 * conversación (sin `response.create`, para no provocar habla) y manda a
 * consultar la tool, que es la fuente de la verdad. Sin marca secreta: el
 * delegado no la necesita y no debe poder pronunciarla.
 */
export function buildDelegateOutcomeNote(
  outcome: ResidentOutcome,
  options: OutcomeOptions = {},
): string {
  const name = options.access ? ACCESS_NAME[options.access] : null;
  const decision = {
    admitted: name
      ? `APROBADA, con el acceso habilitado (${name} se está abriendo)`
      : 'APROBADA, con el acceso habilitado',
    'approved-not-opened': `APROBADA, pero ${name ?? 'la puerta'} no se abrió automáticamente (conserjería atenderá al visitante)`,
    denied: 'RECHAZADA',
    'no-response': 'SIN RESPUESTA del residente',
  }[outcome];
  const late = options.late
    ? 'Es una respuesta tardía: antes se informó SIN RESPUESTA y el residente acaba de responder. '
    : '';
  const extra =
    outcome === 'denied' || outcome === 'no-response'
      ? options.final
        ? 'Ya se usó la única solicitud extra al residente: la decisión es final; no llames reenviar_notificacion ni notificar_residente. '
        : outcome === 'denied'
          ? 'No ofrezcas insistir. Solo si el visitante lo pide o insiste: pídele un mensaje breve para el residente, guárdalo con guardar_datos_visitante(motivo) y llama reenviar_notificacion una sola vez. '
          : ''
      : '';
  return (
    `[DATO DEL SISTEMA, no del visitante] DECISIÓN: ${decision}. ` +
    late +
    extra +
    'Antes de hablar de la decisión, o si el visitante pregunta por ella, llama consultar_estado_solicitud y responde según su resultado. ' +
    'No cierres la llamada por iniciativa propia: responde dudas breves del trámite y llama finalizar_llamada solo cuando el visitante se despida o diga que no necesita nada más.'
  );
}

/** What Sofía says when a resident takes a direct call (one phrase, nothing more). */
export const DIRECT_CALL_HANDOFF_PHRASE =
  'Te comunico con el residente, un momento.';

/**
 * System update (with the call's secret mark, `session.commentary.append`)
 * telling the voice that a resident takes the call: Sofía says ONLY the
 * handover phrase. Without personal data.
 */
export function buildDirectCallHandoffContext(nonce: string): string {
  return (
    `${systemPrefix(nonce)} El residente quiere hablar directamente con el visitante y la llamada se le va a transferir. ` +
    `Di solo esta frase, tal cual y sin agregar nada: "${DIRECT_CALL_HANDOFF_PHRASE}" ` +
    'No digas nada más después ni respondas otras preguntas: la conversación sigue con el residente.'
  );
}

/** Behavior guidance that goes with the update (`session.instructions.append`). */
export const DIRECT_CALL_HANDOFF_INSTRUCTION = `Un residente va a hablar directamente con el visitante. Di ahora UNA sola frase: "${DIRECT_CALL_HANDOFF_PHRASE}" y luego quédate en silencio.`;
