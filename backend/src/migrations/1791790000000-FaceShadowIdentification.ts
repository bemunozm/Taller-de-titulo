import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Identificación facial en sombra (entrega 3.C, `backend/src/biometrics`,
 * docs/modulos/biometria.md):
 *
 *  - Tabla `face_identifications`: el resultado de comparar a quien cruzó el
 *    acceso peatonal contra los rostros registrados. Una fila por paso
 *    (`passageId` UNIQUE, FK `ON DELETE CASCADE`: sin paso no hay identidad).
 *    Las columnas de persona (`matchedUserId`,
 *    `confirmedUserId`, `reviewedById`; NO hay "candidato": de quien no se
 *    identifica no se guarda a quién se parecía) son FK a `user` `ON DELETE SET NULL`;
 *    además la purga biométrica BORRA las filas donde la persona es
 *    `matchedUserId` o `confirmedUserId` (misma transacción) y deja en NULL
 *    `reviewedById` al anonimizar al revisor.
 *    `score`/`margin` van crudos para poder recalcular con otro umbral. Sin
 *    vectores. Las filas se borran a `RETENTION_IMAGES_DAYS` (barrido
 *    `faceIdentifications` de `backend/src/privacy`).
 *  - Auditoría: acción `FACE_IDENTIFICATION_REVIEW` al final del enum con
 *    `ADD VALUE IF NOT EXISTS` (re-ejecutable; no se usa dentro de esta
 *    migración).
 *
 * Idempotente donde es barato (`IF NOT EXISTS`; las FK se revisan en el
 * catálogo). Los nombres de PK, FK e índices son los que declara la entidad,
 * así `migration:check` no ve diferencias.
 */
export class FaceShadowIdentification1791790000000
  implements MigrationInterface
{
  name = 'FaceShadowIdentification1791790000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "face_identifications" (
         "id" uuid NOT NULL DEFAULT gen_random_uuid(),
         "organizationId" uuid NOT NULL,
         "passageId" uuid NOT NULL,
         "cameraId" uuid NOT NULL,
         "matchedUserId" uuid,
         "score" double precision,
         "margin" double precision,
         "votes" integer NOT NULL,
         "frames" integer NOT NULL,
         "reason" character varying(32) NOT NULL,
         "model" character varying(64) NOT NULL,
         "galleryVersion" character varying(64) NOT NULL,
         "threshold" double precision NOT NULL,
         "minMargin" double precision NOT NULL,
         "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
         "reviewOutcome" character varying(16),
         "confirmedUserId" uuid,
         "reviewedById" uuid,
         "reviewedAt" TIMESTAMP WITH TIME ZONE,
         CONSTRAINT "PK_face_identifications" PRIMARY KEY ("id")
       )`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_face_identifications_passage" ON "face_identifications" ("passageId")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_face_identifications_org_created" ON "face_identifications" ("organizationId", "createdAt")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_face_identifications_matched" ON "face_identifications" ("matchedUserId")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_face_identifications_confirmed" ON "face_identifications" ("confirmedUserId")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_face_identifications_reviewed_by" ON "face_identifications" ("reviewedById")`,
    );
    await this.addForeignKey(
      queryRunner,
      'FK_face_identifications_passage',
      'passageId',
      'pedestrian_passages',
      'CASCADE',
    );
    await this.addForeignKey(
      queryRunner,
      'FK_face_identifications_matched_user',
      'matchedUserId',
      'user',
      'SET NULL',
    );
    await this.addForeignKey(
      queryRunner,
      'FK_face_identifications_confirmed_user',
      'confirmedUserId',
      'user',
      'SET NULL',
    );
    await this.addForeignKey(
      queryRunner,
      'FK_face_identifications_reviewed_by',
      'reviewedById',
      'user',
      'SET NULL',
    );

    await queryRunner.query(
      `ALTER TYPE "public"."audit_logs_action_enum" ADD VALUE IF NOT EXISTS 'FACE_IDENTIFICATION_REVIEW'`,
    );
  }

  /**
   * Revierte el esquema (descarta los resultados de identificación en sombra,
   * que son derivados y se pueden volver a generar). El valor del enum de
   * auditoría `FACE_IDENTIFICATION_REVIEW` NO se quita: Postgres no permite
   * borrar un valor de un enum y un valor de más es inocuo (`up` lo agrega con
   * `IF NOT EXISTS`).
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "face_identifications"`);
  }

  /** FK idempotente: se revisa `pg_constraint` por nombre. */
  private async addForeignKey(
    queryRunner: QueryRunner,
    constraint: string,
    column: string,
    referencedTable: string,
    onDelete: 'SET NULL' | 'CASCADE',
  ): Promise<void> {
    await queryRunner.query(
      `DO $$
       BEGIN
         IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${constraint}') THEN
           ALTER TABLE "face_identifications"
             ADD CONSTRAINT "${constraint}"
             FOREIGN KEY ("${column}") REFERENCES "${referencedTable}"("id")
             ON DELETE ${onDelete} ON UPDATE NO ACTION;
         END IF;
       END
       $$`,
    );
  }
}
