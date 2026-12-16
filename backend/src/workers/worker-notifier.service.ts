import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { LogsService } from '../logs/logs.service';
import { v4 as uuidv4 } from 'uuid';
import {
  EMBED_ALIGNED_MAX_CROPS,
  type FacePose,
} from '../biometrics/biometrics.constants';
import {
  FaceAnalysisBusyError,
  FaceAnalysisImageError,
  FaceAnalysisUnavailableError,
  parseEmbedAligned,
  parseFaceAnalysis,
  type EmbeddedCrop,
  type FaceAnalysis,
} from './face-analysis';

/** Timeout por defecto de `POST /face/analyze` (WORKER_FACE_TIMEOUT_MS). */
export const DEFAULT_FACE_TIMEOUT_MS = 30_000;
/** Tope de la respuesta del manager (vector + recorte en base64 ocupan ~90 KB). */
const FACE_RESPONSE_MAX_BYTES = 512 * 1024;
/** Tope del cuerpo que se envía (foto de hasta 2 MB en base64). */
const FACE_REQUEST_MAX_BYTES = 4 * 1024 * 1024;

/**
 * 503 reintentable del manager: la espera por turno o el plazo de la petición
 * vencieron (`face analysis timed out`) o respondió «busy». Otro 503 (p. ej.
 * `face models unavailable`) NO es reintentable.
 */
function isBusyAnswer(response: { status: number; data?: unknown }): boolean {
  if (response.status !== 503) {
    return false;
  }
  const data = response.data;
  const detail =
    typeof data === 'object' && data !== null
      ? (data as { detail?: unknown }).detail
      : undefined;
  return typeof detail === 'string' && /busy|timed out/i.test(detail);
}

function faceTimeoutMs(): number {
  const parsed = Number.parseInt(process.env.WORKER_FACE_TIMEOUT_MS ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : DEFAULT_FACE_TIMEOUT_MS;
}

@Injectable()
export class WorkerNotifierService {
  private readonly logger = new Logger(WorkerNotifierService.name);
  private baseUrl = process.env.WORKER_MANAGER_URL || null;
  private secret = process.env.WORKER_MANAGER_SECRET || null;
  private timeout = parseInt(process.env.WORKER_MANAGER_TIMEOUT || '5000', 10);

  constructor(private readonly logsService: LogsService) {}

  /**
   * `rtspUrl` / `subRtspUrl` son lo que el worker debe abrir (ver
   * `resolveWorkerStreamUrls`): con `WORKERS_READ_FROM_MEDIAMTX` son URLs del
   * MediaMTX central con credenciales; JAMÁS se loguean. `subRtspUrl` solo lo
   * manda el LPR (el Guardián nunca lo recibe).
   */
  async registerCamera(
    cameraId: string,
    rtspUrl: string,
    mountPath?: string,
    mode?: string,
    subRtspUrl?: string,
  ) {
    if (!this.baseUrl) return;
    
    const correlationId = uuidv4();
    const startTime = Date.now();
    
    try {
      const headers: Record<string,string> = { 'Content-Type': 'application/json' };
      if (this.secret) headers['Authorization'] = `Bearer ${this.secret}`;
      
      const payload: {
        cameraId: string;
        rtspUrl: string;
        mountPath?: string;
        mode?: string;
        subRtspUrl?: string;
      } = {
        cameraId,
        rtspUrl,
        mountPath,
      };
      if (mode) {
        payload.mode = mode;
      }
      if (subRtspUrl) {
        payload.subRtspUrl = subRtspUrl;
      }

      await axios.post(`${this.baseUrl.replace(/\/$/, '')}/register-camera`, payload, { timeout: this.timeout, headers });
      
      const responseTime = Date.now() - startTime;
      
      this.logger.log(`Notified worker manager register for camera ${cameraId} [${correlationId}]`);
      
      // Log de éxito
      await this.logsService.logWorkerAPI({
        action: 'register_camera',
        cameraId,
        success: true,
        details: { mountPath, responseTime },
        correlationId,
      });
    } catch (err: any) {
      const responseTime = Date.now() - startTime;
      
      this.logger.warn(`Failed to notify worker manager register: ${err?.message || err} [${correlationId}]`);
      
      // Log de error
      await this.logsService.logWorkerAPI({
        action: 'register_camera',
        cameraId,
        success: false,
        details: { mountPath, responseTime },
        error: err,
        correlationId,
      });
    }
  }

  async unregisterCamera(cameraId: string) {
    if (!this.baseUrl) return;
    
    const correlationId = uuidv4();
    const startTime = Date.now();
    
    try {
      const headers: Record<string,string> = { 'Content-Type': 'application/json' };
      if (this.secret) headers['Authorization'] = `Bearer ${this.secret}`;
      
      await axios.post(`${this.baseUrl.replace(/\/$/, '')}/unregister-camera`, { cameraId }, { timeout: this.timeout, headers });
      
      const responseTime = Date.now() - startTime;
      
      this.logger.log(`Notified worker manager unregister for camera ${cameraId} [${correlationId}]`);
      
      // Log de éxito
      await this.logsService.logWorkerAPI({
        action: 'unregister_camera',
        cameraId,
        success: true,
        details: { responseTime },
        correlationId,
      });
    } catch (err: any) {
      const responseTime = Date.now() - startTime;
      
      this.logger.warn(`Failed to notify worker manager unregister: ${err?.message || err} [${correlationId}]`);
      
      // Log de error
      await this.logsService.logWorkerAPI({
        action: 'unregister_camera',
        cameraId,
        success: false,
        details: { responseTime },
        error: err,
        correlationId,
      });
    }
  }

  /**
   * Analiza una foto de rostro en el manager (`POST /face/analyze`): detecta,
   * valida la pose y devuelve el vector y el recorte alineado. A diferencia de
   * los demás métodos, DEVUELVE datos y PROPAGA errores tipados:
   *  - `FaceAnalysisUnavailableError`: sin `WORKER_MANAGER_URL`, red, timeout
   *    (`WORKER_FACE_TIMEOUT_MS`, default 30000), 401/403 (secreto mal
   *    configurado), 503 (modelos no disponibles) o cualquier otro 5xx.
   *  - `FaceAnalysisBusyError`: el manager respondió 429 (o 503 con detalle
   *    «busy»): saturado, reintentable.
   *  - `FaceAnalysisImageError`: el manager rechazó la imagen (400) o por
   *    tamaño (413).
   *  - `FaceAnalysisInvalidResponseError`: la respuesta no cumple el contrato
   *    (forma, vector de 2048 bytes finitos de norma ~1, recorte JPEG <= 64 KB).
   * NUNCA registra la imagen, el vector ni el recorte: ni en logs ni en
   * `system_logs` (por eso no usa `LogsService`) y los errores de axios (cuya
   * `config` lleva el cuerpo) no se loguean enteros.
   */
  async analyzeFace(
    imageJpeg: Buffer,
    expectedPose: FacePose,
  ): Promise<FaceAnalysis> {
    const data = await this.postFace('/face/analyze', {
      image_b64: imageJpeg.toString('base64'),
      expected_pose: expectedPose,
    });
    // `parseFaceAnalysis` lanza `FaceAnalysisInvalidResponseError` (sin contenido).
    return parseFaceAnalysis(data);
  }

  /**
   * Vectores de recortes YA ALINEADOS (112x112 JPEG) en el manager
   * (`POST /face/embed-aligned`): sin detección ni validación de pose, solo
   * el modelo de reconocimiento. Hasta `EMBED_ALIGNED_MAX_CROPS` por llamada;
   * con `degrade: true` cada resultado trae además `derived` (versiones
   * degradadas del mismo recorte, para simular la baja resolución de la
   * cámara). Mismos errores tipados y misma autenticación que `analyzeFace`.
   * NUNCA registra los recortes ni los vectores.
   */
  async embedAligned(
    crops: readonly Buffer[],
    degrade: boolean,
  ): Promise<EmbeddedCrop[]> {
    if (crops.length === 0 || crops.length > EMBED_ALIGNED_MAX_CROPS) {
      throw new FaceAnalysisImageError(400);
    }
    const data = await this.postFace('/face/embed-aligned', {
      crops_b64: crops.map((crop) => crop.toString('base64')),
      degrade,
    });
    return parseEmbedAligned(data, crops.length);
  }

  /**
   * POST JSON al manager con el secreto (`/face/*`). Traduce 400/413, 429/«busy»,
   * 401/403/5xx y red a errores tipados; nunca registra el cuerpo (foto o
   * recortes) ni el error crudo de axios.
   */
  private async postFace(
    path: '/face/analyze' | '/face/embed-aligned',
    body: Record<string, unknown>,
  ): Promise<unknown> {
    if (!this.baseUrl) {
      throw new FaceAnalysisUnavailableError(
        'WORKER_MANAGER_URL no configurada',
      );
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.secret) headers['Authorization'] = `Bearer ${this.secret}`;

    try {
      const response = await axios.post<unknown>(
        `${this.baseUrl.replace(/\/$/, '')}${path}`,
        body,
        {
          timeout: faceTimeoutMs(),
          headers,
          maxContentLength: FACE_RESPONSE_MAX_BYTES,
          maxBodyLength: FACE_REQUEST_MAX_BYTES,
          // La foto va en el cuerpo y el secreto en la cabecera: ni se sigue una
          // redirección (reenviaría ambos a otro destino) ni se pasa por un proxy
          // de entorno (HTTP(S)_PROXY): el manager es un servicio interno.
          maxRedirects: 0,
          proxy: false,
          // Los 4xx/5xx se tratan abajo con su tipo; nunca se loguea el error crudo.
          validateStatus: () => true,
        },
      );
      if (response.status === 400 || response.status === 413) {
        throw new FaceAnalysisImageError(response.status);
      }
      if (response.status === 429 || isBusyAnswer(response)) {
        // El manager aplica su propio tope de concurrencia: reintentable.
        this.logger.warn(`El manager está ocupado (${response.status})`);
        throw new FaceAnalysisBusyError();
      }
      if (response.status !== 200) {
        // 401/403: el secreto no coincide; 503: modelos no disponibles; 5xx.
        this.logger.warn(`El manager respondió ${response.status} a ${path}`);
        throw new FaceAnalysisUnavailableError(
          `El manager respondió ${response.status}`,
        );
      }
      return response.data;
    } catch (error) {
      if (
        error instanceof FaceAnalysisImageError ||
        error instanceof FaceAnalysisBusyError ||
        error instanceof FaceAnalysisUnavailableError
      ) {
        throw error;
      }
      const code = axios.isAxiosError(error) ? (error.code ?? 'ERR') : 'ERR';
      this.logger.warn(`No se pudo llamar a ${path} (${code})`);
      throw new FaceAnalysisUnavailableError(`Manager inalcanzable (${code})`);
    }
  }

  /**
   * Consulta el endpoint de health del worker manager y retorna un objeto con el estado.
   * Si no hay baseUrl configurada retorna { ok: false, status: 'disabled' }
   */
  async getHealth() {
    if (!this.baseUrl) {
      return { ok: false, status: 'disabled', message: 'WORKER_MANAGER_URL not configured' };
    }

    const correlationId = uuidv4();
    const startTime = Date.now();

    try {
      const headers: Record<string,string> = { 'Content-Type': 'application/json' };
      if (this.secret) headers['Authorization'] = `Bearer ${this.secret}`;
      const url = `${this.baseUrl.replace(/\/$/, '')}/health`;
      const resp = await axios.get(url, { timeout: this.timeout, headers });
      
      const responseTime = Date.now() - startTime;
      
      // Si el worker responde 200 asumimos running; devolveremos el payload si existe
      if (resp && resp.status === 200) {
        this.logger.log(`Worker manager health check: OK [${correlationId}]`);
        
        await this.logsService.logWorkerAPI({
          action: 'health_check',
          success: true,
          details: { status: resp.status, responseTime },
          correlationId,
        });
        
        return { ok: true, status: 'running', details: resp.data || null };
      }
      
      const responseTime2 = Date.now() - startTime;
      this.logger.warn(`Worker manager health check: ERROR status ${resp?.status} [${correlationId}]`);
      
      await this.logsService.logWorkerAPI({
        action: 'health_check',
        success: false,
        details: { status: resp?.status, responseTime: responseTime2 },
        correlationId,
      });
      
      return { ok: false, status: 'error', details: resp?.data || null };
    } catch (err: any) {
      const responseTime = Date.now() - startTime;
      
      this.logger.warn(`Failed to query worker manager health: ${err?.message || err} [${correlationId}]`);
      
      await this.logsService.logWorkerAPI({
        action: 'health_check',
        success: false,
        details: { responseTime },
        error: err,
        correlationId,
      });
      
      // Distinguimos timeout/conexion vs respuesta con error
      return { ok: false, status: 'stopped', message: err?.message || String(err) };
    }
  }
}
