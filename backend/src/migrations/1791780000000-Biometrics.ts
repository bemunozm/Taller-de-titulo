import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Consentimiento biométrico y enrolamiento del rostro del residente
 * (`backend/src/biometrics`, docs/modulos/biometria.md):
 *
 *  - Tabla `biometric_consents`: un consentimiento por persona, condominio y
 *    versión del texto, con la evidencia de lo aceptado (`textSha256`,
 *    `ageAtGrant`, `ip`, `userAgent`) y el contador de fotos rechazadas
 *    (`rejectedCount`, `rejectedWindowStartedAt`, `lastRejectedAt`). Las filas
 *    nunca se borran: revocar fija `revokedAt`, quién y por qué
 *    (`revokeReason`). UNIQUE parcial: un solo consentimiento vigente
 *    (`revokedAt IS NULL`) por persona Y condominio. La FK de las poses al
 *    consentimiento es RESTRICT; el `down` se niega a correr con recortes vivos.
 *  - Tabla `face_enrollments`: una pose del rostro (vector `bytea` de 2048
 *    bytes + clave R2 del recorte alineado). "Purgar" = `embedding` y
 *    `photoKey` en NULL + `deletedAt`/`purgedAt`; la fila queda como rastro.
 *    UNIQUE parcial: una pose activa por persona y pose. Índice parcial de las
 *    filas dadas de baja cuyo recorte sigue en R2 (barrido de retención).
 *  - La regla dura "no existe una pose ACTIVA sin consentimiento vigente" va
 *    también en la base, con dos triggers: uno al insertar o cambiar una pose
 *    activa (exige vector de 2048 bytes, recorte y un consentimiento vigente
 *    de la misma persona, que bloquea con `FOR SHARE`) y uno DIFERIDO
 *    (al confirmar) que rechaza un consentimiento revocado con poses activas.
 *    TypeORM no expresa triggers ni índices parciales: las entidades declaran
 *    los índices con `synchronize: false` y esta migración crea todo.
 *  - Auditoría: módulo `BIOMETRICS` y acciones `CONSENT_GRANT`,
 *    `CONSENT_REVOKE`, `FACE_ENROLL` y `FACE_DELETE`, agregados AL FINAL de
 *    los tipos con `ADD VALUE IF NOT EXISTS` (re-ejecutable; no se usan dentro
 *    de esta migración).
 *
 * Idempotente donde es barato (`IF NOT EXISTS` / `IF EXISTS`; tipos y FK se
 * revisan en el catálogo). Los nombres de PK, FK e índices son los que
 * declaran las entidades, así `migration:check` no ve diferencias.
 */
export class Biometrics1791780000000 implements MigrationInterface {
  name = 'Biometrics1791780000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // --- tipos enum ---------------------------------------------------------
    await this.createEnum(queryRunner, 'biometric_consents_revokereason_enum', [
      'self',
      'admin_on_request',
      'account_disabled',
      'erasure',
      'text_changed',
      'underage',
      'inactive',
    ]);
    await this.createEnum(queryRunner, 'face_enrollments_pose_enum', [
      'front',
      'left',
      'right',
      'down',
      'up',
    ]);
    await this.createEnum(queryRunner, 'face_enrollments_source_enum', [
      'selfie',
      'camera',
    ]);

    // --- biometric_consents ---------------------------------------------------
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "biometric_consents" (
         "id" uuid NOT NULL DEFAULT gen_random_uuid(),
         "organizationId" uuid NOT NULL,
         "userId" uuid NOT NULL,
         "textVersion" character varying(16) NOT NULL,
         "textSha256" character varying(64) NOT NULL,
         "adultDeclared" boolean NOT NULL DEFAULT false,
         "ageAtGrant" integer,
         "ip" character varying(64),
         "userAgent" character varying(300),
         "grantedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
         "revokedAt" TIMESTAMP WITH TIME ZONE,
         "revokedById" uuid,
         "revokeReason" "public"."biometric_consents_revokereason_enum",
         "rejectedCount" integer NOT NULL DEFAULT 0,
         "rejectedWindowStartedAt" TIMESTAMP WITH TIME ZONE,
         "lastRejectedAt" TIMESTAMP WITH TIME ZONE,
         "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
         "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
         CONSTRAINT "PK_biometric_consents" PRIMARY KEY ("id")
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_biometric_consents_org_user" ON "biometric_consents" ("organizationId", "userId")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_biometric_consents_active_user_org" ON "biometric_consents" ("userId", "organizationId") WHERE "revokedAt" IS NULL`,
    );
    await this.addForeignKey(
      queryRunner,
      'biometric_consents',
      'FK_biometric_consents_user',
      'userId',
      'user',
      'CASCADE',
    );
    await this.addForeignKey(
      queryRunner,
      'biometric_consents',
      'FK_biometric_consents_revokedBy',
      'revokedById',
      'user',
      'SET NULL',
    );

    // --- face_enrollments -----------------------------------------------------
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "face_enrollments" (
         "id" uuid NOT NULL DEFAULT gen_random_uuid(),
         "organizationId" uuid NOT NULL,
         "userId" uuid NOT NULL,
         "consentId" uuid NOT NULL,
         "pose" "public"."face_enrollments_pose_enum" NOT NULL,
         "embedding" bytea,
         "model" character varying(64) NOT NULL,
         "photoKey" character varying(512),
         "quality" double precision NOT NULL,
         "source" "public"."face_enrollments_source_enum" NOT NULL DEFAULT 'selfie',
         "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
         "deletedAt" TIMESTAMP WITH TIME ZONE,
         "purgedAt" TIMESTAMP WITH TIME ZONE,
         CONSTRAINT "PK_face_enrollments" PRIMARY KEY ("id")
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_face_enrollments_user" ON "face_enrollments" ("userId")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_face_enrollments_consent" ON "face_enrollments" ("consentId")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_face_enrollments_active_pose" ON "face_enrollments" ("userId", "organizationId", "pose") WHERE "deletedAt" IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_face_enrollments_pending_purge" ON "face_enrollments" ("deletedAt") WHERE "deletedAt" IS NOT NULL AND "photoKey" IS NOT NULL`,
    );
    await this.addForeignKey(
      queryRunner,
      'face_enrollments',
      'FK_face_enrollments_user',
      'userId',
      'user',
      'CASCADE',
    );
    await this.addForeignKey(
      queryRunner,
      'face_enrollments',
      'FK_face_enrollments_consent',
      'consentId',
      'biometric_consents',
      'RESTRICT',
    );

    // --- reglas duras en la base ---------------------------------------------
    await queryRunner.query(
      `CREATE OR REPLACE FUNCTION "face_enrollments_guard"() RETURNS trigger AS $fn$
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
       $fn$ LANGUAGE plpgsql`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "TRG_face_enrollments_guard" ON "face_enrollments"`,
    );
    await queryRunner.query(
      `CREATE TRIGGER "TRG_face_enrollments_guard"
         BEFORE INSERT OR UPDATE OF "deletedAt", "embedding", "photoKey", "consentId", "userId", "organizationId"
         ON "face_enrollments" FOR EACH ROW EXECUTE FUNCTION "face_enrollments_guard"()`,
    );
    await queryRunner.query(
      `CREATE OR REPLACE FUNCTION "biometric_consents_guard"() RETURNS trigger AS $fn$
       BEGIN
         IF NEW."revokedAt" IS NOT NULL AND EXISTS (
           SELECT 1 FROM "face_enrollments" WHERE "consentId" = NEW."id" AND "deletedAt" IS NULL
         ) THEN
           RAISE EXCEPTION 'Un consentimiento biometrico no puede quedar revocado con poses activas'
             USING ERRCODE = '23514';
         END IF;
         RETURN NULL;
       END
       $fn$ LANGUAGE plpgsql`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "TRG_biometric_consents_guard" ON "biometric_consents"`,
    );
    await queryRunner.query(
      `CREATE CONSTRAINT TRIGGER "TRG_biometric_consents_guard"
         AFTER INSERT OR UPDATE OF "revokedAt" ON "biometric_consents"
         DEFERRABLE INITIALLY DEFERRED
         FOR EACH ROW EXECUTE FUNCTION "biometric_consents_guard"()`,
    );

    // --- Auditoría ----------------------------------------------------------
    await queryRunner.query(
      `ALTER TYPE "public"."audit_logs_module_enum" ADD VALUE IF NOT EXISTS 'BIOMETRICS'`,
    );
    for (const action of AUDIT_BIOMETRIC_ACTIONS) {
      await queryRunner.query(
        `ALTER TYPE "public"."audit_logs_action_enum" ADD VALUE IF NOT EXISTS '${action}'`,
      );
    }
  }

  /**
   * Revierte el esquema (descarta TODA la biometría registrada). Los valores
   * del enum de auditoría (`BIOMETRICS`, `CONSENT_*`, `FACE_*`) NO se quitan:
   * Postgres no permite borrar un valor de un enum, y quitarlo exigiría
   * recrear el tipo y reescribir `audit_logs`. Un valor de más es inocuo (la
   * migración `up` los agrega con `IF NOT EXISTS`).
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    // Revertir borra la tabla: un recorte con objeto vivo en R2 quedaría
    // huérfano para siempre (sin fila no hay quién lo encuentre). Se exige
    // purgar antes (revocar los consentimientos y dejar correr la retención).
    const [{ pending }] = (await queryRunner.query(
      `SELECT count(*)::int AS "pending" FROM "face_enrollments" WHERE "photoKey" IS NOT NULL`,
    )) as Array<{ pending: number }>;
    if (pending > 0) {
      throw new Error(
        `No se puede revertir la migración Biometrics: hay ${pending} recorte(s) de rostro con objeto en el almacenamiento. Revoca los consentimientos (o espera al barrido de retención) hasta que no quede ninguno y reintenta.`,
      );
    }
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "TRG_biometric_consents_guard" ON "biometric_consents"`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "TRG_face_enrollments_guard" ON "face_enrollments"`,
    );
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS "biometric_consents_guard"()`,
    );
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS "face_enrollments_guard"()`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "face_enrollments"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "biometric_consents"`);
    await queryRunner.query(
      `DROP TYPE IF EXISTS "public"."face_enrollments_source_enum"`,
    );
    await queryRunner.query(
      `DROP TYPE IF EXISTS "public"."face_enrollments_pose_enum"`,
    );
    await queryRunner.query(
      `DROP TYPE IF EXISTS "public"."biometric_consents_revokereason_enum"`,
    );
  }

  /** Crea un tipo enum si no existe (se revisa el catálogo). */
  private async createEnum(
    queryRunner: QueryRunner,
    name: string,
    values: readonly string[],
  ): Promise<void> {
    const list = values.map((value) => `'${value}'`).join(', ');
    await queryRunner.query(
      `DO $$
       BEGIN
         IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = '${name}') THEN
           CREATE TYPE "public"."${name}" AS ENUM(${list});
         END IF;
       END
       $$`,
    );
  }

  /** FK idempotente: se revisa `pg_constraint` por nombre. */
  private async addForeignKey(
    queryRunner: QueryRunner,
    table: string,
    constraint: string,
    column: string,
    referencedTable: string,
    onDelete: 'SET NULL' | 'CASCADE' | 'RESTRICT',
  ): Promise<void> {
    await queryRunner.query(
      `DO $$
       BEGIN
         IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${constraint}') THEN
           ALTER TABLE "${table}"
             ADD CONSTRAINT "${constraint}"
             FOREIGN KEY ("${column}") REFERENCES "${referencedTable}"("id")
             ON DELETE ${onDelete} ON UPDATE NO ACTION;
         END IF;
       END
       $$`,
    );
  }
}

const AUDIT_BIOMETRIC_ACTIONS = [
  'CONSENT_GRANT',
  'CONSENT_REVOKE',
  'FACE_ENROLL',
  'FACE_DELETE',
  'FACE_ENROLL_REJECTED_BURST',
] as const;
