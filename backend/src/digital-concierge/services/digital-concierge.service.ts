import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Equal, IsNull, MoreThanOrEqual, Not, Or, Repository } from 'typeorm';
import {
  ConciergeSession,
  type ConciergeSessionSource,
  SessionStatus,
  VIRTUAL_KIOSK_SESSION_SOURCE,
} from '../entities/concierge-session.entity';
import { ConciergeEventRouter } from '../virtual-access/concierge-event-router';
import {
  VIRTUAL_CALL_HOUSE_WINDOW_MS,
  VIRTUAL_CALL_MAX_PER_HOUSE,
} from '../virtual-access/virtual-call-limits';
import { RealtimeVoiceTokenService } from './realtime-voice-token.service';
import { UsersService } from '../../users/users.service';
import { FamiliesService } from '../../families/families.service';
import {
  VisitsService,
  type ResolveRequestOptions,
  type TenantScopeOptions,
} from '../../visits/visits.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { maskPlate } from '../../common/privacy/pii-mask';
import { NotificationsGateway } from '../../notifications/notifications.gateway';
import {
  VisitType,
  VisitStatus,
  type Visit,
} from '../../visits/entities/visit.entity';
import { VisitEntryAlreadyRegisteredException } from '../../visits/visit-entry-already-registered.exception';
import { randomBytes, randomUUID } from 'crypto';
import { SmsService } from '../../common/services/sms.service';
import { errorMessage } from '../../common/utils/error-message.util';
import {
  ResidentDecisionBus,
  type ResidentDecision,
} from './resident-decision.bus';
import { QRCodeService } from '../../common/services/qrcode.service';
import { HubGateway } from '../../hub/hub.gateway';
import { DoorOpenAuditor } from '../../hub/door-open-auditor';
import {
  CONCIERGE_MANAGE_PERMISSION,
  type ConciergeActor,
  type DeviceConciergeActor,
  type HumanConciergeActor,
} from '../concierge-actor';
import { User } from '../../users/entities/user.entity';
import {
  buildHouseContext,
  EMPTY_HOUSE_CONTEXT,
  type HouseContext,
} from '../house-context';
import type { TenantScope } from '../../common/tenant/tenant-context.types';
import {
  parseVisitApprovalTtlMinutes,
  parseVisitConciergeValidityHours,
} from '../../config/env.validation';
import {
  formatRut,
  isValidChileanPlate,
  isValidPassport,
  isValidRut,
  looksLikeRut,
  normalizeChileanPlate,
} from '../../common/utils/chilean-format.util';
import {
  describeUnderstoodRut,
  normalizeSpokenRut,
} from '../../common/utils/spoken-rut.util';
import { isInTenantScope } from '../../common/tenant/tenant-context.util';
import { findUnitIdentifierOfUsers } from '../../units/unit-identifier.lookup';
import type { DoorAccessType } from '../../hub/hub-access-type';
import { accessForVisitType, conciergeVisitType } from '../concierge-access';
import { buildIntercomCallPushCopy } from '../intercom-call-push';
import {
  DIRECT_CALL_ERROR_CODES,
  DIRECT_CALL_REQUEST_NOT_WAITING_MESSAGE,
  directCallConflict,
} from '../direct-call/direct-call.dto';

/**
 * Origen de una sesión, resuelto por el controller a partir de
 * `ConciergeAuthGuard` (Fase 1, Bloque A1) ANTES de llegar acá — este
 * servicio no conoce headers ni request, solo recibe el resultado ya
 * resuelto (hub autenticado, o sesión humana vía tenantContext).
 */
export interface ConciergeSessionOrigin {
  hubId: string | null;
  source: ConciergeSessionSource;
  organizationId: string | null;
  /** Virtual kiosk: visitor session (phone) that owns the session. */
  visitorId?: string | null;
  /** Virtual kiosk: family (house) the call is pinned to, when already resolved. */
  targetFamilyId?: string | null;
  /** Virtual kiosk, ambiguous house number: the families the call may later be pinned to. */
  targetFamilyCandidates?: string[] | null;
  /** Virtual kiosk: canonical code of that house (`Unit.identifier`). */
  destinationHouse?: string | null;
}

/** Title of the resident notice when the call comes from the printed QR (virtual kiosk). */
export const VIRTUAL_INTERCOM_CALL_TITLE = 'Llamada desde el QR del acceso';
/** Appended to that notice: the printed QR does not prove presence. */
export const VIRTUAL_INTERCOM_CALL_DISCLAIMER =
  'Esto no confirma que la persona esté en la entrada.';
/** Tool answer when a virtual call may not notify that house (pinned to another one, or over its cap). */
export const VIRTUAL_HOUSE_BLOCKED_TOOL_MESSAGE =
  'No fue posible llamar a esa casa en este momento. Dile al visitante que pida ayuda en portería y finaliza la llamada.';

/**
 * Datos parciales del visitante que `guardar_datos_visitante` (Fase 1,
 * Bloque A2b) va acumulando de a uno en la `ConciergeSession` — el modelo
 * llama esta tool repetidamente con un campo a la vez (ver
 * `agent/prompts/sofia.prompt.ts`).
 */
export interface SaveVisitorDataInput {
  nombre?: string;
  rut?: string;
  patente?: string;
  /** Respuesta a "¿Vienes en vehículo?". */
  vieneEnVehiculo?: boolean;
  motivo?: string;
  casa?: string;
}

/** Campos de `SaveVisitorDataInput` que pasan por validación/normalización de dominio. */
export type SaveVisitorDataField = 'rut' | 'patente';

/** Columnas de la sesión que puede escribir `saveVisitorData`. */
type VisitorDataPatch = Partial<
  Pick<
    ConciergeSession,
    | 'visitorName'
    | 'visitorRut'
    | 'vehiclePlate'
    | 'arrivesByVehicle'
    | 'visitReason'
    | 'destinationHouse'
  >
>;

/**
 * Resultado de `saveVisitorData` (cierre de brecha Fase 1 → Fase 2: revive en
 * el backend la validación/formateo que el frontend hacía antes de
 * adelgazarse — ver `common/utils/chilean-format.util.ts`).
 *
 * Extiende (no rompe) la forma anterior `{ message, saved }`: agrega `ok` y,
 * cuando `ok` es `false`, `campo`/`mensaje` para que la tool se lo devuelva
 * al modelo (Sofía) y este le pida al visitante que repita el dato en vez de
 * fallar duro (ver `agent/prompts/sofia.prompt.ts`).
 */
export interface SaveVisitorDataResult {
  message: string;
  saved: {
    nombre: string | null;
    rut: string | null;
    patente: string | null;
    /** `null` si el visitante aún no dijo si viene en vehículo. */
    vieneEnVehiculo: boolean | null;
    motivo: string | null;
    casa: string | null;
  };
  ok: boolean;
  campo?: SaveVisitorDataField;
  mensaje?: string;
}

/**
 * Re-exportado para no romper a los consumidores que ya importaban
 * `TenantScope` desde este módulo (p.ej. specs de tools) — limpieza post-
 * auditoría (dedup DUP3): la interface ahora vive en
 * `common/tenant/tenant-context.types.ts`, compartida con
 * `PendingActionsService`, en vez de declararse localmente acá.
 */
export type { TenantScope };

/**
 * Resultado de `respondToVisitor`. `entryRegistered` es el acceso EFECTIVO
 * (Fase 4 · P4): `true` solo si esta respuesta registró el ingreso (check-in)
 * Y un hub físico recibió la orden de apertura (`hub:door_open`). En
 * cualquier otro caso (rechazo, check-in fallido, ingreso ya registrado por
 * otra vía, sin hub físico) es `false`.
 */
export interface RespondToVisitorResult {
  success: boolean;
  message: string;
  entryRegistered: boolean;
}

/** Respuesta a una solicitud de visita, ya validada (`RespondToVisitorDto`). */
export interface RespondToVisitorInput {
  approved: boolean;
  /** La solicitud que vio quien responde: debe ser la vigente de la sesión. */
  visitId: string;
}

/** Valor de `ConciergeSession.residentResponse`. */
export type ResidentResponse = 'approved' | 'denied' | 'pending' | null;

/**
 * Resultado de `getSessionStatus` (`POST /concierge/session/:id/status`, Fase
 * 4 · P4): respaldo por polling del kiosko. Sin QR ni datos del visitante.
 */
export interface SessionStatusResult {
  active: boolean;
  reason?: string;
  visitId: string | null;
  residentResponse: ResidentResponse;
  /** `true`/`false` solo con respuesta aprobada; `null` en otro caso. */
  entryRegistered: boolean | null;
  /**
   * Solo con respuesta aprobada: qué acceso abre la solicitud (`vehicular` =
   * portón, `pedestrian` = puerta peatonal); `null` en otro caso.
   */
  access: DoorAccessType | null;
}

/** Resultado de `getRequestState` (tool `consultar_estado_solicitud`). */
export interface RequestStateResult {
  estado: 'esperando' | 'aprobada' | 'rechazada' | 'sin_respuesta';
  /** `true` solo con aprobación Y acceso efectivamente abierto; `null` si aún no se sabe. */
  accesoAbierto: boolean | null;
  /** Solo con estado `aprobada`: qué se abre (`porton` o `puerta`); `null` en otro caso. */
  acceso: 'porton' | 'puerta' | null;
  /** `false` mientras no se haya notificado a ningún residente. */
  solicitudEnviada: boolean;
}

/**
 * Lo que ve el residente (o quien gestiona la conserjería) al abrir el aviso
 * "Llaman del citófono": quién es el visitante y su patente. NUNCA lleva RUT
 * ni teléfono. El motivo solo viaja como `visitorMessage` en la SEGUNDA
 * solicitud (la insistencia), porque es el mensaje que la visita dejó para el
 * residente.
 */
export interface ConciergeRequestDetail {
  sessionId: string;
  visitId: string;
  /** 1 = solicitud normal (original o recordatorio); 2 = la visita insiste tras un rechazo (última). */
  attempt: 1 | 2;
  /** Solo con `attempt: 2`: mensaje breve de la visita para el residente. */
  visitorMessage: string | null;
  /** `true` mientras la solicitud espera respuesta y no ha vencido. */
  awaitingResponse: boolean;
  /**
   * The resident can start a direct call now (Hablar): the request is
   * waiting, the visitor is still on a live voice call and nobody took a
   * direct call for this session.
   */
  canTalk: boolean;
  /** The visitor asked Sofía to talk with the resident. */
  visitorWantsToTalk: boolean;
  visitorName: string;
  /** Patente completa que declaró el visitante; `null` si no dio una. */
  plate: string | null;
  /** Unidad (casa) a la que se llamó; `null` si no se sabe. */
  unitIdentifier: string | null;
  /**
   * Only present when the call came from the printed QR (a visitor's phone):
   * it does NOT prove that the person is at the entrance.
   */
  channel?: typeof VIRTUAL_KIOSK_SESSION_SOURCE;
  requestedAt: string;
  /** Cuándo vence la solicitud (el mismo instante que el aviso). */
  expiresAt: string;
  serverNow: string;
}

/** What `authorizeDirectCall` verified, for `DirectCallService.start`. */
export interface DirectCallAuthorization {
  conciergeSessionId: string;
  /** `ConciergeSession.id` (primary key). */
  sessionRowId: string;
  organizationId: string;
  notifiedResidentIds: string[];
  /** The session already had a direct call (`directCallStartedAt`). */
  alreadyStarted: boolean;
  /** Who took that earlier direct call (`directCallAnsweredByUserId`), if any. */
  answeredByUserId: string | null;
  requestExpiresAt: Date;
  /** `ConciergeSession.hubId` (`Hub.hubId`): the visitor's kiosk, for its entrance cameras. */
  hubId: string | null;
}

/** Actividad de una sesión (vigente y sin respuesta). */
interface SessionActivity {
  active: boolean;
  reason?: string;
}

/** Cómo terminó el check-in de una visita recién aprobada. */
type ApprovedEntryOutcome = 'registered' | 'already_registered' | 'failed';

/** Alerta a los conserjes por una visita aprobada que no se pudo completar. */
interface ConserjeAlert {
  title: string;
  message: string;
}

const ENTRY_NOT_REGISTERED_ALERT: ConserjeAlert = {
  title: 'Visita aprobada sin ingreso registrado',
  message:
    'El residente aprobó la visita, pero no se pudo registrar el ingreso ni abrir el acceso. Verifica al visitante, abre manualmente y registra la entrada.',
};

const DOOR_NOT_ORDERED_ALERT: ConserjeAlert = {
  title: 'Visita aprobada sin apertura automática',
  message:
    'El residente aprobó la visita y el ingreso quedó registrado, pero ningún hub físico del condominio recibió la orden de apertura. Abre el acceso manualmente.',
};

const ENTRY_ALREADY_REGISTERED_ALERT: ConserjeAlert = {
  title: 'Visita aprobada con ingreso ya registrado',
  message:
    'El residente aprobó la visita, pero su ingreso ya estaba registrado por otra vía (p. ej. el LPR o un registro manual) y no se ordenó la apertura. Verifica al visitante en portería.',
};

/** Reenvíos máximos del aviso de una solicitud (además del envío original). */
export const MAX_INTERCOM_RESENDS = 2;
/** Mientras dure, un reenvío de la misma solicitud no crea otro aviso. */
export const INTERCOM_RESEND_COOLDOWN_SECONDS = 60;
export const RESEND_LIMIT_MESSAGE =
  'Los residentes ya fueron avisados varias veces. No se enviarán más avisos: pídele al visitante que espere la respuesta o que intente más tarde.';
export const RESEND_COOLDOWN_MESSAGE =
  'Los residentes ya fueron avisados hace un momento. Dile al visitante que espere unos segundos la respuesta.';
/** Mensaje para el agente cuando ya hay una solicitud esperando al residente. */
export const REQUEST_ALREADY_AWAITING_MESSAGE =
  'Ya hay una solicitud en espera; usa reenviar_notificacion';

/**
 * Solicitudes al residente por llamada (sesión): la original y UNA extra, sea
 * un reenvío (sin respuesta) o una insistencia tras un rechazo. El contador
 * vive en `concierge_sessions.residentRequestCount` y se reserva con un
 * UPDATE condicionado (compare-and-set): lo verifica el SERVIDOR, no el prompt.
 */
export const MAX_RESIDENT_REQUESTS_PER_SESSION = 2;
/** `notificar_residente` con una solicitud ya enviada en la llamada. */
export const REQUEST_ALREADY_SENT_MESSAGE =
  'La solicitud al residente ya se envió en esta llamada. Si el visitante lo pide o insiste, usa reenviar_notificacion (una sola vez).';
/** Tras una aprobación no se vuelve a avisar (abriría dos veces). */
export const REQUEST_ALREADY_APPROVED_MESSAGE =
  'El residente ya aprobó esta visita: no se vuelve a avisar.';
/** Cupo agotado: la decisión del residente es final. */
export const RESIDENT_REQUESTS_EXHAUSTED_MESSAGE =
  'Ya se usó la única solicitud adicional al residente en esta llamada: su decisión es final. Díselo al visitante con amabilidad y no insistas más.';
/** Insistencia tras un rechazo sin mensaje para el residente. */
export const INSIST_NEEDS_MESSAGE =
  'Para insistir, primero pídele al visitante un mensaje breve para el residente (quién es o por qué viene) y guárdalo con guardar_datos_visitante(motivo). Luego vuelve a llamar reenviar_notificacion.';
/** Title of the notice when the visitor asks to talk with the resident (`pedir_hablar_con_residente`). */
export const TALK_INTERCOM_CALL_TITLE = 'La visita pide hablar contigo';
/** `pedir_hablar_con_residente`: marked and the resident was notified again. */
export const TALK_REQUEST_NOTIFIED_MESSAGE =
  'Le avisé al residente que quieres hablar con él. Si puede, te llamará desde su app; mientras tanto seguimos esperando su respuesta.';
/** `pedir_hablar_con_residente`: marked, without a new notice (no quota or cooldown). */
export const TALK_REQUEST_MARKED_MESSAGE =
  'Quedó anotado que quieres hablar con el residente: lo verá en su app y, si puede, te llamará desde ahí. Seguimos esperando su respuesta.';
/** `pedir_hablar_con_residente` without a request waiting for the resident. */
export const TALK_REQUEST_NOT_WAITING_MESSAGE =
  'No hay una solicitud esperando al residente: primero hay que avisarle con notificar_residente.';

/** Insistencia aceptada (segunda y última solicitud). */
export const INSIST_SENT_MESSAGE =
  'Se le volvió a avisar al residente con el mensaje del visitante (es la última solicitud de esta llamada). Dile al visitante que le avisaste de nuevo y que sigues esperando su respuesta.';
/** Tipo de aviso de llegada: original, recordatorio de la misma solicitud o insistencia tras un rechazo. */
export type IntercomCallKind = 'original' | 'reminder' | 'insist' | 'talk';
/** Título de la solicitud posterior a un rechazo (la visita insiste; última). */
export const INSIST_INTERCOM_CALL_TITLE = 'La visita insiste';
/** Largo máximo del mensaje del visitante que se muestra al residente (dentro de la app). */
export const MAX_VISITOR_MESSAGE_LENGTH = 140;

/**
 * Mensaje del visitante apto para el aviso del residente: sin caracteres de
 * control, espacios colapsados y acotado. `null` si queda vacío.
 */
export function cleanVisitorMessage(
  text: string | null | undefined,
): string | null {
  const flat = (text ?? '')
    .slice(0, 1000)
    // eslint-disable-next-line no-control-regex -- se quitan a propósito los caracteres de control.
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    // Bidi y ancho cero: podrían disfrazar el texto que ve el residente.
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '');
  const clean = flat.replace(/\s+/g, ' ').trim();
  if (clean === '') {
    return null;
  }
  return clean.length > MAX_VISITOR_MESSAGE_LENGTH
    ? `${clean.slice(0, MAX_VISITOR_MESSAGE_LENGTH - 1).trimEnd()}…`
    : clean;
}

/**
 * Hasta cuándo vale el aviso "Llaman del citófono": EXACTAMENTE cuando vence la
 * solicitud de visita (`ExpirationService` la vence al pasar
 * `VISIT_APPROVAL_TTL_MINUTES` desde que se creó). Un solo valor para las dos
 * cosas: si el aviso vencía antes, la tarjeta decía "vencido" con la visita
 * aún esperando; si después, el residente respondía algo ya vencido.
 */
export function intercomCallExpiresAt(
  requestCreatedAt: Date | null | undefined,
  approvalTtlMinutes: number,
  now: Date = new Date(),
): Date {
  const start = requestCreatedAt ?? now;
  return new Date(start.getTime() + approvalTtlMinutes * 60_000);
}

@Injectable()
export class DigitalConciergeService {
  private readonly logger = new Logger(DigitalConciergeService.name);
  /** Validez de la visita que crea el conserje (ms, VISIT_CONCIERGE_VALIDITY_HOURS). */
  private readonly requestValidityMs: number;
  /** Minutos que vale una solicitud del citófono (VISIT_APPROVAL_TTL_MINUTES). */
  private readonly visitApprovalTtlMinutes: number;

  constructor(
    @InjectRepository(ConciergeSession)
    private readonly sessionRepository: Repository<ConciergeSession>,
    private readonly tokenService: RealtimeVoiceTokenService,
    private readonly usersService: UsersService,
    private readonly familiesService: FamiliesService,
    private readonly visitsService: VisitsService,
    private readonly notificationsService: NotificationsService,
    private readonly notificationsGateway: NotificationsGateway,
    private readonly hubGateway: HubGateway, // Para comunicarse con la Raspberry Pi
    private readonly doorOpenAuditor: DoorOpenAuditor,
    private readonly smsService: SmsService,
    private readonly qrcodeService: QRCodeService,
    configService: ConfigService,
    /** Singleton: el estado compartido entre requests vive acá, no en esta instancia. */
    private readonly decisionBus: ResidentDecisionBus,
    /** Singleton: delivers session events to their owner (device or visitor's phone). */
    private readonly eventRouter: ConciergeEventRouter,
  ) {
    this.requestValidityMs =
      parseVisitConciergeValidityHours(
        configService.get<string>('VISIT_CONCIERGE_VALIDITY_HOURS'),
      ) *
      60 *
      60 *
      1000;
    this.visitApprovalTtlMinutes = parseVisitApprovalTtlMinutes(
      configService.get<string>('VISIT_APPROVAL_TTL_MINUTES'),
    );
  }

  /**
   * Inicia una nueva sesión del conserje digital
   *
   * Fase 1, Bloque A1: `origin` estampa el tenant (`organizationId`) y, si
   * aplica, el hub físico que originó la sesión — resuelto por el
   * controller a partir de `ConciergeAuthGuard`. Con `organizationId`
   * poblado, `executeTool` → `buscar_residente`/`notificar_residente` quedan
   * automáticamente scopeados por condominio (vía `TenantContextService`,
   * que lee `request.tenantContext` — mismo request, sin lógica adicional acá).
   */
  async startSession(
    socketId: string | undefined,
    origin: ConciergeSessionOrigin,
  ) {
    this.logger.log('Starting new concierge session...');
    if (socketId) {
      this.logger.log(`Socket ID del visitante: ${socketId}`);
    }
    if (!origin.organizationId) {
      this.logger.warn(
        `Sesión iniciada sin organizationId resuelto (source=${origin.source}, hubId=${origin.hubId ?? 'n/a'}) — quedará en el "cajón nulo".`,
      );
    }

    // Generar token efímero de OpenAI
    const { token, expiresAt } =
      await this.tokenService.generateEphemeralToken();

    const sessionId = await this.createSession(socketId, origin);

    return {
      sessionId,
      ephemeralToken: token,
      expiresAt,
    };
  }

  /**
   * Abre una sesión para la voz Live del kiosko (docs/modulos/kiosco-voz-gpt-live.md):
   * igual que `startSession` pero sin token efímero — el navegador nunca
   * recibe una credencial de OpenAI; el SDP lo media el backend.
   */
  async startVoiceSession(
    socketId: string | undefined,
    origin: ConciergeSessionOrigin,
  ): Promise<string> {
    return this.createSession(socketId, origin);
  }

  /** Crea y persiste la `ConciergeSession` ACTIVE; devuelve su `sessionId`. */
  private async createSession(
    socketId: string | undefined,
    origin: ConciergeSessionOrigin,
  ): Promise<string> {
    const sessionId = randomBytes(16).toString('hex');
    const session = this.sessionRepository.create({
      sessionId,
      status: SessionStatus.ACTIVE,
      startTime: new Date(),
      transcript: [],
      functionCalls: [],
      visitorSocketId: socketId || null,
      hubId: origin.hubId,
      source: origin.source,
      organizationId: origin.organizationId,
      visitorId: origin.visitorId ?? null,
      targetFamilyId: origin.targetFamilyId ?? null,
      targetFamilyCandidates: origin.targetFamilyCandidates ?? null,
      ...(origin.destinationHouse
        ? { destinationHouse: origin.destinationHouse }
        : {}),
    });

    await this.sessionRepository.save(session);

    this.logger.log(
      `Session created: ${sessionId} (source=${origin.source}, organizationId=${origin.organizationId ?? 'null'})`,
    );

    return sessionId;
  }

  /**
   * Cierra la sesión solo si sigue ACTIVE (idempotente). Lo usa el sideband de
   * la voz Live al terminar la llamada: `finalizar_llamada` ya la pudo cerrar.
   *
   * @returns `true` si esta llamada la cerró.
   */
  async endSessionIfActive(
    sessionId: string,
    finalStatus: SessionStatus,
  ): Promise<boolean> {
    const session = await this.findSessionById(sessionId);
    if (session.status !== SessionStatus.ACTIVE) {
      return false;
    }
    const endTime = new Date();
    // Atómico: solo gana quien encuentra la fila todavía ACTIVE. Dos cierres
    // concurrentes (p. ej. `/end` humano y el cierre del sideband) no se pisan
    // el estado final ni repiten los efectos posteriores.
    const result = await this.sessionRepository.update(
      { id: session.id, status: SessionStatus.ACTIVE },
      { status: finalStatus, endTime },
    );
    if (result.affected !== 1) {
      return false;
    }
    this.logger.log(`Ending session: ${sessionId}`);
    session.status = finalStatus;
    session.endTime = endTime;
    await this.applySessionEndedEffects(session);
    return true;
  }

  /**
   * Resumen para la respuesta del `/end` legacy cuando el cierre lo hace el
   * sideband de la voz Live (asíncrono): la sesión puede seguir ACTIVE un
   * instante, así que se informa el estado final pedido.
   */
  async getEndSummary(
    sessionId: string,
    requested: SessionStatus = SessionStatus.COMPLETED,
  ): Promise<{
    sessionId: string;
    status: SessionStatus;
    duration: number;
    visitCreated: boolean;
  }> {
    const session = await this.findSessionById(sessionId);
    const end = session.endTime ?? new Date();
    return {
      sessionId,
      status:
        session.status === SessionStatus.ACTIVE ? requested : session.status,
      duration: Math.floor(
        (end.getTime() - session.startTime.getTime()) / 1000,
      ),
      visitCreated: !!session.createdVisit,
    };
  }

  /** Avisa a los suscriptores; un listener que falla no afecta la respuesta del residente. */
  private publishResidentDecision(
    session: ConciergeSession,
    approved: boolean,
    entryRegistered: boolean,
  ): void {
    const decision: ResidentDecision = {
      sessionId: session.sessionId,
      outcome: !approved
        ? 'denied'
        : entryRegistered
          ? 'admitted'
          : 'approved-not-opened',
      ...(approved ? { access: this.requestAccess(session) } : {}),
    };
    this.decisionBus.publish(decision);
  }

  /**
   * Finaliza la sesión.
   *
   * Fase 4 · P4 (B6): escribe SOLO `status` y `endTime` (`update`, no un
   * `save()` de la sesión completa), así un cierre no pisa la respuesta
   * (`residentResponse`/`entryRegistered`) que `respondToVisitor` guardó en
   * el medio.
   */
  async endSession(sessionId: string, finalStatus?: SessionStatus) {
    this.logger.log(`Ending session: ${sessionId}`);

    const session = await this.findSessionById(sessionId);

    session.status = finalStatus || SessionStatus.COMPLETED;
    session.endTime = new Date();

    await this.sessionRepository.update(
      { id: session.id },
      { status: session.status, endTime: session.endTime },
    );

    await this.applySessionEndedEffects(session);

    const duration = Math.floor(
      (session.endTime.getTime() - session.startTime.getTime()) / 1000,
    );

    return {
      sessionId,
      status: session.status,
      duration,
      visitCreated: !!session.createdVisit,
    };
  }

  /**
   * Efectos posteriores al cierre de una sesión (estado final ya persistido):
   * expira la solicitud que sigue esperando y las notificaciones sin respuesta
   * de los residentes.
   */
  private async applySessionEndedEffects(
    session: ConciergeSession,
  ): Promise<void> {
    // QA B4: la solicitud que sigue esperando al residente expira con la
    // sesión (antes quedaba AWAITING_APPROVAL hasta el TTL del cron).
    await this.expireAwaitingRequest(session, 'fin de la sesión');

    // Si la sesión termina sin que los residentes hayan respondido, marcar las notificaciones como expiradas
    if (
      session.residentsNotified &&
      session.residentsNotified.length > 0 &&
      session.residentResponse === 'pending'
    ) {
      this.logger.log(
        `Sesión terminada sin respuesta de los residentes. Marcando notificaciones como expiradas...`,
      );

      // La solicitud queda resuelta (cancelada) para TODOS los residentes
      // notificados. Best-effort: `resolveByRef` no lanza.
      await this.resolveRequestNotifications(session, 'cancelled');
    }
  }

  /**
   * Actividad de una sesión ya cargada (vigente y sin respuesta). Si pasó el timeout (15 min), la marca
   * `TIMEOUT` y expira su solicitud sin respuesta: llamarla solo después de
   * autorizar a quien pregunta.
   */
  private async evaluateSessionActivity(
    session: ConciergeSession,
  ): Promise<SessionActivity> {
    const sessionId = session.sessionId;
    try {
      // Verificar estado de la sesión
      if (session.status !== SessionStatus.ACTIVE) {
        return {
          active: false,
          reason: `La sesión ya no está activa (estado: ${session.status})`,
        };
      }

      // Verificar si ya se respondió
      if (session.residentResponse && session.residentResponse !== 'pending') {
        return {
          active: false,
          reason: `Ya se respondió a esta solicitud (respuesta: ${session.residentResponse})`,
        };
      }

      // Verificar timeout (15 minutos)
      const sessionAge = Date.now() - session.startTime.getTime();
      const maxAge = 15 * 60 * 1000; // 15 minutos

      if (sessionAge > maxAge) {
        // Marcar sesión como expirada. Fase 4 · P4 (B6): solo la columna
        // `status` y solo si sigue ACTIVE (no pisa un cierre ni una respuesta
        // concurrentes, como haría un `save()` de la sesión completa).
        session.status = SessionStatus.TIMEOUT;
        await this.sessionRepository.update(
          { id: session.id, status: SessionStatus.ACTIVE },
          { status: SessionStatus.TIMEOUT },
        );

        // QA B4: la solicitud sin respuesta expira con la sesión.
        await this.expireAwaitingRequest(session, 'timeout de la sesión');

        // Si los residentes no respondieron, el aviso queda vencido para todos.
        await this.resolveRequestNotifications(session, 'expired');

        return {
          active: false,
          reason: 'La sesión ha expirado (máximo 15 minutos)',
        };
      }

      return { active: true };
    } catch (error) {
      this.logger.warn(
        `No se pudo evaluar la actividad de la sesión ${sessionId}: ${errorMessage(error)}`,
      );
      return {
        active: false,
        reason: 'No se pudo verificar el estado de la sesión',
      };
    }
  }

  /**
   * Responde a una solicitud de visita (aprobación o rechazo).
   *
   * Fase 4 · P4 (D5): solo una sesión humana (`/respond` va con `AuthGuard`).
   * Antes de cualquier escritura:
   *  1. Autorización: quien responde está en `residentsNotified` o tiene
   *     `digital-concierge.manage` en el condominio de la sesión (o es
   *     super-admin). Si no → 403. La pertenencia a `residentsNotified` basta
   *     para el residente: `notifyResident` solo agrega residentes del
   *     condominio de la sesión (fix M1).
   *  2. Sesión sin condominio → 403 (fail-closed: no hay contra qué acotar el
   *     claim ni el check-in).
   *  3. `visitId` distinto de la solicitud vigente de la sesión → 409.
   *  4. Sesión ya respondida, terminada o vencida → 409 (igual que perder el
   *     claim de la visita).
   *
   * Fase 4 · P3 (D2): la visita que creó `notifyResident` está en
   * `AWAITING_APPROVAL`; la respuesta es una transición con claim atómico
   * (`VisitsService.approve`/`deny`), así que una segunda respuesta sobre la
   * misma visita recibe 409 y no repite efectos (check-in, apertura).
   *  - Aprobada (peatonal o vehicular, decisión de Benjamin del 2026-10-08):
   *    `approve` (AWAITING_APPROVAL → PENDING) y check-in (PENDING → ACTIVE)
   *    en el mismo evento que abre la puerta o el portón. Así el LPR, que no
   *    sabe si mira la entrada o la salida, nunca confunde la salida con la
   *    entrada perdida.
   *  - Rechazada: `deny` (→ DENIED).
   * Quién respondió (`respondedById`/`respondedAt`) y, si es un residente
   * notificado, el anfitrión, se escriben en el mismo `UPDATE` condicionado
   * del claim, nunca con el `update()` genérico (seguridad M1).
   *
   * Si `approve` funciona pero el check-in falla, la aprobación se mantiene
   * (la visita queda PENDING, con QR válido) y la respuesta se registra, pero
   * NO se ordena la apertura: abrir sin ingreso registrado repetiría el
   * problema de la entrada perdida. Se alerta a los conserjes del condominio
   * para que abran y registren el ingreso a mano. Si el check-in falla porque
   * la entrada ya estaba registrada (p. ej. el LPR la registró en el medio),
   * es idempotente: tampoco se repite la apertura.
   *
   * Orden (QA N2/N4, Fase 4 · P4): `hub:door_open` sale apenas termina el
   * check-in y, después, `visitor:response` con el acceso EFECTIVO
   * (`entryRegistered`): `true` solo si esta respuesta registró el ingreso y
   * un hub físico recibió la orden. Con el ingreso ya registrado por otra vía
   * (sin apertura) o sin hubs físicos conectados es `false` y se alerta a los
   * conserjes. Después, y sin poder impedir la apertura, se guardan la
   * respuesta y `entryRegistered` en la sesión (best-effort), se envía el SMS
   * con el QR (sin bloquear) y se marcan las notificaciones de los
   * residentes.
   */
  async respondToVisitor(
    sessionId: string,
    input: RespondToVisitorInput,
    responder: HumanConciergeActor,
  ): Promise<RespondToVisitorResult> {
    const { approved } = input;
    this.logger.log(
      `Responding to visitor for session: ${sessionId}, approved: ${approved}, responder: ${responder.userId}`,
    );

    const session = await this.findSessionById(sessionId);

    // 1. Autorización ANTES de cualquier escritura. El residente notificado
    // debe seguir siendo miembro activo del condominio (P5 · D11).
    const isNotifiedResident = await this.isActiveNotifiedResident(
      session,
      responder.userId,
    );
    if (!isNotifiedResident && !this.isConciergeManager(session, responder)) {
      this.logger.warn(
        `Usuario ${responder.userId} sin autorización para responder la sesión ${sessionId}`,
      );
      throw new ForbiddenException(
        'No estás autorizado para responder esta solicitud de visita',
      );
    }

    // 2. Fail-closed (seguridad, bypass por contexto nulo).
    const organizationId = session.organizationId;
    if (!organizationId) {
      this.logger.warn(
        `Sesión ${sessionId} sin condominio: no se puede responder la solicitud`,
      );
      throw new ForbiddenException(
        'La sesión no pertenece a ningún condominio: no se puede responder la solicitud',
      );
    }

    // 3. Se responde exactamente la solicitud que se mostró.
    const visitId = session.createdVisit?.id;
    if (!visitId || visitId !== input.visitId) {
      throw new ConflictException(
        'La solicitud de visita indicada no es la vigente de esta sesión',
      );
    }

    // 4. Sesión vigente y sin respuesta. Un timeout acá expira la solicitud.
    const activity = await this.evaluateSessionActivity(session);
    if (!activity.active) {
      throw new ConflictException(
        activity.reason ?? 'La sesión no está activa',
      );
    }

    // Tenant resource-derived: el de la sesión del citófono.
    const tenantScope = this.sessionTenantScope(session);
    const visitScope: TenantScopeOptions = { organizationId };
    const resolveOptions: ResolveRequestOptions = {
      respondedById: responder.userId,
      hostId: isNotifiedResident ? responder.userId : undefined,
    };

    let approvedVisit: Visit | null = null;
    let entryOutcome: ApprovedEntryOutcome | null = null;
    try {
      if (approved) {
        approvedVisit = await this.visitsService.approve(
          visitId,
          tenantScope,
          resolveOptions,
        );
        this.logger.log(
          `Visita ${visitId} aprobada (AWAITING_APPROVAL -> PENDING)`,
        );
        entryOutcome = await this.registerApprovedEntry(visitId, visitScope);
      } else {
        await this.visitsService.deny(visitId, tenantScope, resolveOptions);
        this.logger.log(`Visita ${visitId} rechazada (DENIED)`);
      }
    } catch (error) {
      // 409: otra respuesta ya resolvió la solicitud, o ya no está esperando
      // aprobación (p. ej. expiró por TTL). Se propaga tal cual: no se abre
      // nada ni se marca la sesión como respondida.
      if (error instanceof ConflictException) {
        throw error;
      }
      // Fase 4 · P4 (M1): si el claim de ESTA respuesta igual quedó
      // confirmado (p. ej. un commit ambiguo), no se responde un 400 genérico:
      // se sigue como respuesta resuelta y, si era aprobación, como ingreso
      // no registrado (sin apertura, con alerta y `entryRegistered=false`).
      const confirmed = await this.isClaimConfirmedFor(
        visitId,
        tenantScope,
        responder.userId,
        approved,
      );
      if (!confirmed) {
        this.logger.error(
          `Error updating visit status: ${errorMessage(error)}`,
        );
        throw new BadRequestException(
          'Error al actualizar el estado de la visita',
        );
      }
      // Fase 4 · P4.B (cyber B3): con dos respuestas en paralelo del MISMO
      // usuario, el claim confirmado puede ser el de la OTRA request, que ya
      // resolvió la sesión (apertura y aviso incluidos). En ese caso este
      // camino no emite `visitor:response`, no alerta ni persiste nada.
      const resolved = await this.persistedResolution(sessionId);
      if (resolved) {
        this.logger.warn(
          `Visita ${visitId}: la respuesta ya la resolvió otra request (${resolved.residentResponse}); este camino no emite ni alerta`,
        );
        const alreadyRegistered = resolved.entryRegistered === true;
        return {
          success: true,
          message: this.responseMessage(approved, alreadyRegistered, null),
          entryRegistered: alreadyRegistered,
        };
      }
      this.logger.error(
        `Visita ${visitId}: la respuesta quedó confirmada, pero falló después (${errorMessage(error)}); se trata como ingreso no registrado`,
      );
      entryOutcome = approved ? 'failed' : null;
    }

    // La respuesta queda resuelta por el claim: solo la request que ganó la
    // transición llega acá (una concurrente recibió 409).
    session.residentResponse = approved ? 'approved' : 'denied';

    // 1. Apertura apenas termina el check-in (QA N2) y, recién después, el
    //    aviso al dispositivo con el acceso EFECTIVO: "pase" solo si esta
    //    respuesta registró el ingreso Y un hub físico recibió la orden.
    const doorOrdered =
      entryOutcome === 'registered' && this.emitDoorOpen(session, visitId);
    const entryRegistered = doorOrdered;
    session.entryRegistered = approved ? entryRegistered : null;
    this.emitResidentResponse(session, approved, visitId, entryRegistered);

    // 2. Todo lo demás va después de la apertura y no la puede impedir.
    await this.persistResidentResponse(session, visitId);
    // La decisión se publica con la respuesta ya persistida: la voz consulta
    // `consultar_estado_solicitud` apenas la recibe y debe leer `entryRegistered`
    // definitivo (no un `null` transitorio). `persistResidentResponse` no lanza.
    this.publishResidentDecision(session, approved, entryRegistered);
    const alert = this.entryAlert(entryOutcome, doorOrdered);
    if (alert) {
      await this.alertConserjes(session, visitId, alert);
    }
    if (approvedVisit) {
      this.sendAccessQRInBackground(approvedVisit);
    }
    await this.resolveRequestNotifications(
      session,
      approved ? 'approved' : 'rejected',
      responder.userId,
    );

    return {
      success: true,
      message: this.responseMessage(approved, entryRegistered, entryOutcome),
      entryRegistered,
    };
  }

  /**
   * ¿El claim de esta respuesta quedó confirmado en la BD? (Fase 4 · P4, M1.)
   * La visita salió de `AWAITING_APPROVAL` hacia el estado de la respuesta y
   * `respondedById` es quien respondió. Ante cualquier error de lectura:
   * `false` (el caller responde el 400 de siempre).
   */
  private async isClaimConfirmedFor(
    visitId: string,
    tenantScope: TenantScope,
    responderId: string,
    approved: boolean,
  ): Promise<boolean> {
    try {
      const resolution = await this.visitsService.findResolution(
        visitId,
        tenantScope,
      );
      if (!resolution || resolution.respondedById !== responderId) {
        return false;
      }
      if (!approved) {
        return resolution.status === VisitStatus.DENIED;
      }
      return (
        resolution.status !== VisitStatus.AWAITING_APPROVAL &&
        resolution.status !== VisitStatus.DENIED
      );
    } catch (error) {
      this.logger.warn(
        `No se pudo verificar si la respuesta a la visita ${visitId} quedó confirmada: ${errorMessage(error)}`,
      );
      return false;
    }
  }

  /**
   * Alerta a conserjería cuando una visita aprobada no terminó en una apertura
   * automática, o `null` si no hace falta (rechazada o abierta).
   */
  private entryAlert(
    entryOutcome: ApprovedEntryOutcome | null,
    doorOrdered: boolean,
  ): ConserjeAlert | null {
    switch (entryOutcome) {
      case 'failed':
        return ENTRY_NOT_REGISTERED_ALERT;
      case 'already_registered':
        return ENTRY_ALREADY_REGISTERED_ALERT;
      case 'registered':
        return doorOrdered ? null : DOOR_NOT_ORDERED_ALERT;
      default:
        return null;
    }
  }

  /**
   * Estado de una sesión para `POST /concierge/session/:id/status` (Fase 4 ·
   * P4): el respaldo por polling del kiosko.
   *
   * Autoriza solo (si no → 403):
   *  - al dispositivo dueño de la sesión (`session.hubId`, y que siga en el
   *    condominio de la sesión);
   *  - a los residentes de `residentsNotified` que sigan siendo miembros
   *    activos del condominio de la sesión (P5 · D11);
   *  - a quien tiene `digital-concierge.manage` en el condominio de la sesión
   *    (o es super-admin).
   */
  async getSessionStatus(
    sessionId: string,
    actor: ConciergeActor,
  ): Promise<SessionStatusResult> {
    const session = await this.findSessionById(sessionId);

    if (!(await this.canReadSession(session, actor))) {
      throw new ForbiddenException(
        'No estás autorizado para consultar el estado de esta sesión',
      );
    }

    const activity = await this.evaluateSessionActivity(session);
    const residentResponse = this.effectiveResidentResponse(session);

    return {
      ...activity,
      visitId: session.createdVisit?.id ?? null,
      residentResponse,
      // El acceso efectivo que persistió `respondToVisitor`: `null` mientras
      // la respuesta aprobada se procesa (nunca un `false` transitorio).
      entryRegistered:
        residentResponse === 'approved'
          ? (session.entryRegistered ?? null)
          : null,
      access:
        residentResponse === 'approved' ? this.requestAccess(session) : null,
    };
  }

  /**
   * Estado de la solicitud de ESTA sesión para las tools de voz
   * (`consultar_estado_solicitud`). La sesión ya viene resuelta y verificada
   * contra el condominio (`findSessionForTenant`). Fail-closed:
   * `accesoAbierto` solo es `true` con respuesta aprobada Y el ingreso
   * efectivo persistido por `respondToVisitor`; `null` si todavía no se sabe
   * (aprobada, pero el ingreso aún se procesa) y `false` si se rechazó.
   * No lee ni devuelve datos personales.
   */
  getRequestState(session: ConciergeSession): RequestStateResult {
    const solicitudEnviada = session.createdVisit != null;
    const response = this.effectiveResidentResponse(session);
    if (response === 'approved') {
      return {
        estado: 'aprobada',
        accesoAbierto: session.entryRegistered ?? null,
        acceso:
          this.requestAccess(session) === 'vehicular' ? 'porton' : 'puerta',
        solicitudEnviada,
      };
    }
    if (response === 'denied') {
      return {
        estado: 'rechazada',
        accesoAbierto: false,
        acceso: null,
        solicitudEnviada,
      };
    }
    const visitStatus = session.createdVisit?.status;
    const expired =
      session.status === SessionStatus.TIMEOUT ||
      visitStatus === VisitStatus.EXPIRED ||
      visitStatus === VisitStatus.CANCELLED;
    return {
      estado: expired ? 'sin_respuesta' : 'esperando',
      accesoAbierto: false,
      acceso: null,
      solicitudEnviada,
    };
  }

  /**
   * Detalle de la solicitud del citófono para el aviso `intercom.call`
   * (`GET /concierge/session/:id/request`): nombre del visitante, patente y
   * unidad. Autoriza igual que responder: residente notificado que sigue
   * activo en el condominio o quien gestiona la conserjería (si no → 403). Es
   * de solo lectura (no expira ni cambia nada).
   */
  async getRequestDetail(
    sessionId: string,
    actor: HumanConciergeActor,
    /**
     * Can a resident take a direct call for this session right now (live voice
     * call, no direct call yet)? Provided by `DirectCallService.canTalk`;
     * without it `canTalk` is `false`.
     */
    talkProbe?: (sessionId: string, alreadyStarted: boolean) => boolean,
  ): Promise<ConciergeRequestDetail> {
    const session = await this.findSessionById(sessionId);
    if (!(await this.canReadSession(session, actor))) {
      throw new ForbiddenException(
        'No estás autorizado para ver esta solicitud de visita',
      );
    }
    const request = session.createdVisit;
    if (!request) {
      throw new NotFoundException(
        'Esta sesión no tiene una solicitud de visita',
      );
    }
    const now = new Date();
    const expiresAt = intercomCallExpiresAt(
      request.createdAt,
      this.visitApprovalTtlMinutes,
      now,
    );
    const unitIdentifier = await findUnitIdentifierOfUsers(
      this.sessionRepository.manager,
      (session.residentsNotified ?? []).map((resident) => resident.id),
    ).catch(() => null);
    const attempt = this.requestAttempt(session);
    const awaitingResponse =
      request.status === VisitStatus.AWAITING_APPROVAL &&
      expiresAt.getTime() > now.getTime();
    return {
      sessionId: session.sessionId,
      visitId: request.id,
      attempt,
      visitorMessage:
        attempt === 2 ? cleanVisitorMessage(request.reason) : null,
      awaitingResponse,
      canTalk:
        awaitingResponse &&
        session.status === SessionStatus.ACTIVE &&
        (talkProbe?.(session.sessionId, session.directCallStartedAt != null) ??
          false),
      visitorWantsToTalk: session.visitorWantsToTalk === true,
      visitorName: request.visitorName || 'Visitante',
      plate: request.requestedPlate ?? null,
      unitIdentifier,
      ...(session.source === VIRTUAL_KIOSK_SESSION_SOURCE
        ? { channel: VIRTUAL_KIOSK_SESSION_SOURCE }
        : {}),
      requestedAt: request.createdAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
      serverNow: now.toISOString(),
    };
  }

  /**
   * Direct call (`POST /concierge/session/:id/direct-call`): who may take it
   * and when. Same authorization as `respondToVisitor` (active notified
   * resident or concierge manager of the session's condominium, else 403;
   * session without condominium -> 403) and only while the request is waiting
   * for an answer (active session, request AWAITING_APPROVAL and not expired,
   * else 409). The live checks (voice call alive, atomic claim) are done by
   * `DirectCallService.start`.
   */
  async authorizeDirectCall(
    sessionId: string,
    actor: HumanConciergeActor,
  ): Promise<DirectCallAuthorization> {
    const session = await this.findSessionById(sessionId);
    if (!(await this.canRespond(session, actor))) {
      throw new ForbiddenException(
        'No estás autorizado para hablar con esta visita',
      );
    }
    const organizationId = session.organizationId;
    if (!organizationId) {
      throw new ForbiddenException(
        'La sesión no pertenece a ningún condominio',
      );
    }
    const request = session.createdVisit;
    const now = new Date();
    const expiresAt = intercomCallExpiresAt(
      request?.createdAt,
      this.visitApprovalTtlMinutes,
      now,
    );
    const residentResponse = this.effectiveResidentResponse(session);
    if (
      session.status !== SessionStatus.ACTIVE ||
      !request ||
      request.status !== VisitStatus.AWAITING_APPROVAL ||
      expiresAt.getTime() <= now.getTime() ||
      (residentResponse !== null && residentResponse !== 'pending')
    ) {
      throw directCallConflict(
        DIRECT_CALL_ERROR_CODES.REQUEST_NOT_WAITING,
        DIRECT_CALL_REQUEST_NOT_WAITING_MESSAGE,
      );
    }
    return {
      conciergeSessionId: session.sessionId,
      sessionRowId: session.id,
      organizationId,
      notifiedResidentIds: (session.residentsNotified ?? []).map(
        (resident) => resident.id,
      ),
      alreadyStarted: session.directCallStartedAt != null,
      answeredByUserId: session.directCallAnsweredByUserId ?? null,
      requestExpiresAt: expiresAt,
      hubId: session.hubId ?? null,
    };
  }

  /**
   * Fresh read for `DirectCallService.start` (review F): after the claim is
   * confirmed and BEFORE Sofía hands over, is the request still waiting (active
   * session, request AWAITING_APPROVAL, not expired, no answer)? A decision
   * that landed between `authorizeDirectCall` and the claim makes it `false`.
   */
  async isRequestStillWaiting(sessionId: string): Promise<boolean> {
    const session = await this.findSessionById(sessionId);
    const request = session.createdVisit;
    const now = new Date();
    const expiresAt = intercomCallExpiresAt(
      request?.createdAt,
      this.visitApprovalTtlMinutes,
      now,
    );
    const residentResponse = this.effectiveResidentResponse(session);
    return (
      session.status === SessionStatus.ACTIVE &&
      request != null &&
      request.status === VisitStatus.AWAITING_APPROVAL &&
      expiresAt.getTime() > now.getTime() &&
      (residentResponse === null || residentResponse === 'pending')
    );
  }

  /**
   * Boot cleanup (review A): a session handed over to a direct call that was
   * live when the backend stopped (`directCallStartedAt` without
   * `directCallEndedAt`, still ACTIVE) has nobody left to close it (Sofía is
   * gone and the call state lived in memory). Each one is stamped as ended and
   * closed as CANCELLED through the regular path (its request expires and the
   * residents' notices are resolved). Returns how many were closed.
   */
  async cancelOrphanedDirectCallSessions(): Promise<number> {
    const orphans = await this.sessionRepository.find({
      where: {
        status: SessionStatus.ACTIVE,
        directCallStartedAt: Not(IsNull()),
        directCallEndedAt: IsNull(),
      },
      select: { id: true, sessionId: true },
    });
    let closed = 0;
    for (const orphan of orphans) {
      try {
        await this.sessionRepository.update(
          { id: orphan.id, directCallEndedAt: IsNull() },
          { directCallEndedAt: new Date() },
        );
        if (
          await this.endSessionIfActive(
            orphan.sessionId,
            SessionStatus.CANCELLED,
          )
        ) {
          closed += 1;
        }
      } catch (error: unknown) {
        this.logger.error(
          `No se pudo cerrar la sesión huérfana de llamada directa ${orphan.sessionId.slice(0, 8)}: ${errorMessage(error)}`,
        );
      }
    }
    return closed;
  }

  /**
   * Who may use the signaling and hang-up routes of a direct call: the
   * device that owns the session (fixed kiosk or the visitor's phone, see
   * `isOwningDevice`) or a human allowed to respond. Else 403. Whether the
   * human is the one who TOOK the call is checked by `DirectCallService`.
   */
  async authorizeDirectCallParticipant(
    sessionId: string,
    actor: ConciergeActor,
  ): Promise<ConciergeSession> {
    const session = await this.findSessionById(sessionId);
    const allowed =
      actor.kind === 'device'
        ? this.isOwningDevice(session, actor)
        : await this.canRespond(session, actor);
    if (!allowed) {
      throw new ForbiddenException(
        'No estás autorizado para usar la llamada de esta sesión',
      );
    }
    return session;
  }

  /** Active notified resident or concierge manager of the session (same rule as `/respond`). */
  private async canRespond(
    session: ConciergeSession,
    actor: HumanConciergeActor,
  ): Promise<boolean> {
    return (
      this.isConciergeManager(session, actor) ||
      (await this.isActiveNotifiedResident(session, actor.userId))
    );
  }

  /**
   * `pedir_hablar_con_residente` (Sofía, only when the visitor asks): marks the
   * waiting request with `visitorWantsToTalk` and, ONLY if the call still has
   * its extra request (same quota and same per-request send cap as
   * `reenviar_notificacion`), notifies the residents again with "La visita
   * pide hablar contigo". Never connects anything: the resident calls from the
   * app if they want to.
   */
  async requestDirectTalk(session: ConciergeSession): Promise<{
    marcado: boolean;
    avisado: boolean;
    mensaje: string;
  }> {
    const request = session.createdVisit;
    const organizationId = session.organizationId;
    if (
      !request ||
      request.status !== VisitStatus.AWAITING_APPROVAL ||
      session.status !== SessionStatus.ACTIVE ||
      !organizationId
    ) {
      return {
        marcado: false,
        avisado: false,
        mensaje: TALK_REQUEST_NOT_WAITING_MESSAGE,
      };
    }
    if (session.visitorWantsToTalk !== true) {
      await this.sessionRepository.update(
        { id: session.id },
        { visitorWantsToTalk: true },
      );
      session.visitorWantsToTalk = true;
    }
    const notified = await this.notifyTalkRequest(
      session,
      request,
      organizationId,
    );
    return {
      marcado: true,
      avisado: notified,
      mensaje: notified
        ? TALK_REQUEST_NOTIFIED_MESSAGE
        : TALK_REQUEST_MARKED_MESSAGE,
    };
  }

  /** The "wants to talk" notice, within the quota; `false` if it was not sent. */
  private async notifyTalkRequest(
    session: ConciergeSession,
    request: Visit,
    organizationId: string,
  ): Promise<boolean> {
    const residentIds = (session.residentsNotified ?? []).map(
      (resident) => resident.id,
    );
    if (
      residentIds.length === 0 ||
      (session.residentRequestCount ?? 0) >= MAX_RESIDENT_REQUESTS_PER_SESSION
    ) {
      return false;
    }
    let attempt: number | null = null;
    try {
      const sends = await this.notificationsService.countSendsByRef(
        { type: 'concierge-request', id: request.id },
        'intercom.call',
      );
      if (sends >= MAX_INTERCOM_RESENDS + 1) {
        return false;
      }
      attempt = await this.reserveResidentRequest(session);
      if (attempt === null) {
        return false;
      }
      const created = await this.sendIntercomCall(
        organizationId,
        residentIds,
        session.sessionId,
        request,
        session.source,
        'talk',
      );
      if (created === 0) {
        await this.releaseResidentRequest(session, attempt);
        return false;
      }
      this.logger.log(
        `📬 La visita pide hablar con el residente: solicitud ${attempt} enviada (sesión ${session.sessionId})`,
      );
      return true;
    } catch (error) {
      this.logger.error(
        `Error al avisar que la visita pide hablar: ${errorMessage(error)}`,
      );
      if (attempt !== null) {
        await this.releaseResidentRequest(session, attempt);
      }
      return false;
    }
  }

  /**
   * Respuesta de la sesión: la del claim de la visita (`respondedAt` +
   * estado) cuando existe, que es la fuente de verdad; si no, la informativa
   * de la sesión.
   */
  private effectiveResidentResponse(
    session: ConciergeSession,
  ): ResidentResponse {
    const visit = session.createdVisit;
    if (visit?.respondedAt) {
      return visit.status === VisitStatus.DENIED ? 'denied' : 'approved';
    }
    return session.residentResponse;
  }

  private async canReadSession(
    session: ConciergeSession,
    actor: ConciergeActor,
  ): Promise<boolean> {
    if (actor.kind === 'device') {
      return this.isOwningDevice(session, actor);
    }
    return (
      this.isConciergeManager(session, actor) ||
      (await this.isActiveNotifiedResident(session, actor.userId))
    );
  }

  /**
   * ¿El dispositivo es el dueño de la sesión? (Fase 4 · P4.) Es el hub que la
   * inició (`session.hubId`) Y sigue en el condominio de la sesión: un hub
   * movido de condominio no opera sobre sus sesiones viejas, y otro hub o
   * kiosko del mismo condominio tampoco.
   */
  private isOwningDevice(
    session: ConciergeSession,
    device: DeviceConciergeActor,
  ): boolean {
    if (
      session.hubId === null ||
      session.hubId !== device.hubId ||
      session.organizationId !== device.organizationId
    ) {
      return false;
    }
    // Virtual kiosk: every phone shares the `hubId`, so the owner is the
    // visitor session. A visitor never operates a device session, a device
    // never a visitor session, and a visitor never another visitor's.
    const sessionVisitorId = session.visitorId ?? null;
    const actorVisitorId = device.visitorId ?? null;
    if (session.source === VIRTUAL_KIOSK_SESSION_SOURCE && !sessionVisitorId) {
      return false;
    }
    return sessionVisitorId === actorVisitorId;
  }

  /**
   * Calls a condominium received through the virtual kiosk since `since`.
   * Only calls whose voice was ESTABLISHED (`voiceEstablishedAt`): a request
   * that failed before reaching the provider (bad offer, upstream error,
   * client gone) must not use up the cap of the whole condominium. Counted in
   * the database so the daily cap survives restarts.
   */
  async countVirtualCallsSince(
    organizationId: string,
    since: Date,
  ): Promise<number> {
    return this.sessionRepository.count({
      where: {
        organizationId,
        source: VIRTUAL_KIOSK_SESSION_SOURCE,
        voiceEstablishedAt: Not(IsNull()),
        createdAt: MoreThanOrEqual(since),
      },
    });
  }

  /**
   * Marks the voice of a call as established (see `voiceEstablishedAt`): from
   * here on it counts for the virtual kiosk caps.
   */
  async markVoiceEstablished(sessionId: string): Promise<void> {
    await this.sessionRepository.update(
      { sessionId },
      { voiceEstablishedAt: new Date() },
    );
  }

  /**
   * ESTABLISHED virtual kiosk calls pinned to one house (family) since
   * `since`, optionally leaving out one session (the call that is asking).
   */
  async countVirtualCallsToFamilySince(
    organizationId: string,
    familyId: string,
    since: Date,
    excludeSessionId?: string,
  ): Promise<number> {
    return this.sessionRepository.count({
      where: {
        organizationId,
        source: VIRTUAL_KIOSK_SESSION_SOURCE,
        targetFamilyId: familyId,
        voiceEstablishedAt: Not(IsNull()),
        createdAt: MoreThanOrEqual(since),
        ...(excludeSessionId ? { sessionId: Not(excludeSessionId) } : {}),
      },
    });
  }

  /**
   * Virtual kiosk only: may this call notify these residents? They must all
   * belong to ONE family, and it must be the house the call is pinned to. A
   * call created for an ambiguous house number is pinned here, on its first
   * notice, to one of the houses that matched that number
   * (`targetFamilyCandidates`) and after checking the per-house cap. This is what keeps a caller from
   * reaching another house by talking the agent into it, whatever the model
   * does.
   *
   * @returns `true` if the notice must NOT go out.
   */
  private async isVirtualHouseBlocked(
    session: ConciergeSession,
    residents: readonly User[],
    organizationId: string,
  ): Promise<boolean> {
    const familyIds = new Set(
      residents.map((resident) => resident.family?.id ?? null),
    );
    const [familyId] = [...familyIds];
    if (familyIds.size !== 1 || !familyId) {
      this.logger.warn(
        `Sesión ${session.sessionId}: aviso por la vía virtual a residentes de más de una casa; no se envía`,
      );
      return true;
    }
    if (session.targetFamilyId) {
      if (session.targetFamilyId !== familyId) {
        this.logger.warn(
          `Sesión ${session.sessionId}: aviso por la vía virtual a una casa distinta de la marcada; no se envía`,
        );
        return true;
      }
      return false;
    }
    // Created with an ambiguous house number: only one of the houses that
    // matched that number, never any other house of the condominium.
    if (!(session.targetFamilyCandidates ?? []).includes(familyId)) {
      this.logger.warn(
        `Sesión ${session.sessionId}: aviso por la vía virtual a una casa que no estaba entre las candidatas del número marcado; no se envía`,
      );
      return true;
    }
    const calls = await this.countVirtualCallsToFamilySince(
      organizationId,
      familyId,
      new Date(Date.now() - VIRTUAL_CALL_HOUSE_WINDOW_MS),
      session.sessionId,
    );
    if (calls >= VIRTUAL_CALL_MAX_PER_HOUSE) {
      this.logger.warn(
        `Sesión ${session.sessionId}: tope de llamadas a la casa por la vía virtual alcanzado; no se envía el aviso`,
      );
      return true;
    }
    session.targetFamilyId = familyId;
    await this.sessionRepository.update(
      { id: session.id },
      { targetFamilyId: familyId },
    );
    return false;
  }

  /**
   * Sesión sobre la que actúa un dispositivo en `/concierge/session/:id/*`
   * (`execute-tool`, `end`). Solo el dispositivo dueño (ver
   * `isOwningDevice`); si no → 403. El camino humano sigue en
   * `findSessionForTenant`.
   */
  async findSessionForDevice(
    sessionId: string,
    device: DeviceConciergeActor,
  ): Promise<ConciergeSession> {
    const session = await this.findSessionById(sessionId);
    if (!this.isOwningDevice(session, device)) {
      this.logger.warn(
        `Dispositivo ${device.hubId} intentó operar la sesión ${sessionId}, que no le pertenece`,
      );
      throw new ForbiddenException(
        `La sesión "${sessionId}" no pertenece a este dispositivo`,
      );
    }
    return session;
  }

  /** ¿El usuario está entre los residentes notificados de la sesión? */
  private isNotifiedResident(
    session: ConciergeSession,
    userId: string,
  ): boolean {
    return (session.residentsNotified ?? []).some(
      (resident) => resident.id === userId,
    );
  }

  /**
   * Residente notificado que SIGUE siendo miembro activo del condominio de la
   * sesión (Fase 4 · P5, D11): `residentsNotified` es una foto del momento de
   * la notificación; si después lo sacaron del condominio o deshabilitaron su
   * cuenta, ya no responde ni consulta. Sin condominio en la sesión, nunca.
   */
  private async isActiveNotifiedResident(
    session: ConciergeSession,
    userId: string,
  ): Promise<boolean> {
    if (!this.isNotifiedResident(session, userId) || !session.organizationId) {
      return false;
    }
    return this.usersService.isActiveMemberOfOrganization(
      userId,
      session.organizationId,
    );
  }

  /**
   * ¿El usuario gestiona la conserjería del condominio de la sesión?
   * (`digital-concierge.manage` y mismo condominio, o super-admin.)
   */
  private isConciergeManager(
    session: ConciergeSession,
    actor: HumanConciergeActor,
  ): boolean {
    if (!actor.scopes.includes(CONCIERGE_MANAGE_PERMISSION)) {
      return false;
    }
    return (
      actor.isSuperAdmin ||
      (session.organizationId !== null &&
        session.organizationId === actor.tenantId)
    );
  }

  /**
   * `visitor:response:<sessionId>` SOLO al dispositivo dueño de la sesión
   * (Fase 4 · P4, D7): sin caída al condominio, que filtraría la respuesta a
   * otros hubs o kioskos. Si no está conectado, el kiosko se respalda con el
   * polling de `/status`.
   */
  private emitResidentResponse(
    session: ConciergeSession,
    approved: boolean,
    visitId: string,
    entryRegistered: boolean,
  ): void {
    let delivered = false;
    try {
      delivered = this.eventRouter.sendVisitorResponse(session, {
        approved,
        entryRegistered,
        residentResponse: session.residentResponse,
        visitId,
        // Qué acceso se abre (o se debía abrir): la pantalla dice "la puerta"
        // o "el portón". Solo con aprobación.
        ...(approved ? { access: this.requestAccess(session) } : {}),
        timestamp: new Date(),
      });
    } catch (error) {
      // Best-effort: el kiosko se respalda con el polling de /status.
      this.logger.error(
        `No se pudo emitir visitor:response de la sesión ${session.sessionId}: ${errorMessage(error)}`,
      );
    }
    this.logger.log(
      `Respuesta del residente ${delivered ? 'enviada' : 'NO entregada'} al dispositivo de la sesión ${session.sessionId} (aprobada=${approved}, ingreso=${entryRegistered})`,
    );
  }

  /** Acceso que abre la solicitud de la sesión (portón o puerta peatonal). */
  private requestAccess(session: ConciergeSession): DoorAccessType {
    return accessForVisitType(session.createdVisit?.type);
  }

  /**
   * `hub:door_open` SOLO si esta respuesta registró el ingreso (ver docstring
   * de `respondToVisitor`): ni sin check-in, ni dos veces para el mismo
   * ingreso. Fase 4 · P4 (D7): `sendDoorOpen` entrega solo a hubs físicos (el
   * de la sesión o, si no, los del condominio), nunca a un kiosko.
   *
   * @returns `true` si al menos un hub físico recibió la orden.
   */
  private emitDoorOpen(session: ConciergeSession, visitId: string): boolean {
    // El tipo de la SOLICITUD que se aprobó (`conciergeVisitType` al crearla):
    // portón si viene en vehículo, puerta peatonal si no.
    const type = accessForVisitType(session.createdVisit?.type);
    this.logger.log(
      `Emitiendo comando de apertura al hub (${type}) para la visita ${visitId}`,
    );
    try {
      const commandId = randomUUID();
      const modules = this.hubGateway.sendDoorOpen(session, {
        type,
        visitId,
        commandId,
      });
      // Auditoría best-effort de la apertura física (no la retrasa ni la impide).
      this.doorOpenAuditor.record({
        source: 'concierge_response',
        accessType: type,
        organizationId: session.organizationId,
        modules,
        commandId,
        hubId: session.hubId,
        sessionId: session.sessionId,
        visitId,
      });
      return modules > 0;
    } catch (error) {
      // Sin apertura confirmada: el caller lo trata como "sin hub físico"
      // (`entryRegistered=false` y alerta a conserjería).
      this.logger.error(
        `No se pudo emitir la orden de apertura de la visita ${visitId}: ${errorMessage(error)}`,
      );
      return false;
    }
  }

  /**
   * Respuesta ya persistida en la sesión por otra request (Fase 4 · P4.B,
   * cyber B3), o `null` si sigue sin resolver o no se pudo leer (en ese caso
   * el camino recuperado sigue como antes: fail-closed, sin apertura).
   */
  private async persistedResolution(
    sessionId: string,
  ): Promise<Pick<
    ConciergeSession,
    'residentResponse' | 'entryRegistered'
  > | null> {
    try {
      const current = await this.findSessionById(sessionId);
      const resolved =
        current.residentResponse === 'approved' ||
        current.residentResponse === 'denied';
      return resolved
        ? {
            residentResponse: current.residentResponse,
            entryRegistered: current.entryRegistered ?? null,
          }
        : null;
    } catch (error) {
      this.logger.warn(
        `No se pudo releer la sesión ${sessionId} para verificar si ya estaba resuelta: ${errorMessage(error)}`,
      );
      return null;
    }
  }

  /**
   * Guarda la respuesta del residente y su acceso efectivo
   * (`entryRegistered`, Fase 4 · P4) en la sesión (QA N4), después de decidir
   * la apertura. Best-effort: el claim de la visita es la fuente de verdad de
   * la respuesta y la apertura ya salió, así que un fallo acá solo se
   * registra. Escribe SOLO esas columnas: un `save()` de la sesión completa
   * podría pisar un cierre concurrente (p. ej. el hub termina la sesión al
   * recibir la respuesta).
   *
   * Fase 4 · P4.B (cyber B3): `UPDATE ... WHERE "entryRegistered" IS NULL`.
   * Un `true` ya persistido (la apertura efectiva) nunca se pisa; un `true`
   * sí corrige un `false` que escribió antes el camino recuperado de una
   * respuesta paralela.
   */
  private async persistResidentResponse(
    session: ConciergeSession,
    visitId: string,
  ): Promise<void> {
    try {
      await this.sessionRepository.update(
        {
          id: session.id,
          // Solo si la solicitud respondida sigue siendo la vigente: la
          // respuesta de la ronda 1 nunca pisa el estado de la ronda 2.
          createdVisit: { id: visitId },
          entryRegistered:
            session.entryRegistered === true
              ? Or(IsNull(), Equal(false))
              : IsNull(),
        },
        {
          residentResponse: session.residentResponse,
          entryRegistered: session.entryRegistered,
        },
      );
    } catch (error) {
      this.logger.warn(
        `No se pudo guardar la respuesta del residente en la sesión ${session.sessionId}: ${errorMessage(error)}`,
      );
    }
  }

  /**
   * SMS con el QR de la visita aprobada, sin bloquear la respuesta (QA N2).
   * Usa los datos de la SOLICITUD aprobada (seguridad M2), no los de la
   * sesión, que el agente puede seguir editando: el QR es una credencial de
   * acceso y no debe ir a un teléfono distinto del que vio el residente.
   *
   * Corrección P7 (cyber B6): solo con `VISITOR_QR_SMS_ENABLED=true` (ver
   * `SmsService`). Apagado no se genera el QR ni se registra nada del
   * teléfono.
   */
  private sendAccessQRInBackground(visit: Visit): void {
    if (!this.smsService.isEnabled()) {
      this.logger.debug(
        `Visita ${visit.id}: envío del QR por SMS desactivado (VISITOR_QR_SMS_ENABLED)`,
      );
      return;
    }
    // El conserje ya no pide el teléfono: el envío del QR por esta vía queda
    // inerte (una visita creada a mano con teléfono sí lo conserva).
    if (!visit.visitorPhone) {
      this.logger.debug(
        `Visita ${visit.id}: sin teléfono del visitante, no se envía el QR`,
      );
      return;
    }
    if (!visit.qrCode) {
      this.logger.warn(
        `Visita ${visit.id} aprobada sin código QR: no se envía el SMS`,
      );
      return;
    }
    void this.sendQRToVisitor(
      visit.id,
      visit.qrCode,
      visit.visitorName,
      visit.visitorPhone,
      visit.shortCode,
      visit.organizationId,
    ).catch((error: unknown) => {
      this.logger.warn(
        `No se pudo enviar por SMS el QR de la visita ${visit.id}: ${errorMessage(error)}`,
      );
    });
  }

  /**
   * Resuelve el aviso "Llaman del citófono" (`intercom.call`) de la solicitud
   * de esta sesión para TODOS los residentes notificados: el primero que
   * responde gana y el resto lo ve resuelto, con quién y cuándo (antes cada
   * residente seguía viéndolo pendiente, y si ya lo había abierto la campana no
   * se encontraba y quedaba "requiere acción"). El vínculo es la visita que se
   * responde (`session.createdVisit`), no una búsqueda en las bandejas.
   * Best-effort: `resolveByRef` no lanza.
   */
  private async resolveRequestNotifications(
    session: ConciergeSession,
    resolution: 'approved' | 'rejected' | 'expired' | 'cancelled',
    resolvedById?: string,
  ): Promise<void> {
    const requestId = session.createdVisit?.id;
    if (!requestId) {
      return;
    }
    await this.notificationsService.resolveByRef(
      { type: 'concierge-request', id: requestId },
      { resolution, resolvedById: resolvedById ?? null },
    );
  }

  /**
   * Check-in de una visita recién aprobada (ver docstring de
   * `respondToVisitor`). Nunca lanza: la aprobación ya está confirmada. Si
   * falla, el caller alerta a los conserjes DESPUÉS de avisar al hub.
   */
  private async registerApprovedEntry(
    visitId: string,
    visitScope: TenantScopeOptions,
  ): Promise<ApprovedEntryOutcome> {
    try {
      await this.visitsService.checkIn(visitId, visitScope);
      this.logger.log(`Visita ${visitId} con check-in registrado (ACTIVE)`);
      return 'registered';
    } catch (error) {
      if (error instanceof VisitEntryAlreadyRegisteredException) {
        this.logger.warn(
          `Visita ${visitId}: la entrada ya estaba registrada por otra vía; no se repite la apertura`,
        );
        return 'already_registered';
      }
      this.logger.error(
        `Visita ${visitId} aprobada, pero no se pudo registrar la entrada: ${errorMessage(error)}`,
      );
      return 'failed';
    }
  }

  /**
   * Alerta (best-effort) a los conserjes del condominio de la sesión: la
   * visita se aprobó, pero el ingreso no quedó registrado o la orden de
   * apertura no llegó a ningún hub físico. Sin condominio no se notifica a
   * nadie (mismo fail-closed que las detecciones).
   */
  private async alertConserjes(
    session: ConciergeSession,
    visitId: string,
    alert: ConserjeAlert,
  ): Promise<void> {
    if (!session.organizationId) {
      this.logger.warn(
        `Sesión ${session.sessionId} sin condominio: no se alerta a conserjes por la visita ${visitId}`,
      );
      return;
    }
    try {
      // Portería necesita saber a qué casa va el visitante (solo dentro de Vigilia).
      const unit = await findUnitIdentifierOfUsers(
        this.sessionRepository.manager,
        (session.residentsNotified ?? []).map((resident) => resident.id),
      ).catch(() => null);
      await this.notificationsService.notify({
        eventKey: 'gate.not-opened',
        recipients: { organizationId: session.organizationId },
        title: alert.title,
        message: unit ? `${alert.message} Unidad ${unit}.` : alert.message,
        data: {
          visitId,
          sessionId: session.sessionId,
          ...(unit ? { unitIdentifier: unit } : {}),
        },
      });
    } catch (error) {
      this.logger.warn(
        `No se pudo alertar a los conserjes por la visita ${visitId}: ${errorMessage(error)}`,
      );
    }
  }

  private responseMessage(
    approved: boolean,
    entryRegistered: boolean,
    entryOutcome: ApprovedEntryOutcome | null,
  ): string {
    if (!approved) {
      return 'Visita rechazada exitosamente';
    }
    if (entryRegistered) {
      return 'Visita aprobada exitosamente';
    }
    if (entryOutcome === 'failed') {
      return 'Visita aprobada, pero no se pudo registrar el ingreso: el conserje debe abrir manualmente';
    }
    return 'Visita aprobada, pero el acceso no se abrió automáticamente: se avisó a conserjería';
  }

  /** Scope de tenant de una sesión del citófono (resource-derived). */
  private sessionTenantScope(session: ConciergeSession): TenantScope {
    return { tenantId: session.organizationId, isSuperAdmin: false };
  }

  /**
   * Expira la solicitud AWAITING_APPROVAL de una sesión que terminó sin
   * respuesta (QA B4). Best-effort: si falla, el TTL del cron la expira
   * igual (`ExpirationService.expireAwaitingApprovalVisits`).
   */
  private async expireAwaitingRequest(
    session: ConciergeSession,
    reason: string,
  ): Promise<void> {
    const visit = session.createdVisit;
    if (visit?.status !== VisitStatus.AWAITING_APPROVAL) {
      return;
    }
    try {
      const expired = await this.visitsService.expireRequest(
        visit.id,
        this.sessionTenantScope(session),
      );
      if (expired) {
        this.logger.log(
          `Solicitud ${visit.id} expirada por ${reason} sin respuesta del residente`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `No se pudo expirar la solicitud ${visit.id} (${reason}): ${errorMessage(error)}`,
      );
    }
  }

  // ========== HERRAMIENTAS ==========
  //
  // Fase 1, Bloque A2b (docs/modulos/agente-cerebro.md §5/§7/§10.2 paso 4):
  // estos métodos eran `private`, invocados solo desde el `switch` de
  // `executeTool` (ya eliminado). Ahora son `public` porque los adaptadores
  // `VigiliaTool` en `agent/tools/*.tool.ts` los invocan directamente — la
  // lógica de negocio NO se reescribe, solo cambia quién la llama (el
  // `ToolDispatcherService`, vía el adaptador, en vez del switch). Ver
  // `findSessionForTenant` más abajo para cómo el adaptador resuelve la
  // `ConciergeSession` de forma tenant-aware antes de llamar a cualquiera de
  // estos métodos.

  /**
   * Guarda datos del visitante en la sesión.
   *
   * Cierre de brecha Fase 1 → Fase 2: el frontend adelgazado dejó de validar
   * y formatear RUT/teléfono/patente antes de mandarlos — este método ahora
   * es la ÚNICA línea de defensa (dominio, no UI) para esos tres campos, vía
   * `common/utils/chilean-format.util.ts`.
   *
   * Diseño "fail-soft" a propósito: un dato inválido NUNCA lanza una
   * excepción (esto es una llamada telefónica en curso, no un formulario) —
   * simplemente no se persiste ese campo, y el resultado devuelve
   * `ok: false` + `campo`/`mensaje` para que la tool `guardar_datos_visitante`
   * se lo entregue al modelo (Sofía), que le pide al visitante que repita el
   * dato (ver `agent/prompts/sofia.prompt.ts`, pasos 2b/2c). Si llegan
   * varios campos en la misma llamada y más de uno es inválido, se reporta
   * el primero (rut > patente) — el flujo normal de Sofía llama
   * esta tool con un campo a la vez, así que en la práctica siempre hay como
   * máximo uno.
   */
  async saveVisitorData(
    session: ConciergeSession,
    data: SaveVisitorDataInput,
  ): Promise<SaveVisitorDataResult> {
    // No se loguea `data` — contiene PII del visitante en claro (nombre,
    // rut, patente) y `main.ts` no fija `logLevels`, así que
    // `debug` corre también en producción (hallazgo de limpieza post-
    // auditoría, MENOR 1). `auditToolCall` (tool-audit.util.ts) sigue siendo
    // la auditoría intencional que SÍ persiste estos campos en
    // `system_logs` — esto es solo el log de diagnóstico, no se toca esa vía.
    this.logger.debug('Saving visitor data...');

    let campoInvalido: SaveVisitorDataField | undefined;
    let mensajeInvalido: string | undefined;
    // Fase 4 · P4.B: solo las columnas que esta llamada escribe (ver el
    // `update` de abajo).
    const patch: VisitorDataPatch = {};

    if (data.nombre) {
      session.visitorName = data.nombre;
      patch.visitorName = session.visitorName;
    }

    if (data.rut) {
      // El RUT llega tal como lo transcribió la voz ("... guion cero", "ka",
      // cantidades en palabras): se lleva a CUERPO-DV antes de validar.
      const rutInput = normalizeSpokenRut(data.rut);
      if (looksLikeRut(rutInput)) {
        if (isValidRut(rutInput)) {
          session.visitorRut = formatRut(rutInput);
          patch.visitorRut = session.visitorRut;
        } else {
          campoInvalido = 'rut';
          mensajeInvalido = `El RUT que se entendió es ${describeUnderstoodRut(rutInput)} y su dígito verificador no coincide: seguramente se oyó mal un dígito. Léeselo al visitante tal cual y pídele que lo repita despacio, dígito por dígito.`;
        }
      } else if (isValidPassport(rutInput)) {
        // Misma forma con la que se validó (`isValidPassport` quita los
        // espacios): un pasaporte dictado "A B 1 2 3 ..." se guarda sin ellos
        // y cabe siempre en la columna (varchar 32; un pasaporte válido tiene
        // como máximo 12 caracteres).
        session.visitorRut = rutInput.replace(/\s/g, '').toUpperCase();
        patch.visitorRut = session.visitorRut;
      } else {
        campoInvalido = 'rut';
        mensajeInvalido = `"${data.rut}" no parece un RUT ni un pasaporte válido. Pídele al visitante que repita su RUT despacio, dígito por dígito.`;
      }
    }

    // "¿Vienes en vehículo?" decide qué se abre al aprobar
    // (`conciergeVisitType`). Un "no" corrige un vehículo dicho antes: borra
    // también la patente, para que la solicitud quede peatonal.
    if (data.vieneEnVehiculo === true) {
      session.arrivesByVehicle = true;
      patch.arrivesByVehicle = true;
    } else if (data.vieneEnVehiculo === false) {
      session.arrivesByVehicle = false;
      session.vehiclePlate = null;
      patch.arrivesByVehicle = false;
      patch.vehiclePlate = null;
    }

    if (data.patente) {
      // Dar una patente (aunque se rechace por formato) es decir que viene en
      // vehículo: la solicitud abre el portón aunque la patente no se guarde.
      session.arrivesByVehicle = true;
      patch.arrivesByVehicle = true;
      const normalizedPlate = normalizeChileanPlate(data.patente);
      if (isValidChileanPlate(normalizedPlate)) {
        session.vehiclePlate = normalizedPlate;
        patch.vehiclePlate = normalizedPlate;
      } else if (!campoInvalido) {
        campoInvalido = 'patente';
        mensajeInvalido = `La patente "${data.patente}" no tiene un formato chileno válido.`;
      }
    }

    if (data.motivo) {
      session.visitReason = data.motivo;
      patch.visitReason = data.motivo;
    }
    if (data.casa) {
      session.destinationHouse = data.casa;
      patch.destinationHouse = data.casa;
    }

    // Fase 4 · P4.B: `update` de las columnas escritas, no un `save()` de la
    // sesión completa: ese pisaría `residentResponse`/`entryRegistered` (u
    // otro cierre) escritos en paralelo por `respondToVisitor`/`endSession`.
    if (Object.keys(patch).length > 0) {
      await this.sessionRepository.update({ id: session.id }, patch);
    }

    return {
      message: campoInvalido
        ? 'Uno de los datos entregados no es válido, no se guardó ese campo'
        : 'Datos guardados correctamente',
      saved: {
        nombre: session.visitorName,
        rut: session.visitorRut,
        patente: session.vehiclePlate,
        vieneEnVehiculo: session.arrivesByVehicle ?? null,
        motivo: session.visitReason,
        casa: session.destinationHouse,
      },
      ok: !campoInvalido,
      ...(campoInvalido
        ? { campo: campoInvalido, mensaje: mensajeInvalido }
        : {}),
    };
  }

  /**
   * Notifica a TODOS los residentes de la familia sobre la visita y crea la
   * visita como SOLICITUD (`AWAITING_APPROVAL`, Fase 4 · P3): no es válida
   * para QR ni LPR, no tiene `Vehicle` y expira por TTL si nadie responde.
   * Solo `respondToVisitor` la aprueba o rechaza.
   *
   * Fix M1 (Fase 1, Bloque A2b — docs/modulos/agente-cerebro.md §6/§11):
   * antes, `usersService.findOne(id)` cargaba CUALQUIER usuario por id, sin
   * verificar que perteneciera al condominio de la sesión — un id de OTRO
   * condominio (adivinado, filtrado desde otra sesión, o inyectado por un
   * modelo comprometido) se notificaba/asignaba como host igual. Ahora se
   * exige que `user.family.organizationId` coincida con el condominio de la
   * sesión ANTES de aceptarlo como destinatario válido; un id que no matchea
   * se descarta igual que un id inexistente (mismo log + mismo comportamiento
   * observable para el modelo).
   *
   * Fase 4 · P3 (seguridad ALTO, bypass por contexto nulo): la visita se crea
   * con el condominio EXPLÍCITO de la sesión (`CreateVisitOptions`), nunca
   * derivado de un contexto nulo. Una sesión sin condominio, o de un
   * condominio distinto al del contexto autorizado, no crea nada. La visita
   * vale `VISIT_CONCIERGE_VALIDITY_HOURS` desde la solicitud (QA N1).
   */
  async notifyResident(
    session: ConciergeSession,
    params: { residentes_ids: string[] },
    tenantScope: TenantScope,
  ) {
    this.logger.debug(
      `Notifying ${params.residentes_ids?.length ?? 0} resident(s) for session ${session.sessionId}`,
    );

    // Seguridad M2: con una solicitud ya esperando al residente, NO se crea
    // otra ni se sobrescribe `session.createdVisit` (la respuesta del
    // residente resolvería una visita distinta de la que vio). El agente debe
    // reenviar la notificación de la solicitud existente.
    if (session.createdVisit?.status === VisitStatus.AWAITING_APPROVAL) {
      this.logger.warn(
        `Sesión ${session.sessionId}: ya hay una solicitud en espera (visita ${session.createdVisit.id}); no se crea otra`,
      );
      return {
        notificado: false,
        mensaje: REQUEST_ALREADY_AWAITING_MESSAGE,
      };
    }
    // Una aprobación es final (abrir dos veces no es una opción) y una
    // solicitud ya enviada solo admite la extra por `reenviar_notificacion`.
    if (this.effectiveResidentResponse(session) === 'approved') {
      return { notificado: false, mensaje: REQUEST_ALREADY_APPROVED_MESSAGE };
    }
    if ((session.residentRequestCount ?? 0) >= 1) {
      this.logger.warn(
        `Sesión ${session.sessionId}: notificar_residente con la solicitud ya enviada (${session.residentRequestCount ?? 0}); se rechaza`,
      );
      return { notificado: false, mensaje: REQUEST_ALREADY_SENT_MESSAGE };
    }

    const organizationId = this.requestOrganizationId(session, tenantScope);
    if (!organizationId) {
      return {
        notificado: false,
        mensaje:
          'Esta llamada no está asociada a un condominio: no se puede notificar ni crear la solicitud de visita.',
      };
    }

    let reservedAttempt: number | null = null;
    try {
      // Validar que hay al menos un residente
      if (!params.residentes_ids || params.residentes_ids.length === 0) {
        throw new BadRequestException('No se proporcionaron IDs de residentes');
      }

      // Obtener todos los residentes, ignorando los que no se encuentren (ej.
      // usuarios eliminados) o no pertenezcan al condominio de esta sesión
      // (fix M1, ver docstring del método).
      const validResidents = await this.loadValidResidents(
        params.residentes_ids,
        organizationId,
      );

      if (validResidents.length === 0) {
        throw new NotFoundException(
          'No se encontraron residentes válidos para notificar',
        );
      }

      // Virtual kiosk: only the house this call is pinned to (and under its cap).
      if (
        session.source === VIRTUAL_KIOSK_SESSION_SOURCE &&
        (await this.isVirtualHouseBlocked(
          session,
          validResidents,
          organizationId,
        ))
      ) {
        return {
          notificado: false,
          mensaje: VIRTUAL_HOUSE_BLOCKED_TOOL_MESSAGE,
        };
      }

      // Crear la visita como solicitud pendiente de aprobación
      // Validar datos requeridos
      if (!session.visitorName || !session.destinationHouse) {
        throw new BadRequestException(
          'Faltan datos requeridos del visitante (nombre, casa)',
        );
      }

      // Cupo de solicitudes de la llamada (la original): se reserva antes de
      // crear nada y se devuelve si la creación falla.
      reservedAttempt = await this.reserveResidentRequest(session);
      if (reservedAttempt === null) {
        return { notificado: false, mensaje: REQUEST_ALREADY_SENT_MESSAGE };
      }

      // IMPORTANTE: Usar el primer residente solo como PLACEHOLDER temporal
      // El host definitivo se asignará cuando algún residente apruebe la visita
      const temporaryHost = validResidents[0];
      const visit = await this.createAwaitingRequest(
        session,
        validResidents,
        temporaryHost.id,
        organizationId,
      );
      // La solicitud ya existe: el cupo queda usado aunque falle el aviso.
      reservedAttempt = null;

      // Aviso que PIDE RESPUESTA a TODOS los residentes elegidos, con los
      // datos de la SOLICITUD (lo que el residente aprueba), no de la sesión.
      const notifications = await this.sendIntercomCall(
        organizationId,
        validResidents.map((resident) => resident.id),
        session.sessionId,
        visit,
        session.source,
        'original',
      );

      this.logger.log(
        `📬 ${notifications} avisos creados para los residentes de la familia`,
      );

      return {
        notificado: true,
        residentes_notificados: validResidents.map((r) => r.name),
        cantidad_notificados: validResidents.length,
        visita_creada: true,
        visita_id: visit.id,
        mensaje: `Notificación enviada a ${validResidents.length} residente(s) y solicitud de visita creada, pendiente de aprobación del residente. Esperando respuesta...`,
      };
    } catch (error) {
      this.logger.error(`Error notifying resident: ${errorMessage(error)}`);
      if (reservedAttempt !== null) {
        await this.releaseResidentRequest(session, reservedAttempt);
      }
      return {
        notificado: false,
        mensaje:
          'Error al enviar la notificación. Por favor intente nuevamente.',
      };
    }
  }

  /**
   * Residentes por id que siguen existiendo y pertenecen al condominio de la
   * solicitud (fix M1); los demás se ignoran.
   */
  private async loadValidResidents(
    ids: readonly string[],
    organizationId: string,
  ): Promise<User[]> {
    const validResidents: User[] = [];
    for (const id of ids) {
      try {
        const user = await this.usersService.findOne(id);
        if (!user) {
          continue;
        }

        const userOrganizationId = user.family?.organizationId ?? null;
        if (userOrganizationId !== organizationId) {
          this.logger.warn(
            `Fix M1: residente ${id} pertenece a otro condominio (organizationId=${userOrganizationId ?? 'null'}, esperado=${organizationId}) — se ignora.`,
          );
          continue;
        }

        validResidents.push(user);
      } catch (error) {
        this.logger.warn(
          `No se pudo cargar el residente con ID ${id}: ${errorMessage(error)}`,
        );
      }
    }
    return validResidents;
  }

  /**
   * Crea la solicitud (visita AWAITING_APPROVAL) con los datos de la sesión y
   * la deja como la vigente de la sesión, con la respuesta en `pending`. La
   * patente queda como `requestedPlate`: el Vehicle recién se crea al
   * aprobar. El tipo decide qué se abre al aprobar (`conciergeVisitType`):
   * vehicular si dijo que viene en vehículo, aunque su patente se haya
   * rechazado por formato. La usan la solicitud original y la insistencia:
   * la segunda aprobación abre exactamente igual que la primera.
   */
  private async createAwaitingRequest(
    session: ConciergeSession,
    residents: readonly User[],
    temporaryHostId: string,
    organizationId: string,
    insisted = false,
  ): Promise<Visit> {
    if (!session.visitorName || !session.destinationHouse) {
      throw new BadRequestException(
        'Faltan datos requeridos del visitante (nombre, casa)',
      );
    }
    // Guardar residentes notificados en la sesión
    session.residentsNotified = residents.map((r) => ({
      id: r.id,
      name: r.name,
    }));
    session.residentResponse = 'pending';
    // Una solicitud nueva en la misma sesión no hereda el acceso de la
    // anterior (si no, `/status` lo mostraría al aprobarse esta).
    session.entryRegistered = null;
    const temporaryHost = { id: temporaryHostId };
    const visitType = conciergeVisitType(session);

    const requestedAt = Date.now();
    const visit = await this.visitsService.create(
      {
        visitorName: session.visitorName,
        visitorRut: session.visitorRut ?? undefined,
        // El conserje ya no pide teléfono ni motivo: no se copia el teléfono
        // de la sesión (minimización) y el motivo solo existe si el
        // visitante lo contó por su cuenta (sin texto de relleno).
        vehiclePlate: session.vehiclePlate ?? undefined,
        reason: session.visitReason || undefined,
        type: visitType,
        hostId: temporaryHost.id, // Host temporal - se actualizará al aprobar
        // familyId se asigna automáticamente desde el anfitrión
        validFrom: new Date(requestedAt).toISOString(),
        // QA N1: ventana corta (VISIT_CONCIERGE_VALIDITY_HOURS, default 4 h).
        validUntil: new Date(
          requestedAt + this.requestValidityMs,
        ).toISOString(),
        maxUses: 1,
      },
      { initialStatus: VisitStatus.AWAITING_APPROVAL, organizationId },
    );

    // Guardar la visita creada en la sesión. Fase 4 · P4.B: `update` de
    // las columnas de la solicitud, no un `save()` de la sesión completa
    // (pisaría datos del visitante o un cierre escritos en paralelo).
    session.createdVisit = visit;
    await this.sessionRepository.update(
      { id: session.id },
      {
        residentsNotified: session.residentsNotified,
        residentResponse: session.residentResponse,
        entryRegistered: session.entryRegistered,
        createdVisit: { id: visit.id },
        residentRequestInsisted: insisted,
      },
    );
    session.residentRequestInsisted = insisted;

    this.logger.log(
      `Visita ${visit.id} creada en estado AWAITING_APPROVAL (host temporal ${temporaryHost.id})`,
    );
    return visit;
  }

  /** 1 = solicitud original; 2 = la extra (reenvío o insistencia) ya usada. */
  private requestAttempt(session: ConciergeSession): 1 | 2 {
    return session.residentRequestInsisted === true ? 2 : 1;
  }

  /**
   * Reserva una solicitud del cupo de la llamada con un compare-and-set sobre
   * el valor leído: dos reservas concurrentes no pasan las dos. Devuelve el
   * número de la solicitud (1 o 2), o `null` si no queda cupo o perdió la carrera.
   */
  private async reserveResidentRequest(
    session: ConciergeSession,
  ): Promise<number | null> {
    const current = session.residentRequestCount ?? 0;
    if (current >= MAX_RESIDENT_REQUESTS_PER_SESSION) {
      return null;
    }
    const result = await this.sessionRepository.update(
      { id: session.id, residentRequestCount: current },
      { residentRequestCount: current + 1 },
    );
    if ((result?.affected ?? 0) !== 1) {
      this.logger.warn(
        `Sesión ${session.sessionId}: no se pudo reservar la solicitud ${current + 1} (cupo usado en paralelo)`,
      );
      return null;
    }
    session.residentRequestCount = current + 1;
    return current + 1;
  }

  /** Devuelve al cupo una solicitud reservada que no llegó a enviarse (best-effort). */
  private async releaseResidentRequest(
    session: ConciergeSession,
    attempt: number,
  ): Promise<void> {
    try {
      await this.sessionRepository.update(
        { id: session.id, residentRequestCount: attempt },
        { residentRequestCount: attempt - 1 },
      );
      session.residentRequestCount = attempt - 1;
    } catch (error) {
      this.logger.warn(
        `Sesión ${session.sessionId}: no se pudo devolver la solicitud ${attempt} al cupo: ${errorMessage(error)}`,
      );
    }
  }

  /**
   * Condominio de la solicitud que crea `notifyResident`: el de la sesión del
   * citófono (lo estampa `startSession` desde el hub o la sesión humana).
   * `null` si la sesión no tiene condominio o si no coincide con el del
   * contexto autorizado (defensa en profundidad: `findSessionForTenant` ya lo
   * exige, salvo super-admin). Con `null` no se crea nada.
   */
  private requestOrganizationId(
    session: ConciergeSession,
    tenantScope: TenantScope,
  ): string | null {
    const organizationId = session.organizationId;
    if (!organizationId) {
      this.logger.warn(
        `Sesión ${session.sessionId} sin condominio: no se crea la solicitud de visita`,
      );
      return null;
    }
    if (!tenantScope.isSuperAdmin && tenantScope.tenantId !== organizationId) {
      this.logger.warn(
        `Sesión ${session.sessionId}: su condominio no coincide con el del contexto autorizado; no se crea la solicitud de visita`,
      );
      return null;
    }
    return organizationId;
  }

  /**
   * Crea el aviso "Llaman del citófono" (`intercom.call`, pide respuesta) a los
   * residentes indicados y devuelve cuántos avisos se crearon. Usa los datos
   * de la SOLICITUD (`requestedPlate` es la patente que `approve` asocia),
   * nunca los de la sesión, que el agente puede seguir editando (seguridad
   * M2). Sin RUT ni teléfono del visitante y con la patente enmascarada: el
   * detalle lo obtiene el residente por id al abrir el aviso.
   */
  private async sendIntercomCall(
    organizationId: string,
    residentIds: readonly string[],
    sessionId: string,
    request: Visit,
    source?: ConciergeSessionSource,
    kind: IntercomCallKind = 'original',
  ): Promise<number> {
    const visitorName = request.visitorName || 'Visitante';
    const plate = request.requestedPlate
      ? maskPlate(request.requestedPlate)
      : null;
    // Printed QR (visitor's phone): the resident must know the call does not
    // prove that the person is at the entrance.
    const virtual = source === VIRTUAL_KIOSK_SESSION_SOURCE;
    const plateNote = plate ? ` (patente ${plate})` : '';
    // Solo la solicitud posterior a un RECHAZO va marcada como insistencia
    // (con el mensaje de la visita, SOLO dentro de la app). Un recordatorio
    // de la misma solicitud sale con el texto normal y la clave original.
    const insist = kind === 'insist';
    const talk = kind === 'talk';
    const visitorMessage = insist ? cleanVisitorMessage(request.reason) : null;
    const baseMessage = virtual
      ? `${visitorName} llama desde el QR del acceso${plateNote}. ${VIRTUAL_INTERCOM_CALL_DISCLAIMER}`
      : `${visitorName} está esperando en la entrada${plateNote}.`;
    const created = await this.notificationsService.notify({
      eventKey: 'intercom.call',
      recipients: { organizationId, userIds: residentIds },
      title: insist
        ? INSIST_INTERCOM_CALL_TITLE
        : talk
          ? TALK_INTERCOM_CALL_TITLE
          : virtual
            ? VIRTUAL_INTERCOM_CALL_TITLE
            : 'Visitante en portería',
      message: insist
        ? `${visitorName} insiste en ingresar${plateNote}.${visitorMessage ? ` Mensaje: «${visitorMessage}».` : ''} Es la última solicitud de esta llamada.${virtual ? ` ${VIRTUAL_INTERCOM_CALL_DISCLAIMER}` : ''}`
        : talk
          ? `${visitorName} pide hablar contigo antes de que decidas${plateNote}. Puedes llamarle desde la solicitud.${virtual ? ` ${VIRTUAL_INTERCOM_CALL_DISCLAIMER}` : ''}`
          : baseMessage,
      // Con la app cerrada (pantalla bloqueada): solo el nombre que dio la
      // visita, si viene en vehículo y si insiste; nunca la patente, el RUT
      // ni el mensaje.
      pushCopy: buildIntercomCallPushCopy({
        visitorName: request.visitorName,
        vehicular: request.type === VisitType.VEHICULAR,
        virtual,
        insist,
        talk,
      }),
      data: {
        sessionId,
        visitId: request.id,
        visitor: { name: visitorName, ...(plate ? { plate } : {}) },
        ...(virtual ? { channel: VIRTUAL_KIOSK_SESSION_SOURCE } : {}),
        ...(insist
          ? { attempt: 2, ...(visitorMessage ? { visitorMessage } : {}) }
          : {}),
        ...(talk ? { visitorWantsToTalk: true } : {}),
      },
      routeParams: { sessionId },
      response: {
        expiresAt: intercomCallExpiresAt(
          request.createdAt,
          this.visitApprovalTtlMinutes,
        ),
        ref: { type: 'concierge-request', id: request.id },
      },
      // Mismo hecho = misma solicitud: un reenvío dentro de la ventana no
      // vuelve a sonar. El primer aviso no tiene antecedente, no se omite.
      dedupe: {
        // La segunda solicitud es otro hecho: no la tapa el aviso original.
        // "Wants to talk" is another fact too (own key, once per request).
        key: insist
          ? `intercom-call:${request.id}:2`
          : talk
            ? `intercom-call:${request.id}:talk`
            : `intercom-call:${request.id}`,
        windowSeconds: INTERCOM_RESEND_COOLDOWN_SECONDS,
      },
    });
    return created.length;
  }

  /**
   * La solicitud EXTRA al residente (la segunda y última de la llamada,
   * `MAX_RESIDENT_REQUESTS_PER_SESSION`), por la tool `reenviar_notificacion`:
   *  - con la solicitud aún esperando (sin respuesta): se reenvía la MISMA
   *    solicitud, marcada como insistencia;
   *  - tras un rechazo (insistencia) o con la solicitud vencida: se crea una
   *    solicitud NUEVA para los mismos residentes, con el mensaje que dejó la
   *    visita (`visitReason`, obligatorio tras un rechazo). Una respuesta
   *    tardía a la primera no la resuelve: `respondToVisitor` exige el
   *    `visitId` vigente (409).
   * Tras una aprobación no se vuelve a avisar. El cupo lo verifica el
   * servidor (compare-and-set sobre `residentRequestCount`): el prompt solo
   * lo describe. Usa los datos de la visita, no los de la sesión (seguridad M2).
   */
  async resendNotification(session: ConciergeSession) {
    this.logger.debug(
      `Resending notification for session: ${session.sessionId}`,
    );

    if (!session.residentsNotified || session.residentsNotified.length === 0) {
      return {
        reenviado: false,
        mensaje:
          'No hay residentes previos a quienes reenviar la notificación.',
      };
    }
    if (this.effectiveResidentResponse(session) === 'approved') {
      return { reenviado: false, mensaje: REQUEST_ALREADY_APPROVED_MESSAGE };
    }
    if (
      (session.residentRequestCount ?? 0) >= MAX_RESIDENT_REQUESTS_PER_SESSION
    ) {
      return { reenviado: false, mensaje: RESIDENT_REQUESTS_EXHAUSTED_MESSAGE };
    }

    const organizationId = session.organizationId;
    if (!organizationId) {
      return {
        reenviado: false,
        mensaje: 'Hubo un error al intentar reenviar la notificación.',
      };
    }
    const request = session.createdVisit;
    if (request?.status === VisitStatus.AWAITING_APPROVAL) {
      return this.resendAwaitingRequest(session, request, organizationId);
    }
    return this.insistWithNewRequest(session, organizationId);
  }

  /** Reenvío de la misma solicitud que sigue esperando (cuenta como la solicitud extra). */
  private async resendAwaitingRequest(
    session: ConciergeSession,
    request: Visit,
    organizationId: string,
  ) {
    let attempt: number | null = null;
    try {
      // `intercom.call` es urgente y salta "no molestar": el visitante (sin
      // cuenta) no puede hacer sonar a la familia sin tope. Los envíos
      // previos de esta solicitud incluyen el original (por eso `+ 1`).
      const sends = await this.notificationsService.countSendsByRef(
        { type: 'concierge-request', id: request.id },
        'intercom.call',
      );
      if (sends >= MAX_INTERCOM_RESENDS + 1) {
        return { reenviado: false, mensaje: RESEND_LIMIT_MESSAGE };
      }
      attempt = await this.reserveResidentRequest(session);
      if (attempt === null) {
        return {
          reenviado: false,
          mensaje: RESIDENT_REQUESTS_EXHAUSTED_MESSAGE,
        };
      }
      // Recordatorio de la MISMA solicitud: texto normal y clave de dedupe
      // original. Dentro del enfriamiento queda deduplicado (no crea aviso) y
      // la reserva vuelve al cupo; pasado, consume la única solicitud extra.
      const created = await this.sendIntercomCall(
        organizationId,
        (session.residentsNotified ?? []).map((resident) => resident.id),
        session.sessionId,
        request,
        session.source,
        'reminder',
      );
      if (created === 0) {
        await this.releaseResidentRequest(session, attempt);
        return { reenviado: false, mensaje: RESEND_COOLDOWN_MESSAGE };
      }

      this.logger.log(
        `📬 Solicitud ${attempt} reenviada a ${(session.residentsNotified ?? []).length} residentes (sesión ${session.sessionId})`,
      );

      return {
        reenviado: true,
        mensaje:
          'Notificación reenviada (es la última solicitud de esta llamada). Diles que vas a seguir esperando un momento.',
      };
    } catch (error) {
      this.logger.error(`Error resending notification: ${errorMessage(error)}`);
      if (attempt !== null) {
        await this.releaseResidentRequest(session, attempt);
      }
      return {
        reenviado: false,
        mensaje: 'Hubo un error al intentar reenviar la notificación.',
      };
    }
  }

  /**
   * Segunda solicitud NUEVA (insistencia tras un rechazo, o la primera ya
   * vencida), para los mismos residentes de la primera, revalidados contra el
   * condominio (fix M1).
   */
  private async insistWithNewRequest(
    session: ConciergeSession,
    organizationId: string,
  ) {
    const deniedBefore = this.effectiveResidentResponse(session) === 'denied';
    if (deniedBefore && cleanVisitorMessage(session.visitReason) === null) {
      return { reenviado: false, mensaje: INSIST_NEEDS_MESSAGE };
    }
    if (!session.visitorName || !session.destinationHouse) {
      return {
        reenviado: false,
        mensaje:
          'Faltan datos del visitante para volver a avisar al residente.',
      };
    }
    const residents = await this.loadValidResidents(
      (session.residentsNotified ?? []).map((resident) => resident.id),
      organizationId,
    );
    if (residents.length === 0) {
      return {
        reenviado: false,
        mensaje: 'No hay residentes válidos a quienes volver a avisar.',
      };
    }
    let attempt: number | null = await this.reserveResidentRequest(session);
    if (attempt === null) {
      return { reenviado: false, mensaje: RESIDENT_REQUESTS_EXHAUSTED_MESSAGE };
    }
    try {
      const visit = await this.createAwaitingRequest(
        session,
        residents,
        residents[0].id,
        organizationId,
        deniedBefore,
      );
      const used = attempt;
      attempt = null;
      await this.sendIntercomCall(
        organizationId,
        residents.map((resident) => resident.id),
        session.sessionId,
        visit,
        session.source,
        deniedBefore ? 'insist' : 'reminder',
      );
      this.logger.log(
        `📬 Solicitud ${used} (${deniedBefore ? 'insistencia tras rechazo' : 'nueva tras vencer'}) enviada: sesión ${session.sessionId}, visita ${visit.id}`,
      );
      return { reenviado: true, mensaje: INSIST_SENT_MESSAGE };
    } catch (error) {
      this.logger.error(
        `Error al volver a avisar al residente: ${errorMessage(error)}`,
      );
      if (attempt !== null) {
        await this.releaseResidentRequest(session, attempt);
      }
      return {
        reenviado: false,
        mensaje: 'Hubo un error al intentar volver a avisar al residente.',
      };
    }
  }

  /**
   * Contexto de la casa para el conserje de voz (Fase 4 · P6.M): solo las
   * visitas pre-aprobadas vigentes (`PENDING` dentro de su ventana). Ya no
   * hay "visitantes frecuentes" (perfilado) ni frases con autoridad ("pase
   * directo"): son datos, y nunca otorgan acceso. Corrección P7 (cyber B8):
   * solo la CANTIDAD, sin nombres (ver house-context.ts). Ante un error se
   * devuelve 0 (el flujo normal notifica al residente igual).
   */
  async getHouseContext(houseNumber: string): Promise<HouseContext> {
    try {
      const family = await this.familiesService.findByDepartment(houseNumber);
      if (!family) {
        return { ...EMPTY_HOUSE_CONTEXT };
      }

      // Sin sesión de usuario (ver comentario en respondToVisitor) — ya está
      // acotado a UNA familia resource-derived (familyId), que a su vez
      // pertenece a un único condominio, así que el bypass no reabre el leak
      // cross-tenant que motivó esta tarea. Solo PENDING (aprobada y sin uso):
      // una solicitud AWAITING_APPROVAL NO es pre-aprobada (Fase 4 · P3).
      const visits = await this.visitsService.findAll(
        { familyId: family.id, status: VisitStatus.PENDING },
        { skipTenantScope: true },
      );
      const now = new Date();
      const expected = visits.filter(
        (v) =>
          v.status === VisitStatus.PENDING &&
          new Date(v.validFrom) <= now &&
          new Date(v.validUntil) >= now,
      );

      return buildHouseContext(expected.length);
    } catch (e) {
      this.logger.warn(
        `Error al obtener contexto de casa ${houseNumber}: ${errorMessage(e)}`,
      );
      return { ...EMPTY_HOUSE_CONTEXT };
    }
  }

  // ========== HELPERS ==========

  async findSessionById(sessionId: string): Promise<ConciergeSession> {
    const session = await this.sessionRepository.findOne({
      where: { sessionId },
      relations: ['createdVisit'],
      // Borrado lógico: la sesión conserva su visita aunque se haya eliminado
      // del historial (sin esto `createdVisit` llegaría en `null`).
      withDeleted: true,
    });

    if (!session) {
      throw new NotFoundException(`Session not found: ${sessionId}`);
    }

    return session;
  }

  /**
   * Resuelve una `ConciergeSession` Y verifica que pertenezca al condominio
   * de `tenantScope` (Fase 1, Bloque A2b — docs/modulos/agente-cerebro.md
   * §6: "toda tool y todo lookup filtran por el condominio activo"). Punto
   * de entrada único que usan los adaptadores `VigiliaTool` de
   * `agent/tools/*.tool.ts` que operan sobre una sesión de citófono
   * (`guardar_datos_visitante`, `notificar_residente`, `reenviar_notificacion`,
   * `finalizar_llamada`) — evita que el contexto del condominio A pueda leer
   * o mutar una `ConciergeSession` que originó el condominio B, aunque
   * conozca (o adivine) su `sessionId`.
   */
  async findSessionForTenant(
    sessionId: string,
    tenantScope: TenantScope,
  ): Promise<ConciergeSession> {
    const session = await this.findSessionById(sessionId);

    // Fase 4 · P5.C: un scope sin condominio no alcanza ninguna sesión.
    if (!isInTenantScope(session.organizationId, tenantScope)) {
      throw new ForbiddenException(
        `La sesión "${sessionId}" no pertenece al condominio del contexto autorizado`,
      );
    }

    return session;
  }

  /**
   * Genera el QR de la visita y lo envía por SMS al visitante (lo escanea el
   * guardia, p. ej. para registrar la salida).
   *
   * QA N2: el QR codifica `visit.qrCode`, el mismo valor que muestra
   * `QRCodeModal` y que busca `GET /visits/qr/:qrCode`. Antes codificaba
   * `{visitId, action}` en JSON y el escáner no encontraba la visita.
   */
  private async sendQRToVisitor(
    visitId: string,
    qrCode: string,
    visitorName: string,
    visitorPhone: string,
    shortCode: string | null = null,
    organizationId: string | null = null,
  ): Promise<void> {
    const qrDataUrl = await this.qrcodeService.generateAccessQR(qrCode);
    // Nombre real del condominio de la visita (el correo ya no lo trae fijo).
    const condominiumName = organizationId
      ? await this.usersService.findOrganizationName(organizationId)
      : null;
    const sent = await this.smsService.sendQRCodeSMS({
      phone: visitorPhone,
      visitorName,
      qrDataUrl,
      visitId,
      condominiumName,
      ...(shortCode ? { shortCode } : {}),
    });
    if (sent) {
      this.logger.log(`QR enviado por SMS para la visita ${visitId}`);
    }
  }
}
