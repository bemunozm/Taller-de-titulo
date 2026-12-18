import { HttpService } from '@nestjs/axios';
import {
  BadGatewayException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { isAxiosError } from 'axios';
import { lastValueFrom } from 'rxjs';
import { timeout } from 'rxjs/operators';
import { errorMessage } from '../../common/utils/error-message.util';
import {
  directCallBasicAuthorization,
  directCallPath,
  type DirectCallMediamtxAction,
  mintDirectCallCredential,
} from '../../mediamtx/direct-call-credentials';
import {
  mediamtxBasicAuthorization,
  readMediamtxAuthSecret,
} from '../../mediamtx/mediamtx-credentials';
import { isCameraWhepResource } from '../../mediamtx/camera-whep-resource';
import { describeMediamtxErrorBody } from '../../mediamtx/mediamtx-redaction.util';
import { DIRECT_CALL_ERROR_CODES, directCallConflict } from './direct-call.dto';
import type {
  DirectCallSide,
  DirectCallSignalingKind,
} from './direct-call.types';

/** Error code of a WHEP read whose other side is not publishing yet (client retries). */
export const DIRECT_CALL_PEER_NOT_READY =
  DIRECT_CALL_ERROR_CODES.PEER_NOT_READY;

/** Message of the `peer_not_ready` 409. */
export const DIRECT_CALL_PEER_NOT_READY_MESSAGE =
  'El otro lado todavía no se conecta';

/** Timeout of one forward to MediaMTX. */
const FORWARD_TIMEOUT_MS = 10_000;

/** Result of a forwarded WHIP/WHEP offer. */
export interface DirectCallNegotiation {
  answer: string;
  /** MediaMTX resource URL (`Location`), validated; `null` if absent or unexpected. */
  resource: string | null;
}

/** The other side of the call. */
export function otherSide(side: DirectCallSide): DirectCallSide {
  return side === 'visitor' ? 'resident' : 'visitor';
}

/**
 * Path a side may use for an operation: it PUBLISHES (WHIP) only its own
 * path and READS (WHEP) only the other side's. Never taken from the client.
 */
export function signalingPathFor(
  callId: string,
  side: DirectCallSide,
  kind: DirectCallSignalingKind,
): { path: string; action: DirectCallMediamtxAction } {
  return kind === 'whip'
    ? { path: directCallPath(callId, side), action: 'publish' }
    : { path: directCallPath(callId, otherSide(side)), action: 'read' };
}

/**
 * Forwards the WHIP/WHEP offers of a direct call to the central MediaMTX
 * (same listener and same pattern as the camera WHEP, `StreamsService`): the
 * browser only talks to the backend; the backend authenticates with a
 * credential minted for that path and action (`direct-call-credentials.ts`).
 * Never logs SDP or credentials.
 */
@Injectable()
export class DirectCallSignalingService {
  private readonly logger = new Logger(DirectCallSignalingService.name);
  private readonly mediamtxUrl = (
    process.env.MEDIAMTX_URL || 'http://127.0.0.1:8889'
  ).replace(/\/+$/, '');
  private readonly secret = readMediamtxAuthSecret();

  constructor(private readonly http: HttpService) {}

  async negotiate(
    callId: string,
    side: DirectCallSide,
    kind: DirectCallSignalingKind,
    offer: string,
  ): Promise<DirectCallNegotiation> {
    if (!this.secret) {
      this.logger.error(
        'MEDIAMTX_AUTH_SECRET no está configurado: no se puede negociar la llamada directa',
      );
      throw new ServiceUnavailableException(
        'El gateway de medios no está configurado',
      );
    }
    const { path, action } = signalingPathFor(callId, side, kind);
    const credential = mintDirectCallCredential(this.secret, path, action);
    const url = `${this.mediamtxUrl}/${path}/${kind}`;
    try {
      const response = await lastValueFrom(
        this.http
          .post<string>(url, offer, {
            headers: {
              'Content-Type': 'application/sdp',
              Authorization: directCallBasicAuthorization(credential),
            },
            responseType: 'text',
          })
          .pipe(timeout(FORWARD_TIMEOUT_MS)),
      );
      const location: unknown = response.headers?.location;
      const resource = validResource(location, path, kind);
      if (resource === null) {
        // Never log the Location itself: its last segment is the session secret.
        this.logger.warn(
          `Llamada directa ${callId.slice(0, 8)}: MediaMTX respondió ${kind} del lado ${side} sin un Location válido; esa sesión no se podrá cerrar desde el backend`,
        );
      }
      return { answer: response.data, resource };
    } catch (error: unknown) {
      const status = isAxiosError(error) ? error.response?.status : undefined;
      const mediamtxError = isAxiosError(error)
        ? describeMediamtxErrorBody(error.response?.data)
        : undefined;
      if (
        kind === 'whep' &&
        mediamtxError !== undefined &&
        /no stream is available/i.test(mediamtxError)
      ) {
        throw directCallConflict(
          DIRECT_CALL_PEER_NOT_READY,
          DIRECT_CALL_PEER_NOT_READY_MESSAGE,
        );
      }
      this.logger.warn(
        `Llamada directa ${callId.slice(0, 8)}: MediaMTX rechazó ${kind} del lado ${side} (status=${status ?? 'n/a'}${mediamtxError ? ` error="${mediamtxError}"` : ''}): ${errorMessage(error).slice(0, 200)}`,
      );
      throw new BadGatewayException(
        'No se pudo conectar el audio de la llamada',
      );
    }
  }

  /**
   * Closes a WHIP/WHEP session on MediaMTX (`DELETE` of its resource, WHIP/WHEP
   * standard). Best-effort: the browsers also close their peers when they get
   * the `ended` event. Never throws. `timeoutMs`: a shorter cap on shutdown.
   */
  async closeResource(
    resource: string,
    timeoutMs: number = FORWARD_TIMEOUT_MS,
  ): Promise<void> {
    const match =
      /^\/(call\/[0-9a-f-]{36}\/(?:visitor|resident))\/(whip|whep)\//.exec(
        resource,
      );
    if (!this.secret || !match) {
      return;
    }
    // Same credential as the session it closes (in case MediaMTX authenticates the DELETE).
    const credential = mintDirectCallCredential(
      this.secret,
      match[1],
      match[2] === 'whip' ? 'publish' : 'read',
    );
    try {
      await lastValueFrom(
        this.http
          .delete(`${this.mediamtxUrl}${resource}`, {
            headers: {
              Authorization: directCallBasicAuthorization(credential),
            },
          })
          .pipe(timeout(timeoutMs)),
      );
    } catch (error: unknown) {
      const status = isAxiosError(error) ? error.response?.status : undefined;
      // 404: the peer already closed it.
      if (status !== 404) {
        this.logger.debug(
          `No se pudo cerrar una sesión de la llamada directa en MediaMTX (status=${status ?? 'n/a'})`,
        );
      }
    }
  }

  /**
   * Closes the WHEP session of an entrance camera watched during a direct call
   * (`DELETE` of its resource, authenticated as the backend like the camera
   * forward). Best-effort and never throws: the video must not outlive the
   * call even if the resident's browser keeps its peer open.
   */
  async closeCameraResource(
    resource: string,
    timeoutMs: number = FORWARD_TIMEOUT_MS,
  ): Promise<void> {
    if (!this.secret || !isCameraWhepResource(resource)) {
      return;
    }
    try {
      await lastValueFrom(
        this.http
          .delete(`${this.mediamtxUrl}${resource}`, {
            headers: { Authorization: mediamtxBasicAuthorization(this.secret) },
          })
          .pipe(timeout(timeoutMs)),
      );
    } catch (error: unknown) {
      const status = isAxiosError(error) ? error.response?.status : undefined;
      if (status !== 404) {
        this.logger.debug(
          `No se pudo cerrar una cámara de la entrada en MediaMTX (status=${status ?? 'n/a'})`,
        );
      }
    }
  }
}

/**
 * `Location` of a WHIP/WHEP answer: only `/<path>/<kind>/<uuid>` is kept (it is
 * later used in a `DELETE` against MediaMTX, so nothing else is accepted).
 */
function validResource(
  location: unknown,
  path: string,
  kind: DirectCallSignalingKind,
): string | null {
  if (typeof location !== 'string') {
    return null;
  }
  const prefix = `/${path}/${kind}/`;
  if (!location.startsWith(prefix)) {
    return null;
  }
  const secret = location.slice(prefix.length);
  return /^[0-9a-f-]{36}$/i.test(secret) ? location : null;
}
