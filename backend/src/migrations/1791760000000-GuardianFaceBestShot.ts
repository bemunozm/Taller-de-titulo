import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Modulo de rostro del Guardian, nivel `bestshot` (mejor foto del rostro):
 *
 *  - `camera.guardianFaceMode` ('off' | 'bestshot'; 'off' por defecto, asi
 *    ninguna camara existente cambia de comportamiento). Lo valida
 *    `UpdateGuardianFaceDto`; la lista de niveles crecera en una fase posterior.
 *  - `pedestrian_passages.faceKey`: clave en R2 del recorte del rostro.
 *  - `pedestrian_passages.faceQuality`: calidad 0..1 del rostro elegido.
 *
 * Todo nullable o con default constante: solo metadatos, sin reescribir filas.
 */
export class GuardianFaceBestShot1791760000000 implements MigrationInterface {
  name = 'GuardianFaceBestShot1791760000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "camera" ADD "guardianFaceMode" character varying(16) NOT NULL DEFAULT 'off'`,
    );
    await queryRunner.query(
      `ALTER TABLE "pedestrian_passages" ADD "faceKey" character varying(512)`,
    );
    await queryRunner.query(
      `ALTER TABLE "pedestrian_passages" ADD "faceQuality" double precision`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "pedestrian_passages" DROP COLUMN "faceQuality"`,
    );
    await queryRunner.query(
      `ALTER TABLE "pedestrian_passages" DROP COLUMN "faceKey"`,
    );
    await queryRunner.query(
      `ALTER TABLE "camera" DROP COLUMN "guardianFaceMode"`,
    );
  }
}
