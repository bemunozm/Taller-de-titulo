import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Onboarding del residente, titular del hogar e invitaciones con aprobación:
 *
 *  - `families.headUserId` (uuid, null): titular del hogar, el miembro que
 *    puede pedir sumar a su propia familia. FK a `user` con `ON DELETE SET
 *    NULL`. Las familias existentes quedan sin titular (lo fija un
 *    administrador con `PATCH /families/:id/head` o `isHouseholdHead` al crear
 *    la cuenta).
 *  - `user.onboardingCompletedAt`, `user.privacyPolicyAcceptedVersion`,
 *    `user.privacyPolicyAcceptedAt`: avance del onboarding y aceptación de la
 *    política de privacidad. Quedan en `NULL` en las cuentas existentes: su
 *    dueño verá el onboarding en su próximo ingreso (es lo deseado).
 *  - `user.invitedByUserId` (uuid, null): titular que originó la cuenta (FK a
 *    `user`, `ON DELETE SET NULL`).
 *  - `user.householdResendCount`, `householdResendWindowStartedAt`,
 *    `householdResendWindowCount`: topes de los reenvíos de activación que
 *    hace el titular (3 por 24 h y 5 en total por cuenta).
 *  - Tabla `household_invitations`: solicitudes del titular para sumar a un
 *    familiar (un administrador las aprueba o rechaza). Índices parciales
 *    UNIQUE sobre las pendientes de una familia (correo y RUT): respaldo de la
 *    validación del servicio ante dos solicitudes simultáneas. TypeORM no
 *    expresa índices parciales ni por expresión: la entidad los declara con
 *    `synchronize: false` y esta migración los crea.
 *  - Auditoría: acciones `INVITATION_REQUEST|APPROVE|REJECT|CANCEL|EXPIRE` y
 *    `ACTIVATION_RESEND` (el titular reenvía la activación de un familiar),
 *    agregadas AL FINAL del tipo con `ADD VALUE IF NOT EXISTS` (re-ejecutable;
 *    desde Postgres 12 va dentro de la transacción mientras nada de esta
 *    migración use los valores nuevos).
 *
 * Idempotente donde es barato (`IF NOT EXISTS` / `IF EXISTS`; las FK y el
 * tipo enum se revisan en el catálogo). Los nombres de PK, FK e índices son
 * los que TypeORM calcula o los que declaran las entidades (así
 * `migration:check` no ve diferencias).
 */
export class ResidentOnboarding1791770000000 implements MigrationInterface {
  name = 'ResidentOnboarding1791770000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // --- user -------------------------------------------------------------
    await queryRunner.query(
      `ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "onboardingCompletedAt" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "privacyPolicyAcceptedVersion" character varying(10)`,
    );
    await queryRunner.query(
      `ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "privacyPolicyAcceptedAt" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "invitedByUserId" uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "householdResendCount" smallint NOT NULL DEFAULT '0'`,
    );
    await queryRunner.query(
      `ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "householdResendWindowStartedAt" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "householdResendWindowCount" smallint NOT NULL DEFAULT '0'`,
    );
    await this.addForeignKey(
      queryRunner,
      'user',
      'FK_user_invitedByUserId_user',
      'invitedByUserId',
      'user',
      'SET NULL',
    );

    // --- families ---------------------------------------------------------
    await queryRunner.query(
      `ALTER TABLE "families" ADD COLUMN IF NOT EXISTS "headUserId" uuid`,
    );
    await this.addForeignKey(
      queryRunner,
      'families',
      'FK_families_headUserId_user',
      'headUserId',
      'user',
      'SET NULL',
    );

    // --- household_invitations -------------------------------------------
    await queryRunner.query(
      `DO $$
       BEGIN
         IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'household_invitations_status_enum') THEN
           CREATE TYPE "public"."household_invitations_status_enum" AS ENUM('pending', 'approved', 'rejected', 'cancelled', 'expired');
         END IF;
       END
       $$`,
    );
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "household_invitations" (
         "id" uuid NOT NULL DEFAULT gen_random_uuid(),
         "organizationId" uuid NOT NULL,
         "familyId" uuid NOT NULL,
         "requestedById" uuid,
         "rut" character varying(12),
         "name" character varying(100),
         "email" character varying(254),
         "phone" character varying(20),
         "age" integer,
         "status" "public"."household_invitations_status_enum" NOT NULL DEFAULT 'pending',
         "decidedById" uuid,
         "decidedAt" TIMESTAMP WITH TIME ZONE,
         "rejectionReason" character varying(300),
         "createdUserId" uuid,
         "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
         "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
         CONSTRAINT "PK_0cdfc7104136992d26e6fe584d9" PRIMARY KEY ("id")
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_household_invitations_org_status" ON "household_invitations" ("organizationId", "status")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_household_invitations_family" ON "household_invitations" ("familyId")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_household_invitations_pending_email" ON "household_invitations" ("familyId", lower("email")) WHERE "status" = 'pending' AND "email" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_household_invitations_pending_rut" ON "household_invitations" ("familyId", upper(replace(replace("rut", '.', ''), '-', ''))) WHERE "status" = 'pending' AND "rut" IS NOT NULL`,
    );
    await this.addForeignKey(
      queryRunner,
      'household_invitations',
      'FK_household_invitations_family',
      'familyId',
      'families',
      'NO ACTION',
    );
    await this.addForeignKey(
      queryRunner,
      'household_invitations',
      'FK_household_invitations_requestedBy',
      'requestedById',
      'user',
      'SET NULL',
    );
    await this.addForeignKey(
      queryRunner,
      'household_invitations',
      'FK_household_invitations_decidedBy',
      'decidedById',
      'user',
      'SET NULL',
    );
    await this.addForeignKey(
      queryRunner,
      'household_invitations',
      'FK_household_invitations_createdUser',
      'createdUserId',
      'user',
      'SET NULL',
    );

    // --- Auditoría --------------------------------------------------------
    for (const action of AUDIT_INVITATION_ACTIONS) {
      await queryRunner.query(
        `ALTER TYPE "public"."audit_logs_action_enum" ADD VALUE IF NOT EXISTS '${action}'`,
      );
    }
  }

  /**
   * Revierte el esquema. Los valores `INVITATION_*` del enum de auditoría NO se
   * quitan: Postgres no permite borrar un valor de un enum, y quitarlo exigiría
   * recrear el tipo y reescribir `audit_logs`. Un valor de más es inocuo (la
   * migración `up` los agrega con `IF NOT EXISTS`).
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_household_invitations_pending_rut"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_household_invitations_pending_email"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_household_invitations_family"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_household_invitations_org_status"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "household_invitations"`);
    await queryRunner.query(
      `DROP TYPE IF EXISTS "public"."household_invitations_status_enum"`,
    );
    await queryRunner.query(
      `ALTER TABLE "families" DROP CONSTRAINT IF EXISTS "FK_families_headUserId_user"`,
    );
    await queryRunner.query(
      `ALTER TABLE "families" DROP COLUMN IF EXISTS "headUserId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "user" DROP CONSTRAINT IF EXISTS "FK_user_invitedByUserId_user"`,
    );
    for (const column of [
      'householdResendWindowCount',
      'householdResendWindowStartedAt',
      'householdResendCount',
      'invitedByUserId',
      'privacyPolicyAcceptedAt',
      'privacyPolicyAcceptedVersion',
      'onboardingCompletedAt',
    ]) {
      await queryRunner.query(
        `ALTER TABLE "user" DROP COLUMN IF EXISTS "${column}"`,
      );
    }
  }

  /** FK idempotente: se revisa `pg_constraint` por nombre. */
  private async addForeignKey(
    queryRunner: QueryRunner,
    table: string,
    constraint: string,
    column: string,
    referencedTable: string,
    onDelete: 'SET NULL' | 'NO ACTION',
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

const AUDIT_INVITATION_ACTIONS = [
  'INVITATION_REQUEST',
  'INVITATION_APPROVE',
  'INVITATION_REJECT',
  'INVITATION_CANCEL',
  'INVITATION_EXPIRE',
  'ACTIVATION_RESEND',
] as const;
