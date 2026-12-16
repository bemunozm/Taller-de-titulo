import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Precisión del reconocimiento facial en sombra (`backend/src/biometrics`):
 *
 *  1. Auditoría de recortes: tabla `pedestrian_passage_face_shots` (hasta 5
 *     recortes alineados 112x112 por paso, con sus metadatos numéricos). Tabla
 *     aparte (y no un jsonb en el paso) porque cada recorte es un OBJETO de R2
 *     con su clave: el barrido de retención y el borrado de cámara trabajan
 *     por clave, y el borrado al revocar necesita marcar filas (`purgeAt`).
 *     FK al paso con `ON DELETE CASCADE`; UNIQUE (paso, posición).
 *  2. `face_identifications`: `aggregation` (vote | mean | topk), `crops` (jsonb: a
 *     quién se parecía cada recorte y con qué puntaje) y `cameraLearnedAt`
 *     (cuándo se aprendió de la confirmación; NULL = pendiente). Las filas ya
 *     confirmadas se marcan como aprendidas para que el barrido no reprocese
 *     historia.
 *  3. `face_enrollments`: pose `camera` y fuentes `camera_confirmed` (recorte de
 *     la cámara confirmado por un revisor) y `selfie_derived` (vector derivado
 *     de las propias selfies), más `sourcePassageId` (paso de donde salió un
 *     vector de cámara, para retirarlo si el revisor corrige). El UNIQUE de
 *     "una pose activa por persona" pasa a aplicar SOLO a `source = 'selfie'`.
 *     El trigger de la base deja de exigir `photoKey` a los derivados (no
 *     tienen imagen propia): sigue exigiendo vector de 2048 bytes y
 *     consentimiento vigente a TODA fila activa.
 *  4. Auditoría: acciones FACE_CAMERA_LEARN, FACE_CAMERA_RETRACT y
 *     FACE_DERIVED_GENERATE (ADD VALUE IF NOT EXISTS; no se usan en esta
 *     migración).
 *
 * `up` es idempotente (`IF NOT EXISTS` / `IF EXISTS`). Los nombres de PK, FK e
 * índices son los de las entidades: `migration:check` no ve diferencias. Los
 * valores de enum no se pueden quitar en Postgres: `down` los deja (inocuos),
 * pero BORRA las filas de las fuentes nuevas (son derivadas; si se dejaran, el
 * código anterior las contaría como selfies y las entregaría en la galería).
 * Los objetos de R2 de esas filas quedan huérfanos bajo `users/{id}/face/` y
 * los barre la próxima purga de la persona.
 */
export class FaceAccuracy1791900000000 implements MigrationInterface {
  name = 'FaceAccuracy1791900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // --- enums (valores nuevos al final; no se usan en esta transacción) ----
    await queryRunner.query(
      `ALTER TYPE "public"."face_enrollments_pose_enum" ADD VALUE IF NOT EXISTS 'camera'`,
    );
    await queryRunner.query(
      `ALTER TYPE "public"."face_enrollments_source_enum" ADD VALUE IF NOT EXISTS 'camera_confirmed'`,
    );
    await queryRunner.query(
      `ALTER TYPE "public"."face_enrollments_source_enum" ADD VALUE IF NOT EXISTS 'selfie_derived'`,
    );
    for (const action of AUDIT_ACTIONS) {
      await queryRunner.query(
        `ALTER TYPE "public"."audit_logs_action_enum" ADD VALUE IF NOT EXISTS '${action}'`,
      );
    }

    // --- face_enrollments -----------------------------------------------------
    await queryRunner.query(
      `ALTER TABLE "face_enrollments" ADD COLUMN IF NOT EXISTS "sourcePassageId" uuid`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_face_enrollments_active_pose"`,
    );
    // 'selfie' es un valor ANTIGUO del enum: se puede usar en esta transacción.
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_face_enrollments_active_pose" ON "face_enrollments" ("userId", "organizationId", "pose") WHERE "deletedAt" IS NULL AND "source" = 'selfie'`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_face_enrollments_source_passage" ON "face_enrollments" ("sourcePassageId") WHERE "sourcePassageId" IS NOT NULL`,
    );
    await queryRunner.query(GUARD_FUNCTION_NEW);

    // --- face_identifications ---------------------------------------------------
    await queryRunner.query(
      `ALTER TABLE "face_identifications" ADD COLUMN IF NOT EXISTS "aggregation" character varying(8)`,
    );
    await queryRunner.query(
      `ALTER TABLE "face_identifications" ADD COLUMN IF NOT EXISTS "crops" jsonb`,
    );
    const hadLearnedAt = await queryRunner.hasColumn(
      'face_identifications',
      'cameraLearnedAt',
    );
    await queryRunner.query(
      `ALTER TABLE "face_identifications" ADD COLUMN IF NOT EXISTS "cameraLearnedAt" TIMESTAMP WITH TIME ZONE`,
    );
    if (!hadLearnedAt) {
      // Lo confirmado antes de esta entrega no tiene recortes: nada que aprender.
      await queryRunner.query(
        `UPDATE "face_identifications" SET "cameraLearnedAt" = now() WHERE "reviewOutcome" = 'confirmed'`,
      );
    }
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_face_identifications_learn_pending" ON "face_identifications" ("reviewedAt") WHERE "reviewOutcome" = 'confirmed' AND "cameraLearnedAt" IS NULL`,
    );

    // --- pedestrian_passage_face_shots -------------------------------------------
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "pedestrian_passage_face_shots" (
         "id" uuid NOT NULL DEFAULT gen_random_uuid(),
         "organizationId" uuid NOT NULL,
         "passageId" uuid NOT NULL,
         "position" smallint NOT NULL,
         "key" character varying(512) NOT NULL,
         "quality" double precision NOT NULL,
         "detScore" double precision,
         "norm" double precision,
         "dt" double precision,
         "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
         "purgeAt" TIMESTAMP WITH TIME ZONE,
         CONSTRAINT "PK_passage_face_shots" PRIMARY KEY ("id")
       )`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_passage_face_shots_passage_position" ON "pedestrian_passage_face_shots" ("passageId", "position")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_passage_face_shots_created" ON "pedestrian_passage_face_shots" ("createdAt")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_passage_face_shots_purge_pending" ON "pedestrian_passage_face_shots" ("purgeAt") WHERE "purgeAt" IS NOT NULL`,
    );
    await queryRunner.query(
      `DO $$
       BEGIN
         IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_passage_face_shots_passage') THEN
           ALTER TABLE "pedestrian_passage_face_shots"
             ADD CONSTRAINT "FK_passage_face_shots_passage"
             FOREIGN KEY ("passageId") REFERENCES "pedestrian_passages"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
         END IF;
       END
       $$`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TABLE IF EXISTS "pedestrian_passage_face_shots"`,
    );

    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_face_identifications_learn_pending"`,
    );
    await queryRunner.query(
      `ALTER TABLE "face_identifications" DROP COLUMN IF EXISTS "cameraLearnedAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "face_identifications" DROP COLUMN IF EXISTS "crops"`,
    );
    await queryRunner.query(
      `ALTER TABLE "face_identifications" DROP COLUMN IF EXISTS "aggregation"`,
    );

    // Las fuentes nuevas no existen para el código anterior: se descartan.
    // (El trigger solo vigila INSERT/UPDATE: el DELETE no lo dispara.)
    await queryRunner.query(
      `DELETE FROM "face_enrollments" WHERE "source"::text IN ('camera_confirmed', 'selfie_derived', 'camera') OR "pose"::text = 'camera'`,
    );
    await queryRunner.query(GUARD_FUNCTION_OLD);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_face_enrollments_source_passage"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_face_enrollments_active_pose"`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_face_enrollments_active_pose" ON "face_enrollments" ("userId", "organizationId", "pose") WHERE "deletedAt" IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "face_enrollments" DROP COLUMN IF EXISTS "sourcePassageId"`,
    );
  }
}

const AUDIT_ACTIONS = [
  'FACE_CAMERA_LEARN',
  'FACE_CAMERA_RETRACT',
  'FACE_DERIVED_GENERATE',
] as const;

/** Trigger: toda fila activa lleva vector de 2048 bytes y consentimiento vigente; el recorte, salvo en los derivados. */
const GUARD_FUNCTION_NEW = `CREATE OR REPLACE FUNCTION "face_enrollments_guard"() RETURNS trigger AS $fn$
       BEGIN
         IF NEW."deletedAt" IS NULL THEN
           IF NEW."embedding" IS NULL OR octet_length(NEW."embedding") <> 2048
              OR (NEW."photoKey" IS NULL AND NEW."source"::text <> 'selfie_derived') THEN
             RAISE EXCEPTION 'Una pose activa necesita un vector de 2048 bytes y su recorte'
               USING ERRCODE = '23514';
           END IF;
           PERFORM 1 FROM "biometric_consents"
            WHERE "id" = NEW."consentId" AND "userId" = NEW."userId"
              AND "organizationId" = NEW."organizationId" AND "revokedAt" IS NULL
              FOR SHARE;
           IF NOT FOUND THEN
             RAISE EXCEPTION 'No puede haber una pose activa sin un consentimiento biometrico vigente'
               USING ERRCODE = '23514';
           END IF;
         END IF;
         RETURN NEW;
       END
       $fn$ LANGUAGE plpgsql`;

/** La función original (migración Biometrics), para el `down`. */
const GUARD_FUNCTION_OLD = `CREATE OR REPLACE FUNCTION "face_enrollments_guard"() RETURNS trigger AS $fn$
       BEGIN
         IF NEW."deletedAt" IS NULL THEN
           IF NEW."embedding" IS NULL OR octet_length(NEW."embedding") <> 2048 OR NEW."photoKey" IS NULL THEN
             RAISE EXCEPTION 'Una pose activa necesita un vector de 2048 bytes y su recorte'
               USING ERRCODE = '23514';
           END IF;
           PERFORM 1 FROM "biometric_consents"
            WHERE "id" = NEW."consentId" AND "userId" = NEW."userId"
              AND "organizationId" = NEW."organizationId" AND "revokedAt" IS NULL
              FOR SHARE;
           IF NOT FOUND THEN
             RAISE EXCEPTION 'No puede haber una pose activa sin un consentimiento biometrico vigente'
               USING ERRCODE = '23514';
           END IF;
         END IF;
         RETURN NEW;
       END
       $fn$ LANGUAGE plpgsql`;
