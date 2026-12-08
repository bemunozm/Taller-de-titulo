import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Ciclo de vida de las cuentas (rediseño de Usuarios):
 *
 *  - `deletedById`: quién deshabilitó la cuenta ("Deshabilitada el … por …").
 *    Las cuentas ya deshabilitadas quedan en `NULL` (no se puede reconstruir).
 *  - `activationEmailSentAt`: último correo de activación enviado (alta o
 *    reenvío); `NULL` en las cuentas anteriores.
 *  - `activatedAt`: cuándo la persona definió su contraseña; `NULL` en las
 *    cuentas activadas antes de esta migración.
 *
 * Sin FK en `deletedById` (trazabilidad, como `visits.deletedById`). Los
 * índices UNIQUE de email, RUT y teléfono NO cambian: better-auth busca por
 * email y una cuenta deshabilitada conserva sus datos (y por tanto los
 * reserva) hasta que la retención la anonimiza.
 *
 * Idempotente (`IF NOT EXISTS` / `IF EXISTS`).
 */
export class UserLifecycleColumns1791742000000 implements MigrationInterface {
  name = 'UserLifecycleColumns1791742000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "deletedById" uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "activationEmailSentAt" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "activatedAt" TIMESTAMP WITH TIME ZONE`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user" DROP COLUMN IF EXISTS "activatedAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "user" DROP COLUMN IF EXISTS "activationEmailSentAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "user" DROP COLUMN IF EXISTS "deletedById"`,
    );
  }
}
