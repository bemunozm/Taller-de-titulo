import { z } from 'zod'

/**
 * Cruces de vehículos (con o sin patente leída): `contracts/vehicle-crossings.json`.
 * Un cruce es un vehículo que pasó la línea de una cámara LPR; el backend nunca expone la
 * patente en este listado (si el vehículo se leyó, ya tiene su fila de patente en Trazabilidad).
 */

export const CROSSING_DIRECTIONS = ['entry', 'exit'] as const
export const CROSSING_READ_BY = ['self', 'other_camera', 'none'] as const

export type CrossingDirection = (typeof CROSSING_DIRECTIONS)[number]
export type CrossingReadBy = (typeof CROSSING_READ_BY)[number]

export const vehicleCrossingItemSchema = z.object({
  id: z.string(),
  cameraId: z.string(),
  cameraName: z.string().nullable(),
  direction: z.enum(CROSSING_DIRECTIONS),
  crossedAt: z.string(),
  firstSeenAt: z.string(),
  wokeAt: z.string().nullable(),
  readBy: z.enum(CROSSING_READ_BY),
  counted: z.boolean(),
  passageId: z.string().nullable(),
  hasSnapshot: z.boolean(),
  hasFrame: z.boolean(),
})

export const vehicleCrossingPageSchema = z.object({
  items: z.array(vehicleCrossingItemSchema),
  total: z.number().int().min(0),
})

/** `GET /detections/vehicle-crossings/export`: el mismo item, sin total ni paginación. */
export const vehicleCrossingExportSchema = z.object({ items: z.array(vehicleCrossingItemSchema) })

export type VehicleCrossingItem = z.infer<typeof vehicleCrossingItemSchema>
export type VehicleCrossingPage = z.infer<typeof vehicleCrossingPageSchema>
