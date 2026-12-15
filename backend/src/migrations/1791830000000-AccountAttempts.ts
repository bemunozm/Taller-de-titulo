import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Contadores de intentos por cuenta, persistentes y compartidos entre rutas e
 * instancias (tabla `account_attempts`, entidad `AccountAttempt`).
 *
 * Sirve al tope de contraseñas incorrectas (5 en 15 minutos, compartido por
 * `POST /auth/email-change`, `/auth/update-password` y `/auth/check-password`)
 * y al de pedidos de cambio de correo (3 por hora). Antes eran contadores en
 * memoria de cada proceso: se reiniciaban con cada despliegue y sumaban uno por
 * ruta e instancia.
 *
 * Idempotente (`IF NOT EXISTS`; la FK se revisa en el catálogo). Los nombres de
 * PK, índice y FK son los que declara la entidad, así `migration:check` no ve
 * diferencias.
 */
export class AccountAttempts1791830000000 implements MigrationInterface {
  name = 'AccountAttempts1791830000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "account_attempts" (
         "id" uuid NOT NULL DEFAULT gen_random_uuid(),
         "userId" uuid NOT NULL,
         "kind" character varying(40) NOT NULL,
         "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
         CONSTRAINT "PK_account_attempts" PRIMARY KEY ("id")
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_account_attempts_userId_kind_createdAt" ON "account_attempts" ("userId", "kind", "createdAt")`,
    );
    await queryRunner.query(
      `DO $$
       BEGIN
         IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_account_attempts_userId_user') THEN
           ALTER TABLE "account_attempts"
             ADD CONSTRAINT "FK_account_attempts_userId_user"
             FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
         END IF;
       END
       $$`,
    );
  }

  /** Revierte el esquema (los contadores empiezan de cero al volver a subirla). */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "account_attempts" DROP CONSTRAINT IF EXISTS "FK_account_attempts_userId_user"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_account_attempts_userId_kind_createdAt"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "account_attempts"`);
  }
}
