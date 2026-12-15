/** Datos mínimos de la cámara que necesitan las hojas. */
export interface SheetCamera {
  id: string
  name: string
  location?: string | null
  mountPath?: string | null
  active?: boolean
}

/** "Portón principal · Acceso vehicular". */
export function describeCamera(camera: Pick<SheetCamera, 'name' | 'location'>): string {
  return camera.location ? `${camera.name} · ${camera.location}` : camera.name
}
