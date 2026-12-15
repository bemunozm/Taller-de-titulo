import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Cambio de correo PROPIO con confirmación de la dirección nueva.
 *
 *  - Tabla `pending_email_changes`: a lo más un cambio pendiente por cuenta
 *    (`userId` único; pedir otro lo reemplaza). Guarda la dirección nueva, el
 *    SHA-256 del token del enlace (nunca el token), el vencimiento y la fecha
 *    de creación. FK a `user` con `ON DELETE CASCADE`. El `user.email` no
 *    cambia hasta que se confirma el enlace.
 *  - Auditoría: acciones `EMAIL_CHANGE_REQUEST|CONFIRM|CANCEL`, agregadas AL
 *    FINAL del tipo con `ADD VALUE IF NOT EXISTS` (re-ejecutable; desde
 *    Postgres 12 va dentro de la transacción mientras nada de esta migración
 *    use los valores nuevos).
 *
 * Idempotente (`IF NOT EXISTS`; la FK y las restricciones se revisan en el
 * catálogo). Los nombres de PK, UNIQUE, índice y FK son los que declara la
 * entidad (`PendingEmailChange`), así `migration:check` no ve diferencias.
 */
const AUDIT_EMAIL_CHANGE_ACTIONS = [
  'EMAIL_CHANGE_REQUEST',
  'EMAIL_CHANGE_CONFIRM',
  'EMAIL_CHANGE_CANCEL',
] as const;

export class PendingEmailChange1791810000000 implements MigrationInterface {
  name = 'PendingEmailChange1791810000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "pending_email_changes" (
         "id" uuid NOT NULL DEFAULT gen_random_uuid(),
         "userId" uuid NOT NULL,
         "newEmail" character varying(254) NOT NULL,
         "tokenHash" character varying(64) NOT NULL,
         "expiresAt" TIMESTAMP WITH TIME ZONE NOT NULL,
         "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
         CONSTRAINT "PK_pending_email_changes" PRIMARY KEY ("id"),
         CONSTRAINT "UQ_pending_email_changes_userId" UNIQUE ("userId"),
         CONSTRAINT "UQ_pending_email_changes_tokenHash" UNIQUE ("tokenHash")
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_pending_email_changes_expiresAt" ON "pending_email_changes" ("expiresAt")`,
    );
    await queryRunner.query(
      `DO $$
       BEGIN
         IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_pending_email_changes_userId_user') THEN
           ALTER TABLE "pending_email_changes"
             ADD CONSTRAINT "FK_pending_email_changes_userId_user"
             FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
         END IF;
       END
       $$`,
    );

    for (const action of AUDIT_EMAIL_CHANGE_ACTIONS) {
      await queryRunner.query(
        `ALTER TYPE "public"."audit_logs_action_enum" ADD VALUE IF NOT EXISTS '${action}'`,
      );
    }
  }

  /**
   * Revierte el esquema (descarta los cambios pendientes: la persona pide otro).
   * Los valores `EMAIL_CHANGE_*` del enum de auditoría NO se quitan: Postgres
   * no permite borrar un valor de un enum, y quitarlo exigiría recrear el tipo
   * y reescribir `audit_logs`. Un valor de más es inocuo (la migración `up` los
   * agrega con `IF NOT EXISTS`).
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "pending_email_changes" DROP CONSTRAINT IF EXISTS "FK_pending_email_changes_userId_user"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_pending_email_changes_expiresAt"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "pending_email_changes"`);
  }
}
