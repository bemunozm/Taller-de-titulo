import { randomInt } from 'node:crypto';
import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Código corto escrito de la visita (`visits.shortCode`): la alternativa
 * tecleable al QR (hash de 32 caracteres).
 *
 *  - Columna `varchar(8)` nullable + índice único `UQ_visits_shortCode`.
 *  - Relleno para las visitas que ya tienen `qrCode` y no tienen código corto
 *    (las solicitudes sin aprobar no tienen QR, así que tampoco código). Los
 *    códigos se generan aquí con un generador criptográfico (son una
 *    credencial) y cada UPDATE comprueba que el código no exista, así que una
 *    colisión no aborta la transacción: se reintenta con otro código.
 *
 * El alfabeto se repite a propósito (una migración no debe cambiar si cambia
 * el helper de la aplicación). Idempotente: se puede reaplicar.
 */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_LENGTH = 8;
const MAX_ATTEMPTS_PER_VISIT = 20;

function randomCode(): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    code += ALPHABET[randomInt(ALPHABET.length)];
  }
  return code;
}

/**
 * Filas afectadas por un `UPDATE ... RETURNING`: según la versión de TypeORM
 * el driver devuelve las filas o `[filas, cantidad]`.
 */
function updatedRowCount(result: unknown): number {
  if (!Array.isArray(result)) {
    return 0;
  }
  const first: unknown = result[0];
  return Array.isArray(first) ? first.length : result.length;
}

export class VisitShortCode1791680000000 implements MigrationInterface {
  name = 'VisitShortCode1791680000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "visits" ADD COLUMN IF NOT EXISTS "shortCode" character varying(8)`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_visits_shortCode" ON "visits" ("shortCode")`,
    );

    const rows = (await queryRunner.query(
      `SELECT "id" FROM "visits" WHERE "qrCode" IS NOT NULL AND "shortCode" IS NULL`,
    )) as Array<{ id: string }>;
    for (const { id } of rows) {
      let assigned = false;
      for (let attempt = 0; attempt < MAX_ATTEMPTS_PER_VISIT; attempt += 1) {
        const code = randomCode();
        const result: unknown = await queryRunner.query(
          `UPDATE "visits" SET "shortCode" = $1 WHERE "id" = $2 AND "shortCode" IS NULL AND NOT EXISTS (SELECT 1 FROM "visits" WHERE "shortCode" = $1) RETURNING "id"`,
          [code, id],
        );
        if (updatedRowCount(result) > 0) {
          assigned = true;
          break;
        }
      }
      if (!assigned) {
        throw new Error(
          `No se pudo asignar un código corto único a la visita ${id}`,
        );
      }
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."UQ_visits_shortCode"`,
    );
    await queryRunner.query(
      `ALTER TABLE "visits" DROP COLUMN IF EXISTS "shortCode"`,
    );
  }
}
