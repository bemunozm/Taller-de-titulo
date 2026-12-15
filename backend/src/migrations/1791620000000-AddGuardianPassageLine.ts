import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Línea de paso de la bitácora peatonal del Guardián: `camera.guardianPassageLine`
 * (jsonb, nullable; `null` = la cámara no lleva bitácora). Forma
 * `{ from, to, exitSide }`, la misma de `lprSettings.directionLine`; la valida
 * `UpdateGuardianPassageLineDto`. Solo metadatos (columna nullable sin
 * default): las cámaras existentes quedan sin bitácora y siguen funcionando.
 */
export class AddGuardianPassageLine1791620000000 implements MigrationInterface {
  name = 'AddGuardianPassageLine1791620000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "camera" ADD "guardianPassageLine" jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "camera" DROP COLUMN "guardianPassageLine"`,
    );
  }
}
