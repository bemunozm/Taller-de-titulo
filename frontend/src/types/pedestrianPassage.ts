import { z } from 'zod'

// Bitácora peatonal del Guardián (contracts/pedestrian-passage.json). Esquema
// puro (sin red): importable desde tests sin cargar axios/env.

/** Sentido del cruce: `entry` = hacia adentro del condominio, `exit` = hacia afuera. */
export const PASSAGE_ENTRY_EXIT = ['entry', 'exit'] as const
export type PedestrianDirection = (typeof PASSAGE_ENTRY_EXIT)[number]

const baseShape = {
  id: z.string().min(1),
  cameraId: z.string().catch(''),
  cameraName: z.string().nullish().catch(null),
  // Un sentido desconocido no se inventa: la fila se descarta (ver `parse*`).
  direction: z.enum(PASSAGE_ENTRY_EXIT),
  crossedAt: z.string().catch(''),
  // La foto no viaja en el JSON: el flag dice si existe `GET /pedestrian-passages/:id/snapshot`
  // (contracts/media-storage.json). Sin flag o con la foto ya eliminada es `false`; el campo
  // antiguo con la foto en base64 se ignora.
  hasSnapshot: z.boolean().catch(false),
  // Mejor captura del rostro (nivel `bestshot` de la cámara): `GET /pedestrian-passages/:id/face`. Sin flag = sin rostro.
  hasFace: z.boolean().catch(false),
  // Calidad del rostro (0-1); `null` si no hay rostro o el backend aún no la manda. Solo informativa.
  faceQuality: z.number().finite().nullable().catch(null),
}

/** Fila del listado (`GET /pedestrian-passages`): nunca trae la foto, solo el flag. */
const pedestrianPassageListItemSchema = z.object(baseShape)

/** Detalle (`GET /pedestrian-passages/:id`). */
const pedestrianPassageSchema = z.object(baseShape)

export type PedestrianPassageListItem = z.infer<typeof pedestrianPassageListItemSchema>
export type PedestrianPassage = z.infer<typeof pedestrianPassageSchema>

export interface PedestrianPassagePage {
  items: PedestrianPassageListItem[]
  total: number
}

/** Contadores del día (`GET /pedestrian-passages/stats`). */
export interface PedestrianPassageStats {
  entries: number
  exits: number
}

const statsSchema = z.object({
  entries: z.number().finite().nonnegative(),
  exits: z.number().finite().nonnegative(),
})

/** Lee una fila del listado; sin `id` o con un sentido desconocido devuelve `null`. */
export function parsePedestrianPassageListItem(raw: unknown): PedestrianPassageListItem | null {
  const parsed = pedestrianPassageListItemSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

/** Lee `GET /pedestrian-passages/:id`; `null` si no tiene la forma esperada. */
export function parsePedestrianPassage(raw: unknown): PedestrianPassage | null {
  const parsed = pedestrianPassageSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

/**
 * Lee `GET /pedestrian-passages` (`{ items, total }`, igual que `/anomalies`).
 * Las filas inválidas se descartan; un `total` ausente o menor que las filas
 * recibidas se reemplaza por la cantidad de filas. Un arreglo suelto se acepta
 * como una sola página.
 */
export function parsePedestrianPassagePage(raw: unknown): PedestrianPassagePage {
  const rawItems: unknown[] = Array.isArray(raw)
    ? raw
    : typeof raw === 'object' && raw !== null && Array.isArray((raw as { items?: unknown }).items)
      ? (raw as { items: unknown[] }).items
      : []
  const items = rawItems.flatMap((row) => {
    const item = parsePedestrianPassageListItem(row)
    return item ? [item] : []
  })
  const rawTotal = Array.isArray(raw) ? undefined : (raw as { total?: unknown } | null)?.total
  const total =
    typeof rawTotal === 'number' && Number.isFinite(rawTotal) && rawTotal >= items.length
      ? Math.floor(rawTotal)
      : items.length
  return { items, total }
}

/** Lee los contadores; `null` si la respuesta no trae `entries` y `exits` numéricos. */
export function parsePedestrianPassageStats(raw: unknown): PedestrianPassageStats | null {
  const parsed = statsSchema.safeParse(raw)
  return parsed.success ? { entries: Math.floor(parsed.data.entries), exits: Math.floor(parsed.data.exits) } : null
}
