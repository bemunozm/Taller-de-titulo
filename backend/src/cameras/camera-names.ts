import { In, type Repository } from 'typeorm';
import { Camera } from './entities/camera.entity';

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** Sufijo que el worker manager agrega al `mountPath` de las cámaras. */
const GUARD_SUFFIX = '_guardia';

/**
 * Nombres actuales de las cámaras referenciadas (referencia -> nombre), sin
 * leer nada más de la cámara (nunca la URL RTSP, que va cifrada pero es una
 * credencial).
 *
 * Una referencia es el id (UUID) de la cámara o, en las lecturas del LPR y el
 * Guardián, su `mountPath` (con o sin el sufijo `_guardia`). El mapa se indexa
 * por la referencia TAL COMO llegó, así que el caller hace `names.get(ref)`.
 * Los UUID se resuelven en UNA consulta (solo `id` y `name`); las referencias
 * que son `mountPath` en una segunda, solo si las hay. Una cámara que ya no
 * existe simplemente no aparece en el mapa.
 *
 * No filtra por condominio: las referencias salen de filas que el caller ya
 * acotó a su alcance.
 */
export async function loadCameraNames(
  cameras: Pick<Repository<Camera>, 'find'>,
  references: readonly string[],
): Promise<Map<string, string>> {
  const unique = [
    ...new Set(
      references.filter((ref) => typeof ref === 'string' && ref.length > 0),
    ),
  ];
  const names = new Map<string, string>();
  const ids = unique.filter((ref) => UUID_PATTERN.test(ref));
  const mounts = unique.filter((ref) => !UUID_PATTERN.test(ref));

  if (ids.length > 0) {
    const rows = await cameras.find({
      where: { id: In(ids) },
      select: { id: true, name: true },
    });
    for (const camera of rows) {
      names.set(camera.id, camera.name);
    }
  }

  if (mounts.length > 0) {
    const mountPaths = [
      ...new Set(mounts.map((ref) => ref.replace(GUARD_SUFFIX, ''))),
    ];
    const rows = await cameras.find({
      where: { mountPath: In(mountPaths) },
      select: { id: true, name: true, mountPath: true },
    });
    const nameByMount = new Map(
      rows.map((camera) => [camera.mountPath, camera.name]),
    );
    for (const ref of mounts) {
      const name = nameByMount.get(ref.replace(GUARD_SUFFIX, ''));
      if (name !== undefined) {
        names.set(ref, name);
      }
    }
  }

  return names;
}
