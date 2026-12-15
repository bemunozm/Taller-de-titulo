import { In, IsNull, Not, type Repository } from 'typeorm';

/** Forma mínima de una entidad con foto (clave de R2 o base64 heredado). */
interface WithSnapshotColumns {
  id: string;
  snapshotKey: string | null;
  snapshotJpegB64: string | null;
}

/**
 * Ids (de entre `ids`) cuya fila tiene foto: `snapshotKey` o el base64
 * heredado no nulos. Es una consulta auxiliar que selecciona SOLO `id`: el
 * motor evalúa `IS NOT NULL` sin leer el contenido, así que las filas
 * antiguas con base64 (cientos de KB) no viajan al servidor. Los listados
 * paginados la usan para `hasSnapshot` sin exponer clave ni base64.
 *
 * No filtra por condominio: los ids salen de filas que el caller ya acotó.
 */
export async function loadSnapshotPresence<E extends WithSnapshotColumns>(
  repository: Pick<Repository<E>, 'find'>,
  ids: readonly string[],
): Promise<Set<string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Set();
  // Los genéricos de FindOptionsWhere no se resuelven sobre `E` abstracto.
  const rows = await repository.find({
    where: [
      { id: In(unique), snapshotKey: Not(IsNull()) },
      { id: In(unique), snapshotJpegB64: Not(IsNull()) },
    ] as never,
    select: { id: true } as never,
  });
  return new Set(rows.map((row) => row.id));
}
