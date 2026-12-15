import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Borra el permiso huérfano `biometrics.pilot`.
 *
 * Un PR ya revertido lo sembró en producción; el código ya no lo declara (no
 * está en `DEFAULT_PERMISSIONS`), así que no se vuelve a crear. Quedó la fila
 * de `permission`, enlazada en `role_permissions_permission` (FK
 * `FK_bfbc9e263d4cea6d7a8c9eb3ad2`, `ON DELETE NO ACTION`) a roles, por lo que
 * la API no puede borrarla.
 *
 * `up`: borra primero los enlaces de la tabla de unión y luego el permiso, por
 * nombre. Idempotente: si no existe (base nueva o ya limpiada) no hace nada.
 * No toca roles (los roles que lo tenían, incluso con borrado lógico, quedan).
 *
 * `down`: no-op. El permiso ya no existe en el código y no se recrea.
 */
export class DropFacePilotPermission1791800000000
  implements MigrationInterface
{
  name = 'DropFacePilotPermission1791800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM "role_permissions_permission"
        WHERE "permissionId" IN (
          SELECT "id" FROM "permission" WHERE "name" = 'biometrics.pilot'
        )`,
    );
    await queryRunner.query(
      `DELETE FROM "permission" WHERE "name" = 'biometrics.pilot'`,
    );
  }

  public down(): Promise<void> {
    // Intencionalmente vacío: el permiso fue retirado del código.
    return Promise.resolve();
  }
}
