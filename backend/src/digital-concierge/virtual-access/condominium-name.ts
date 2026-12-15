import type { DataSource } from 'typeorm';

/**
 * Nombre público del condominio (tabla `organization` de better-auth), o
 * `null` si no existe o está vacío. Lo comparten `POST /concierge/visitor/sessions`
 * y la gestión del acceso virtual, para que ambos entreguen el MISMO nombre.
 */
export async function findCondominiumName(
  dataSource: DataSource,
  organizationId: string,
): Promise<string | null> {
  const rows: unknown = await dataSource.query(
    `SELECT "name" FROM "organization" WHERE "id" = $1 LIMIT 1`,
    [organizationId],
  );
  const first: unknown = Array.isArray(rows) ? rows[0] : undefined;
  if (typeof first !== 'object' || first === null) {
    return null;
  }
  const name = (first as { name?: unknown }).name;
  return typeof name === 'string' && name.trim().length > 0 ? name : null;
}
