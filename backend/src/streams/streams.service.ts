import {
  BadGatewayException,
  Injectable,
  Logger,
  InternalServerErrorException,
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { isAxiosError, type AxiosResponse } from 'axios';
import { lastValueFrom } from 'rxjs';
import { timeout } from 'rxjs/operators';
import { LogsService } from '../logs/logs.service';
import {
  LogLevel,
  LogType,
  ServiceName,
} from '../logs/entities/system-log.entity';
import { v4 as uuidv4 } from 'uuid';
import { CamerasService } from '../cameras/cameras.service';
import { isMediamtxRegistrationEnabled } from '../cameras/mediamtx-registration.util';
import { errorMessage } from '../common/utils/error-message.util';
import {
  mediamtxBasicAuthorization,
  readMediamtxAuthSecret,
} from '../mediamtx/mediamtx-credentials';
import {
  describeMediamtxErrorBody,
  isPathNotConfiguredError,
  redactUrlCredentials,
} from '../mediamtx/mediamtx-redaction.util';
import { MediamtxService } from '../mediamtx/mediamtx.service';
import { cameraWhepResource } from '../mediamtx/camera-whep-resource';
import type { StreamQuality } from './dto/whep-offer.dto';

/** Resultado de la negociación: la respuesta SDP y la calidad REALMENTE servida. */
export interface WhepNegotiation {
  answer: string;
  quality: StreamQuality;
  /**
   * MediaMTX session URL (`Location`, validated by `cameraWhepResource`) or
   * `null`. The camera wall ignores it; the entrance cameras of a direct call
   * keep it to close the session when the call ends.
   */
  resource: string | null;
}

/** Options of `forwardOfferToMediaMtx`. */
export interface WhepForwardOptions {
  /**
   * The caller must be able to close the MediaMTX session later (entrance
   * cameras of a direct call): without a valid `Location` the answer is
   * discarded and the request gets 502 (fail-closed), never an SDP.
   */
  requireSessionResource?: boolean;
}

/** 502 of a negotiation whose MediaMTX session cannot be closed by the backend. */
export const WHEP_NO_SESSION_RESOURCE_MESSAGE =
  'El gateway de medios no devolvió una sesión de video válida';

@Injectable()
export class StreamsService {
  private readonly logger = new Logger(StreamsService.name);
  /**
   * Listener WebRTC (WHEP) de MediaMTX. Fase 4 · P6.M (D14): MediaMTX lo abre
   * solo en loopback (mediamtx/mediamtx.yml), así que el default es el mismo
   * host; si corre en otra máquina, `MEDIAMTX_URL` apunta a la red interna.
   */
  private readonly mediamtxUrl =
    process.env.MEDIAMTX_URL || 'http://127.0.0.1:8889';
  /**
   * Secreto compartido con MediaMTX (`authMethod: http`): el forward se
   * identifica con Basic `vigilia-backend:<secreto>` y MediaMTX se lo
   * pregunta al backend (`MediamtxAuthController`). Sin él, MediaMTX niega
   * toda lectura.
   */
  private readonly mediamtxAuthSecret = readMediamtxAuthSecret();

  constructor(
    private readonly httpService: HttpService,
    private readonly logsService: LogsService,
    // Fase 4 · P5.B: antes se inyectaba con el token string 'CamerasService',
    // que ningún módulo provee (`@Optional` → undefined): el path de MediaMTX
    // salía siempre del string crudo del cliente. Ahora es la clase real
    // (CamerasModule la exporta).
    private readonly camerasService: CamerasService,
    // Fase 4 · P6.M (corrección QA): esperar el stream tras re-registrar.
    private readonly mediamtxService: MediamtxService,
  ) {}

  /**
   * Reenvía una oferta SDP al endpoint WHEP de MediaMTX y devuelve la
   * respuesta SDP.
   *
   * El path de MediaMTX sale de la cámara (`CamerasService.getMountPath`,
   * acotado al condominio del actor: otra o inexistente → 404), nunca del
   * string que mandó el cliente.
   *
   * @param offerSdp la oferta SDP (string)
   * @param cameraIdOrMount id o mountPath de la cámara (el controller pasa la
   *   cámara que ya autorizó `CameraViewGuard`)
   * @param requestedQuality `sub`: se negocia con el path compañero
   *   (`<mount>__sub`) si la cámara lo tiene; si no, o si el sub falla, se cae
   *   a `main` sin error. `quality` en la respuesta es la servida.
   * @param options `requireSessionResource`: 502 sin SDP si MediaMTX no
   *   devolvió una sesión (`Location`) válida.
   */
  async forwardOfferToMediaMtx(
    offerSdp: string,
    cameraIdOrMount: string,
    requestedQuality: StreamQuality = 'main',
    options: WhepForwardOptions = {},
  ): Promise<WhepNegotiation> {
    if (!cameraIdOrMount || typeof cameraIdOrMount !== 'string') {
      this.logger.warn('Se indicó un cameraMount inválido');
      throw new BadRequestException('cameraMount debe ser una cadena no vacía');
    }

    const correlationId = uuidv4();
    const startTime = Date.now();

    const paths = await this.camerasService.getWhepPaths(cameraIdOrMount);
    const mainPath = paths.mountPath.replace(/^\/+/, '');
    const subPath =
      requestedQuality === 'sub' && paths.subMountPath !== null
        ? paths.subMountPath.replace(/^\/+/, '')
        : null;

    if (!this.mediamtxAuthSecret) {
      // Fail-closed y sin contactar a MediaMTX: respondería 401 de todos modos.
      this.logger.error(
        `MEDIAMTX_AUTH_SECRET no está configurado: no se puede negociar el stream [${correlationId}]`,
      );
      throw new ServiceUnavailableException(
        'El gateway de medios no está configurado',
      );
    }

    const secret = this.mediamtxAuthSecret;
    let mountPath = mainPath;
    let servedQuality: StreamQuality = 'main';
    let negotiation: WhepNegotiation;
    try {
      let resp: AxiosResponse<string> | null = null;
      if (subPath !== null) {
        // La vista previa pide el sub-stream. Si falla (sin stream, path no
        // configurado...) se cae UNA vez al principal antes de devolver error:
        // el mosaico nunca queda en negro por culpa de un sub caído. El sub NO
        // se recupera en línea (peor caso acotado: sub -> principal ->
        // recuperación -> principal = 3 POST y 1 recuperación); lo repone el
        // resync periódico o la recuperación del principal.
        try {
          resp = await this.negotiatePath(
            subPath,
            offerSdp,
            secret,
            cameraIdOrMount,
            correlationId,
            false,
          );
          mountPath = subPath;
          servedQuality = 'sub';
        } catch (subErr: unknown) {
          const reason = redactUrlCredentials(errorMessage(subErr));
          this.logger.warn(
            isPathNotConfiguredError(subErr)
              ? `El path sub ${subPath} no está configurado en MediaMTX (¿compañero sin registrar?): se usa el principal (camera=${paths.cameraId}) [${correlationId}]`
              : `El sub-stream ${subPath} no respondió (${reason}): se usa el principal (camera=${paths.cameraId}) [${correlationId}]`,
          );
        }
      }
      if (resp === null) {
        resp = await this.negotiatePath(
          mainPath,
          offerSdp,
          secret,
          cameraIdOrMount,
          correlationId,
        );
      }

      const responseTime = Date.now() - startTime;

      if (!resp || typeof resp.data !== 'string') {
        this.logger.error(
          `MediaMTX devolvió una respuesta SDP vacía o inválida [${correlationId}]`,
        );

        await this.logsService.log({
          level: LogLevel.ERROR,
          message: 'MediaMTX returned invalid SDP response',
          type: LogType.MEDIAMTX_API,
          service: ServiceName.MEDIAMTX,
          metadata: {
            cameraMount: cameraIdOrMount,
            mountPath,
            quality: servedQuality,
            responseTime,
          },
          correlationId,
        });

        throw new InternalServerErrorException(
          'Respuesta inválida del gateway de medios',
        );
      }

      this.logger.log(`MediaMTX respondió ${resp.status} [${correlationId}]`);

      await this.logsService.log({
        level: LogLevel.INFO,
        message: 'WHEP negotiation successful',
        type: LogType.MEDIAMTX_API,
        service: ServiceName.MEDIAMTX,
        metadata: {
          cameraMount: cameraIdOrMount,
          mountPath,
          requestedQuality,
          quality: servedQuality,
          status: resp.status,
          responseTime,
        },
        correlationId,
      });

      negotiation = {
        answer: resp.data,
        quality: servedQuality,
        resource: cameraWhepResource(resp.headers?.location, mountPath),
      };
    } catch (err: unknown) {
      const responseTime = Date.now() - startTime;
      // Fase 4 · P6.M (corrección QA): el motivo de MediaMTX (campo `error`,
      // redactado: sin la fuente ni credenciales) va al log.
      const status = isAxiosError(err) ? err.response?.status : undefined;
      const mediamtxError = isAxiosError(err)
        ? describeMediamtxErrorBody(err.response?.data)
        : undefined;
      const reason = redactUrlCredentials(errorMessage(err));

      this.logger.error(
        `Error al contactar MediaMTX: ${reason} status=${status ?? 'n/a'}${
          mediamtxError ? ` error="${mediamtxError}"` : ''
        } [${correlationId}]`,
      );

      await this.logsService.log({
        level: LogLevel.ERROR,
        message: 'WHEP negotiation failed',
        type: LogType.MEDIAMTX_API,
        service: ServiceName.MEDIAMTX,
        metadata: {
          cameraMount: cameraIdOrMount,
          mountPath,
          requestedQuality,
          responseTime,
          status,
          error: reason,
          mediamtxError,
        },
        correlationId,
      });

      if (mediamtxError && /no stream is available/i.test(mediamtxError)) {
        // La cámara no está transmitiendo (MediaMTX no logra conectarse).
        throw new ServiceUnavailableException(
          'La cámara no está disponible en este momento',
        );
      }
      throw new InternalServerErrorException(
        'Error negociando con el gateway de medios',
      );
    }

    if (options.requireSessionResource && negotiation.resource === null) {
      // Fail-closed: a session the backend cannot close could outlive the
      // caller (the direct call). There is no valid URL to DELETE, so nothing
      // more can be closed here: MediaMTX drops the session when its WebRTC
      // handshake times out, since the client never gets the answer. The
      // `Location` itself is not logged (it carries the session secret).
      this.logger.warn(
        `MediaMTX no devolvió una sesión WHEP válida (Location ausente o inesperada) para camera=${paths.cameraId}: se descarta la respuesta [${correlationId}]`,
      );
      throw new BadGatewayException(WHEP_NO_SESSION_RESOURCE_MESSAGE);
    }
    return negotiation;
  }

  /**
   * Negocia con UN path de MediaMTX. Si el path no existe (MediaMTX se
   * reinició), recupera (re-registra y espera) y reintenta UNA vez.
   */
  private async negotiatePath(
    path: string,
    offerSdp: string,
    secret: string,
    cameraIdOrMount: string,
    correlationId: string,
    recoverMissing = true,
  ): Promise<AxiosResponse<string>> {
    const safePath = path
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const url = `${this.mediamtxUrl.replace(/\/$/, '')}/${safePath}/whep`;
    this.logger.log(
      `Reenviando oferta a MediaMTX: ${url} (camera=${cameraIdOrMount}) [${correlationId}]`,
    );
    try {
      return await this.postOffer(url, offerSdp, secret);
    } catch (err: unknown) {
      // Fase 4 · P6.M (corrección QA): tras reiniciar MediaMTX el path ya
      // no existe. Se re-registra la cámara (y su compañero) y se reintenta UNA vez.
      const recovered =
        recoverMissing &&
        isPathNotConfiguredError(err) &&
        (await this.recoverMissingPath(cameraIdOrMount, path, correlationId));
      if (!recovered) {
        throw err;
      }
      return this.postOffer(url, offerSdp, secret);
    }
  }

  /** POST de la oferta SDP al endpoint WHEP de MediaMTX, con el Basic del backend. */
  private async postOffer(
    url: string,
    offerSdp: string,
    secret: string,
  ): Promise<AxiosResponse<string>> {
    return lastValueFrom(
      this.httpService
        .post<string>(url, offerSdp, {
          headers: {
            'Content-Type': 'application/sdp',
            Authorization: mediamtxBasicAuthorization(secret),
          },
          responseType: 'text',
        })
        .pipe(timeout(10000)),
    );
  }

  /**
   * MediaMTX no tiene el path (se reinició y los paths viven en memoria):
   * re-registra la cámara (acotada al condominio del actor, con su URL
   * descifrada) y espera a que el stream esté listo. `false` si el registro
   * de cámaras está desactivado o no se pudo recuperar.
   */
  private async recoverMissingPath(
    cameraIdOrMount: string,
    mountPath: string,
    correlationId: string,
  ): Promise<boolean> {
    if (!isMediamtxRegistrationEnabled()) {
      return false;
    }
    this.logger.warn(
      `MediaMTX no tiene el path ${mountPath} (¿se reinició?): re-registrando la cámara y reintentando una vez [${correlationId}]`,
    );
    const registered =
      await this.camerasService.reregisterInMediamtx(cameraIdOrMount);
    if (!registered) {
      this.logger.error(
        `No se pudo re-registrar la cámara ${mountPath} en MediaMTX [${correlationId}]`,
      );
      return false;
    }
    const ready = await this.mediamtxService.waitForPathReady(mountPath);
    if (!ready) {
      this.logger.warn(
        `La cámara ${mountPath} quedó registrada pero aún no transmite; se reintenta igual [${correlationId}]`,
      );
    }
    return true;
  }
}
