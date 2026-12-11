import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { z } from 'zod';
import { Camera } from '../../cameras/entities/camera.entity';
import { errorMessage } from '../../common/utils/error-message.util';
import { baseMountOfSub } from '../../cameras/camera-sub-stream';
import {
  normalizeIp,
  parseMediamtxVisionAllowedIps,
} from '../../config/env.validation';
import {
  isWorkersReadFromMediamtxEnabled,
  MEDIAMTX_AUTH_USER,
  MEDIAMTX_VISION_USER,
  readMediamtxAuthSecret,
  readMediamtxVisionSecret,
  secretsMatch,
  visionPathPassword,
} from '../mediamtx-credentials';

/**
 * Cuerpo que MediaMTX v1.15.2 manda con `authMethod: http` (verificado contra
 * el binario):
 * `{ ip, user, password, token, action, path, protocol, id, query }`.
 * Los campos extra se ignoran (una versión nueva puede agregar más); uno
 * requerido ausente o de otro tipo es una denegación.
 */
const mediamtxAuthRequestSchema = z.object({
  user: z.string().max(256).default(''),
  password: z.string().max(1024).default(''),
  token: z.string().max(8192).optional(),
  ip: z.string().max(64).optional(),
  action: z.string().max(32),
  path: z.string().max(256),
  protocol: z.string().max(32),
  id: z.string().max(64).nullable().optional(),
  query: z.string().max(4096).optional(),
});

export type MediamtxAuthRequest = z.infer<typeof mediamtxAuthRequestSchema>;

/** Por qué se negó una solicitud (para el log; nunca se devuelve al cliente). */
export type MediamtxAuthDenialReason =
  | 'malformed'
  | 'no-credentials'
  | 'vision-disabled'
  | 'vision-ip-not-allowed'
  | 'secret-not-configured'
  | 'bad-credentials'
  | 'action-not-allowed'
  | 'protocol-not-allowed'
  | 'unknown-path'
  | 'lookup-error';

export type MediamtxAuthDecision =
  | { allowed: true }
  | { allowed: false; reason: MediamtxAuthDenialReason };

/** Leer un stream (ver la cámara): solo por WebRTC y de una cámara activa. */
const READ_ACTION = 'read';
/**
 * Control API de MediaMTX (registro de paths y `/v3/info`). MediaMTX la manda
 * con `path` y `protocol` vacíos (verificado en v1.15.2). Solo el backend.
 */
const API_ACTION = 'api';
/** Único protocolo de lectura del backend: WebRTC (WHEP), el que usa el forward. */
const ALLOWED_PROTOCOL = 'webrtc';
/** Único protocolo del lector de visión (lpr): RTSP contra el MediaMTX central. */
const VISION_PROTOCOL = 'rtsp';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Id ficticio con el que se calcula (y compara) la contraseña cuando no hay
 * cámara para el path: el tiempo de respuesta no distingue "path inexistente"
 * de "clave mala". No corresponde a ninguna cámara real.
 */
const NO_CAMERA_ID = '00000000-0000-0000-0000-000000000000';

function deny(reason: MediamtxAuthDenialReason): MediamtxAuthDecision {
  return { allowed: false, reason };
}

/**
 * Fase 4 · P6.M (D14): decide cada solicitud de autorización de MediaMTX
 * (`POST /api/v1/internal/mediamtx/auth`). Fail-closed: solo permite
 *  1. con `MEDIAMTX_AUTH_SECRET` configurado,
 *  2. Basic `vigilia-backend:<secreto>` (comparado en tiempo constante),
 *  3. y además una de dos:
 *     - `action === 'api'`: la Control API (registro de paths, `/v3/info`).
 *       Corrección cyber P6: antes estaba excluida del auth y un navegador en
 *       el host podía usarla (CSRF / DNS rebinding -> `runOnInit`);
 *     - `action === 'read'`, `protocol === 'webrtc'` y `path` = mount de una
 *       cámara registrada en Vigilia y activa (el mount es `mountPath` o, si
 *       la cámara no tiene, su id — `CamerasService.getMountPath`).
 * Además, con `WORKERS_READ_FROM_MEDIAMTX=true`, el usuario de visión
 * `vigilia-vision:<MEDIAMTX_VISION_SECRET>` (los workers lpr) puede LEER por
 * RTSP el mount de una cámara activa o su path sub compañero (`<mount>__sub`)
 * si además tiene LPR. Nada más: ni `api`, ni publish, ni WebRTC; y el Basic
 * del backend no lee por RTSP. Apagado el interruptor, ese usuario siempre
 * recibe 401.
 * Todo lo demás (publish, playback, metrics, pprof, otro protocolo), incluido
 * un error de BD, se niega. El secreto se valida ANTES de tocar la BD: sin
 * él, una solicitud no genera consultas.
 *
 * El acceso del USUARIO a la cámara (condominio, rol) ya lo decidió
 * `CameraViewGuard` antes del forward WHEP; acá solo se verifica que quien
 * pide el stream sea el backend y que el path sea una cámara real.
 */
@Injectable()
export class MediamtxAuthService {
  private readonly logger = new Logger(MediamtxAuthService.name);
  private readonly secret = readMediamtxAuthSecret();
  private readonly visionEnabled = isWorkersReadFromMediamtxEnabled();
  private readonly visionSecret = readMediamtxVisionSecret();
  private readonly visionAllowedIps = this.visionEnabled
    ? parseMediamtxVisionAllowedIps(process.env.MEDIAMTX_VISION_ALLOWED_IPS)
    : new Set<string>();
  private warnedMissingSecret = false;

  constructor(
    @InjectRepository(Camera)
    private readonly cameraRepository: Repository<Camera>,
  ) {}

  async authorize(body: unknown): Promise<MediamtxAuthDecision> {
    const parsed = mediamtxAuthRequestSchema.safeParse(body);
    if (!parsed.success) {
      return deny('malformed');
    }
    const request = parsed.data;

    // MediaMTX hace SIEMPRE un primer intento sin credenciales antes de que
    // el cliente RTSP responda al desafío: es normal y legítimo (una por
    // conexión). Se niega sin ningún trabajo y sin tocar la BD; el controller
    // no lo registra como denegación sospechosa. SOLO esa forma (lectura RTSP
    // con el interruptor encendido): un `api` u otra acción sin credenciales
    // sigue registrándose (huella de CSRF / DNS rebinding contra la Control API).
    if (
      this.visionEnabled &&
      request.user === '' &&
      request.password === '' &&
      request.action === READ_ACTION &&
      request.protocol === VISION_PROTOCOL
    ) {
      return deny('no-credentials');
    }

    if (request.user === MEDIAMTX_VISION_USER) {
      return this.authorizeVision(request);
    }

    if (!this.secret) {
      this.warnMissingSecretOnce();
      return deny('secret-not-configured');
    }

    // Se calculan ambas condiciones antes de decidir: la comparación del
    // secreto corre siempre, también con un usuario equivocado.
    const passwordMatches = secretsMatch(request.password, this.secret);
    const userMatches = request.user === MEDIAMTX_AUTH_USER;
    if (!passwordMatches || !userMatches) {
      return deny('bad-credentials');
    }

    if (request.action === API_ACTION) {
      return { allowed: true };
    }
    if (request.action !== READ_ACTION) {
      return deny('action-not-allowed');
    }
    if (request.protocol !== ALLOWED_PROTOCOL) {
      return deny('protocol-not-allowed');
    }

    try {
      const known = await this.findActiveCameraId(request.path);
      return known !== null ? { allowed: true } : deny('unknown-path');
    } catch (error: unknown) {
      this.logger.error(
        `No se pudo verificar el path de MediaMTX (se niega): ${errorMessage(error)}`,
      );
      return deny('lookup-error');
    }
  }

  /**
   * Lector de visión (lpr). Orden (cada paso niega con 401 genérico):
   *  a) forma del pedido: interruptor, `read`, `rtsp`;
   *  b) IP del lector contra `MEDIAMTX_VISION_ALLOWED_IPS`;
   *  c) cámara ACTIVA dueña del path (el mount, o la dueña de `<mount>__sub`
   *     si tiene LPR);
   *  d) contraseña = HMAC(secreto maestro, "<id de la cámara>:<path>") en
   *     tiempo constante.
   * La contraseña va atada al id de la cámara (no solo al path): los mounts se
   * reutilizan, los UUID no. Por eso la comparación va DESPUÉS de buscar la
   * cámara. Es aceptable que toque la BD antes de validar la clave porque el
   * endpoint ya está limitado a la IP de MediaMTX (`MediamtxCallerGuard`) y la
   * consulta solo corre para la IP de lpr (paso b). Sin cámara para el path se
   * compara igual contra un valor ficticio: no se distingue por tiempo "path
   * inexistente" de "clave mala".
   */
  private async authorizeVision(
    request: MediamtxAuthRequest,
  ): Promise<MediamtxAuthDecision> {
    if (!this.visionEnabled) {
      return deny('vision-disabled');
    }
    if (!this.visionSecret) {
      this.warnMissingSecretOnce();
      return deny('secret-not-configured');
    }
    if (request.action !== READ_ACTION) {
      return deny('action-not-allowed');
    }
    if (request.protocol !== VISION_PROTOCOL) {
      return deny('protocol-not-allowed');
    }
    // Solo la IP del lector (contenedor lpr): MediaMTX informa la del cliente
    // RTSP. Una cámara con origen en el propio MediaMTX llegaría con SU IP.
    const readerIp = request.ip ? normalizeIp(request.ip) : null;
    if (readerIp === null || !this.visionAllowedIps.has(readerIp)) {
      return deny('vision-ip-not-allowed');
    }

    try {
      const baseMount = baseMountOfSub(request.path);
      const cameraId =
        baseMount !== null
          ? await this.findActiveCameraId(baseMount, true)
          : await this.findActiveCameraId(request.path, false);
      const expected = visionPathPassword(
        this.visionSecret,
        cameraId ?? NO_CAMERA_ID,
        request.path,
      );
      const matches = secretsMatch(request.password, expected);
      if (cameraId === null) {
        return deny('unknown-path');
      }
      return matches ? { allowed: true } : deny('bad-credentials');
    } catch (error: unknown) {
      this.logger.error(
        `No se pudo verificar el path de MediaMTX (se niega): ${errorMessage(error)}`,
      );
      return deny('lookup-error');
    }
  }

  /**
   * Id de la cámara ACTIVA dueña de `path` (o `null`). Primero por
   * `mountPath` (único); si no, por id, solo para cámaras sin `mountPath`
   * propio (su mount es el id).
   */
  private async findActiveCameraId(
    path: string,
    requireLpr = false,
  ): Promise<string | null> {
    if (path.length === 0) {
      return null;
    }
    const lpr = requireLpr ? { enableLpr: true } : {};
    const byMount = await this.cameraRepository.findOne({
      where: { mountPath: path, active: true, ...lpr },
      select: { id: true },
    });
    if (byMount) {
      return byMount.id;
    }
    if (!UUID_PATTERN.test(path)) {
      return null;
    }
    const byId = await this.cameraRepository.findOne({
      where: [
        { id: path, active: true, mountPath: IsNull(), ...lpr },
        { id: path, active: true, mountPath: '', ...lpr },
      ],
      select: { id: true },
    });
    return byId?.id ?? null;
  }

  private warnMissingSecretOnce(): void {
    if (this.warnedMissingSecret) {
      return;
    }
    this.warnedMissingSecret = true;
    this.logger.warn(
      'MEDIAMTX_AUTH_SECRET (o, con WORKERS_READ_FROM_MEDIAMTX, MEDIAMTX_VISION_SECRET) no está configurado: se niega toda solicitud de MediaMTX que lo necesita (las cámaras no se podrán ver)',
    );
  }
}
