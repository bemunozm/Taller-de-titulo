import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { BIOMETRIC_CONSENT_TEXT_VERSION } from './biometric-consent-version';
import { IDENTITY_ROUNDING_TOLERANCE } from './face-identification.constants';
import {
  FaceIdentificationRepository,
  type IncomingIdentity,
} from './face-identification.repository';

/**
 * Coherencia de la identidad que manda el worker con el paso (400 si no):
 *  - `userId` (la persona identificada) solo puede venir con `reason:
 *    'identified'`, y `reason: 'identified'` exige `userId`.
 *  - `candidateUserId`, si viene, solo se acepta con `identified` y debe ser
 *    igual a `userId` (400 si es otro).
 *  - Con `identified` los números deben ser coherentes con las reglas del
 *    worker: `score >= threshold`, `margin >= minMargin`, `1 <= votes <=
 *    frames` y `votes * 2 > frames`. El worker redondea a 4 decimales, así
 *    que se compara con tolerancia `IDENTITY_ROUNDING_TOLERANCE` (1e-4).
 * Con cualquier otro motivo un `candidateUserId` no nulo NO es un error: se
 * DESCARTA (minimización: de quien no se identifica no se guarda a qué
 * residente se parecía; así se tolera un worker desfasado). No toca la base:
 * se llama ANTES de guardar el paso.
 */
export function assertCoherentIdentity(identity: {
  userId: string | null;
  candidateUserId: string | null;
  reason: string;
  score?: number | null;
  margin?: number | null;
  votes?: number;
  frames?: number;
  threshold?: number;
  minMargin?: number;
  /**
   * Cómo juntó los cuadros el worker. La mayoría de votos (`votes*2 > frames`)
   * solo se exige con `vote` o sin dato: con `topk`/`mean` la identidad sale de
   * los puntajes y `votes` puede ser minoría.
   */
  aggregation?: string | null;
}): void {
  if (identity.userId !== null && identity.reason !== 'identified') {
    throw new BadRequestException(
      'identity.userId solo puede venir con reason "identified"',
    );
  }
  if (identity.userId === null && identity.reason === 'identified') {
    throw new BadRequestException(
      'identity.reason "identified" exige identity.userId',
    );
  }
  if (
    identity.reason === 'identified' &&
    identity.candidateUserId !== null &&
    identity.candidateUserId !== identity.userId
  ) {
    throw new BadRequestException(
      'identity.candidateUserId debe ser igual a identity.userId',
    );
  }
  if (identity.reason === 'identified') {
    assertCoherentIdentifiedNumbers(identity);
  }
}

function assertCoherentIdentifiedNumbers(identity: {
  score?: number | null;
  margin?: number | null;
  votes?: number;
  frames?: number;
  threshold?: number;
  minMargin?: number;
  aggregation?: string | null;
}): void {
  const { score, margin, votes, frames, threshold, minMargin } = identity;
  const needsMajority =
    identity.aggregation === undefined ||
    identity.aggregation === null ||
    identity.aggregation === 'vote';
  const tolerance = IDENTITY_ROUNDING_TOLERANCE;
  const coherent =
    typeof score === 'number' &&
    typeof margin === 'number' &&
    typeof votes === 'number' &&
    typeof frames === 'number' &&
    typeof threshold === 'number' &&
    typeof minMargin === 'number' &&
    score >= threshold - tolerance &&
    margin >= minMargin - tolerance &&
    votes >= 1 &&
    votes <= frames &&
    (!needsMajority || votes * 2 > frames);
  if (!coherent) {
    throw new BadRequestException(
      'identity con reason "identified" es incoherente: exige score >= threshold, margin >= minMargin, 1 <= votes <= frames y, con aggregation "vote" o ausente, votes*2 > frames',
    );
  }
}

/**
 * Guarda, en sombra, la identidad que el worker manda con un paso peatonal
 * (`face_identifications`). Vive en el módulo de biometría y no en el de pasos:
 * quien lee pasos nunca debe tocar este dato.
 *
 * Nunca lanza: un fallo al guardar la identidad NO impide registrar el paso (el
 * paso ya está guardado cuando se llama). Solo registra en el log el hecho, sin
 * ids de personas ni puntajes.
 */
@Injectable()
export class FaceIdentificationRecorder {
  private readonly logger = new Logger(FaceIdentificationRecorder.name);

  constructor(private readonly repository: FaceIdentificationRepository) {}

  /**
   * `true` si quedó guardada (o ya lo estaba); `false` si no se guardó (falló, o
   * quien se identificó ya no está registrado: entonces no se guarda nada).
   */
  async record(
    organizationId: string,
    passageId: string,
    cameraId: string,
    identity: IncomingIdentity,
  ): Promise<boolean> {
    try {
      return await this.repository.record(
        organizationId,
        passageId,
        cameraId,
        identity,
        BIOMETRIC_CONSENT_TEXT_VERSION,
      );
    } catch (error) {
      this.logger.warn(
        `No se pudo guardar la identificación en sombra de un paso: ${error instanceof Error ? error.name : 'error desconocido'}`,
      );
      return false;
    }
  }
}
