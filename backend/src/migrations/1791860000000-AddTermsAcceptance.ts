import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Aceptación de los términos y condiciones de uso (Ley 21.719), junto con la
 * de la política de privacidad (`ResidentOnboarding1791770000000`):
 *
 *  - `user.termsAcceptedVersion` (varchar(10) NULL): versión aceptada
 *    (`^\d+\.\d+$`, mismo formato que `privacyPolicyAcceptedVersion`).
 *  - `user.termsAcceptedAt` (timestamptz NULL): cuándo la aceptó.
 *
 * Las cuentas existentes quedan en NULL: verán la pantalla de aceptación en su
 * próximo ingreso (es lo deseado). Idempotente (`IF NOT EXISTS` / `IF EXISTS`).
 */
export class AddTermsAcceptance1791860000000 implements MigrationInterface {
  name = 'AddTermsAcceptance1791860000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "termsAcceptedVersion" character varying(10)`,
    );
    await queryRunner.query(
      `ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "termsAcceptedAt" TIMESTAMP WITH TIME ZONE`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user" DROP COLUMN IF EXISTS "termsAcceptedAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "user" DROP COLUMN IF EXISTS "termsAcceptedVersion"`,
    );
  }
}
