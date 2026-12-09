import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Rediseño de Roles: borrado lógico restaurable y nombre único sin distinguir
 * mayúsculas.
 *
 *  - `role`: `deletedAt`/`deletedById` (borrado lógico; sin FK en `deletedById`,
 *    trazabilidad como `units.deletedById`).
 *  - El `UNIQUE (name)` de la columna se reemplaza por el índice único PARCIAL
 *    `UQ_role_name_lower_active` sobre `lower(name)` (`WHERE "deletedAt" IS
 *    NULL`): un rol eliminado libera su nombre. Los nombres se recortan
 *    (`btrim`). TypeORM no expresa ese índice: la entidad lo declara con
 *    `synchronize: false` y esta migración es la fuente de verdad.
 *  - Si hoy hay roles cuyo nombre solo difiere en mayúsculas o espacios, la
 *    migración FALLA con un mensaje que los lista (no los renombra ni los borra
 *    por su cuenta: hay usuarios y cámaras colgando de ellos). Se resuelve a
 *    mano y se vuelve a ejecutar; la transacción deja la BD intacta.
 *  - La descripción del rol de sistema Administrador prometía "gestión completa
 *    de roles" (solo los lee); `DataInitializationService` no actualiza las
 *    descripciones de roles ya creados, así que se corrige acá (solo si todavía
 *    tiene el texto original: no pisa una edición manual).
 *
 * Idempotente (`IF NOT EXISTS` / `IF EXISTS`).
 *
 * `down`: devuelve el `UNIQUE (name)` (falla si dos roles, uno eliminado y otro
 * activo, comparten nombre: resolver antes) y quita las columnas, con lo que los
 * roles eliminados vuelven a aparecer.
 */
export class RolesSoftDelete1791750000000 implements MigrationInterface {
  name = 'RolesSoftDelete1791750000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const duplicates = (await queryRunner.query(
      `SELECT array_agg(name ORDER BY name) AS names
         FROM role
        GROUP BY lower(btrim(name))
       HAVING COUNT(*) > 1`,
    )) as Array<{ names: string[] }>;
    if (duplicates.length > 0) {
      const groups = duplicates
        .map((group) => group.names.map((name) => `"${name}"`).join(' / '))
        .join('; ');
      throw new Error(
        `No se puede hacer único el nombre de los roles sin distinguir mayúsculas ni espacios: hay roles repetidos (${groups}). ` +
          'Renombra o elimina los duplicados (reasigna antes a sus usuarios y cámaras) y vuelve a ejecutar la migración.',
      );
    }

    await queryRunner.query(
      `ALTER TABLE "role" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "role" ADD COLUMN IF NOT EXISTS "deletedById" uuid`,
    );
    await queryRunner.query(
      `UPDATE "role" SET "name" = btrim("name") WHERE "name" <> btrim("name")`,
    );

    // Quita el UNIQUE de la columna `name` sea cual sea su nombre.
    await queryRunner.query(`
      DO $$
      DECLARE constraint_name text;
      BEGIN
        FOR constraint_name IN
          SELECT c.conname
            FROM pg_constraint c
           WHERE c.conrelid = 'public.role'::regclass
             AND c.contype = 'u'
             AND (SELECT array_agg(a.attname::text)
                    FROM unnest(c.conkey) k
                    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k) = ARRAY['name']
        LOOP
          EXECUTE format('ALTER TABLE "role" DROP CONSTRAINT %I', constraint_name);
        END LOOP;
      END $$;
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_role_name_lower_active" ON "role" (lower("name")) WHERE "deletedAt" IS NULL`,
    );

    await queryRunner.query(
      `UPDATE "role"
          SET "description" = 'Gestión del condominio: usuarios, familias, unidades, vehículos, visitas y cámaras. Consulta los roles, pero no los modifica'
        WHERE "name" = 'Administrador'
          AND "description" = 'Gestión completa de usuarios, roles, familias y configuraciones'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."UQ_role_name_lower_active"`,
    );
    await queryRunner.query(
      `ALTER TABLE "role" ADD CONSTRAINT "UQ_ae4578dcaed5adff96595e61660" UNIQUE ("name")`,
    );
    await queryRunner.query(
      `ALTER TABLE "role" DROP COLUMN IF EXISTS "deletedById"`,
    );
    await queryRunner.query(
      `ALTER TABLE "role" DROP COLUMN IF EXISTS "deletedAt"`,
    );
    await queryRunner.query(
      `UPDATE "role"
          SET "description" = 'Gestión completa de usuarios, roles, familias y configuraciones'
        WHERE "name" = 'Administrador'
          AND "description" LIKE 'Gestión del condominio: usuarios, familias, unidades, vehículos, visitas y cámaras.%'`,
    );
  }
}
