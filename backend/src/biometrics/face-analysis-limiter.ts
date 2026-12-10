import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DEFAULT_FACE_ANALYSIS_MAX_CONCURRENT,
  FACE_BUSY_CODE,
  FACE_IN_PROGRESS_CODE,
  FACE_RETRY_AFTER_SECONDS,
} from './biometrics.constants';

/** 429 reintentable: el servicio de rostro está saturado. */
export function faceBusy(): HttpException {
  return new HttpException(
    {
      code: FACE_BUSY_CODE,
      message:
        'El servicio de rostro está ocupado. Espera unos segundos e inténtalo de nuevo.',
      retryAfterSeconds: FACE_RETRY_AFTER_SECONDS,
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

/** 429: la misma persona ya tiene una foto en análisis. */
export function faceInProgress(): HttpException {
  return new HttpException(
    {
      code: FACE_IN_PROGRESS_CODE,
      message:
        'Ya hay una foto tuya en análisis. Espera a que termine antes de enviar otra.',
      retryAfterSeconds: FACE_RETRY_AFTER_SECONDS,
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

/**
 * Cupos de análisis de rostro de ESTE proceso: un solo registro en curso por
 * persona y un tope global (`FACE_ANALYSIS_MAX_CONCURRENT`, default 2) de
 * análisis simultáneos hacia el manager (cada uno cuesta CPU en el servidor de
 * visión). Sin cola: si no hay cupo se responde 429 al instante, que el
 * cliente reintenta. El estado es en memoria, así que con varias instancias del
 * backend el tope efectivo es `instancias x máximo`; el manager aplica el
 * suyo (responde 429 «face analysis busy», traducido igual).
 *
 * Quien toma un cupo DEBE liberarlo en un `finally`.
 */
@Injectable()
export class FaceAnalysisLimiter {
  private readonly users = new Set<string>();
  private active = 0;

  constructor(private readonly config: ConfigService) {}

  /** Tope global vigente (variable de entorno; inválida o ausente -> default). */
  get maxConcurrent(): number {
    const parsed = Number.parseInt(
      this.config.get<string>('FACE_ANALYSIS_MAX_CONCURRENT') ?? '',
      10,
    );
    return Number.isInteger(parsed) && parsed >= 1
      ? parsed
      : DEFAULT_FACE_ANALYSIS_MAX_CONCURRENT;
  }

  /** Reserva el cupo de la persona (429 `FACE_IN_PROGRESS` si ya tiene uno). Devuelve su liberación. */
  acquireUser(userId: string): () => void {
    if (this.users.has(userId)) {
      throw faceInProgress();
    }
    this.users.add(userId);
    let released = false;
    return () => {
      if (!released) {
        released = true;
        this.users.delete(userId);
      }
    };
  }

  /** Reserva un cupo global (429 `FACE_BUSY` si están todos tomados). Devuelve su liberación. */
  acquireGlobal(): () => void {
    if (this.active >= this.maxConcurrent) {
      throw faceBusy();
    }
    this.active += 1;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        this.active -= 1;
      }
    };
  }
}
