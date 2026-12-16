import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BIOMETRIC_CONSENT_TEXT_VERSION } from './biometric-consent-version';
import {
  FACE_GALLERY_MAX_VECTORS,
  GALLERY_BASE_SOURCES,
  MAX_CAMERA_CONFIRMED_PER_PERSON,
  MAX_DERIVED_PER_PERSON,
  MAX_ENROLLMENTS,
  type EnrollmentSource,
} from './biometrics.constants';
import { isFaceGalleryDerivedEnabled } from './face-enrollment-flag';
import { isFaceEnrollmentEnabled } from './face-enrollment-flag';
import { FACE_GALLERY_MAX_PEOPLE } from './face-identification.constants';
import {
  findEligibleEnrollments,
  type EligibleEnrollmentRow,
} from './face-identification.repository';
import { BiometricsRepository } from './biometrics.repository';
import { rowsOf } from '../privacy/sql-rows';

/** Una persona de la galería: sus vectores en base64 (2048 bytes cada uno). */
export interface FaceGalleryPerson {
  userId: string;
  vectors: string[];
}

export type FaceGalleryResponse =
  | {
      version: string;
      model: string;
      people: FaceGalleryPerson[];
    }
  | { version: string; model: string; unchanged: true };

/**
 * Huella estable y barata de la galería: sha256 de la organización, el modelo,
 * la versión del texto de consentimiento y los pares (id de pose, fecha de alta)
 * ORDENADOS. Cambia ante cualquier alta (id nuevo), baja, revocación o purga
 * (la pose desaparece), cambio de modelo o de versión del texto; no cambia si
 * nada de eso cambió. No depende del vector ni lo revela. 64 caracteres hex.
 */
export function faceGalleryVersion(
  organizationId: string,
  model: string,
  textVersion: string,
  poses: ReadonlyArray<{ id: string; createdAt: Date }>,
): string {
  const hash = createHash('sha256');
  hash.update(`gallery-v1\n${organizationId}\n${model}\n${textVersion}\n`);
  const pairs = poses
    .map((pose) => `${pose.id}@${pose.createdAt.getTime()}`)
    .sort();
  for (const pair of pairs) {
    hash.update(`${pair}\n`);
  }
  return hash.digest('hex');
}

/**
 * Galería de rostros para el worker Guardián (`GET /workers/face-gallery`).
 *
 * ES EL ÚNICO CAMINO POR EL QUE UN VECTOR SALE DEL BACKEND. Ningún otro
 * controlador ni servicio puede devolver un `embedding` (un test de contrato
 * recorre el código y falla si aparece en un archivo no autorizado). La
 * respuesta no se registra en logs ni en la auditoría; el controlador la
 * marca `Cache-Control: no-store`.
 *
 * Quién entra (regla única de `findEligibleEnrollments`): personas del
 * condominio de la API key con consentimiento vigente de la versión ACTUAL del
 * texto, cuenta activa, pose `front` y al menos `MIN_POSES` poses activas del
 * modelo pedido; y solo las poses activas de ESE modelo. Con el interruptor
 * `FACE_ENROLLMENT_ENABLED` apagado, o si NINGUNA cámara del condominio está
 * en `shadow`: galería vacía (con su versión, así el worker la deja de usar
 * y la baja de nuevo al encenderse la primera cámara). Con más de
 * `FACE_GALLERY_MAX_PEOPLE` personas se recorta (orden estable por id) y se
 * registra un aviso sin datos personales.
 *
 * Vectores por persona (ya registrada, con la regla de arriba): sus selfies
 * (`selfie`, hasta `MAX_ENROLLMENTS`), los aprendidos de la cámara
 * (`camera_confirmed`, los `MAX_CAMERA_CONFIRMED_PER_PERSON` más recientes) y,
 * SOLO con `FACE_GALLERY_DERIVED_ENABLED` encendido, los derivados de sus
 * selfies (`selfie_derived`, hasta `MAX_DERIVED_PER_PERSON`). Tope de la
 * galería: `FACE_GALLERY_MAX_VECTORS` (se descartan primero los derivados y
 * luego los de cámara). Los de cámara y los derivados NUNCA hacen que alguien
 * cuente como registrado.
 */
@Injectable()
export class FaceGalleryService {
  private readonly logger = new Logger(FaceGalleryService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly repository: BiometricsRepository,
  ) {}

  async getGallery(
    organizationId: string,
    model: string,
    knownVersion?: string,
  ): Promise<FaceGalleryResponse> {
    const textVersion = BIOMETRIC_CONSENT_TEXT_VERSION;
    const base = {
      organizationId,
      textVersion,
      model,
      userIds: null,
      // Una persona de más que el tope: así se sabe si hubo recorte.
      maxPeople: FACE_GALLERY_MAX_PEOPLE + 1,
      sources: this.gallerySources(),
    } as const;
    const enabled =
      isFaceEnrollmentEnabled(this.config) &&
      (await this.hasShadowCamera(organizationId));

    // 1) Solo metadatos (barato): la versión sale de acá.
    const metadata = enabled
      ? this.capPeople(
          await findEligibleEnrollments(this.repository.execute, {
            ...base,
            withVectors: false,
          }),
        )
      : [];
    const metadataVersion = faceGalleryVersion(
      organizationId,
      model,
      textVersion,
      metadata,
    );
    if (knownVersion !== undefined && knownVersion === metadataVersion) {
      return { version: metadataVersion, model, unchanged: true };
    }
    if (metadata.length === 0) {
      return { version: metadataVersion, model, people: [] };
    }

    // 2) Los vectores. La versión se recalcula sobre lo que realmente se
    // entrega: si algo cambió entre las dos lecturas, la respuesta es
    // consistente consigo misma y la próxima consulta verá la diferencia.
    const rows = this.capPeople(
      await findEligibleEnrollments(this.repository.execute, {
        ...base,
        withVectors: true,
      }),
      false,
    );
    return {
      version: faceGalleryVersion(organizationId, model, textVersion, rows),
      model,
      people: groupByPerson(rows),
    };
  }

  /** Fuentes de vectores que entran a la galería (los derivados, solo con su interruptor). */
  private gallerySources(): readonly EnrollmentSource[] {
    return isFaceGalleryDerivedEnabled(this.config)
      ? [...GALLERY_BASE_SOURCES, 'selfie_derived']
      : GALLERY_BASE_SOURCES;
  }

  /** ¿Hay alguna cámara del condominio en nivel `shadow`? Sin ninguna no hay a quién comparar. */
  private async hasShadowCamera(organizationId: string): Promise<boolean> {
    const rows = rowsOf(
      await this.repository.execute(
        `SELECT 1 AS "ok" FROM "camera"
          WHERE "organizationId" = $1 AND "guardianFaceMode" = 'shadow'
          LIMIT 1`,
        [organizationId],
      ),
    );
    return rows.length > 0;
  }

  /** Recorta a `FACE_GALLERY_MAX_PEOPLE` personas (filas ordenadas por persona) y avisa sin datos personales. */
  private capPeople<T extends { userId: string }>(rows: T[], warn = true): T[] {
    const seen = new Set<string>();
    const kept: T[] = [];
    for (const row of rows) {
      if (!seen.has(row.userId)) {
        if (seen.size === FACE_GALLERY_MAX_PEOPLE) {
          if (warn) {
            this.logger.warn(
              `La galería de rostros de un condominio superó el tope de ${FACE_GALLERY_MAX_PEOPLE} personas y se recortó`,
            );
          }
          return kept;
        }
        seen.add(row.userId);
      }
      kept.push(row);
    }
    return kept;
  }
}

/** Tope por fuente y persona, en el orden de prioridad de la galería. */
const SOURCE_PRIORITY: ReadonlyArray<{
  source: EnrollmentSource;
  perPerson: number;
  /** Si hay que recortar, se queda con los más recientes. */
  newestFirst: boolean;
}> = [
  { source: 'selfie', perPerson: MAX_ENROLLMENTS, newestFirst: false },
  {
    source: 'camera_confirmed',
    perPerson: MAX_CAMERA_CONFIRMED_PER_PERSON,
    newestFirst: true,
  },
  {
    source: 'selfie_derived',
    perPerson: MAX_DERIVED_PER_PERSON,
    newestFirst: true,
  },
];

/**
 * Agrupa por persona, con el tope de vectores por fuente y persona y sin
 * personas vacías. Dentro de una persona los vectores salen por prioridad
 * (selfies, de cámara, derivados). Con más de `FACE_GALLERY_MAX_VECTORS` en
 * total se descartan primero los derivados y luego los de cámara (más
 * antiguos primero): las selfies nunca se descartan por este tope.
 */
export function groupByPerson(
  rows: readonly EligibleEnrollmentRow[],
  maxVectors: number = FACE_GALLERY_MAX_VECTORS,
): FaceGalleryPerson[] {
  const bySource = new Map<
    string,
    Map<EnrollmentSource, EligibleEnrollmentRow[]>
  >();
  for (const row of rows) {
    if (!row.embedding) {
      continue;
    }
    const person =
      bySource.get(row.userId) ??
      new Map<EnrollmentSource, EligibleEnrollmentRow[]>();
    const list = person.get(row.source) ?? [];
    list.push(row);
    person.set(row.source, list);
    bySource.set(row.userId, person);
  }
  // Selfies primero para toda la galería: lo que sobre del tope va a las demás fuentes.
  const selected = new Map<string, Buffer[]>();
  let total = 0;
  for (const tier of SOURCE_PRIORITY) {
    for (const [userId, person] of bySource) {
      const list = person.get(tier.source) ?? [];
      const ordered = tier.newestFirst
        ? [...list].sort(
            (a, b) =>
              b.createdAt.getTime() - a.createdAt.getTime() ||
              (a.id < b.id ? 1 : -1),
          )
        : list;
      let room = tier.perPerson;
      if (tier.source !== 'selfie') {
        room = Math.min(room, Math.max(0, maxVectors - total));
      }
      const picked = ordered
        .slice(0, room)
        .map((row) => row.embedding)
        .filter((vector): vector is Buffer => vector !== undefined);
      total += picked.length;
      const vectors = selected.get(userId) ?? [];
      vectors.push(...picked);
      selected.set(userId, vectors);
    }
  }
  return [...selected.entries()].map(([userId, vectors]) => ({
    userId,
    vectors: vectors.map((vector) => vector.toString('base64')),
  }));
}
