import type { AttemptPassage, PassageSighting } from '@/types/passage'

const DIRECTION_LABELS: Record<AttemptPassage['direction'], string> = {
  entry: 'Entrada',
  exit: 'Salida',
  unknown: 'Sin determinar',
}

/** Fuente de la dirección en lenguaje humano (E5). */
const DIRECTION_SOURCE_LABELS: Record<AttemptPassage['directionSource'], string> = {
  line: 'cruce de línea',
  camera: 'cámara de entrada/salida',
  motion: 'movimiento',
  width: 'tamaño de la patente',
  none: 'sin determinar',
}

export function getPassageDirectionLabel(direction: AttemptPassage['direction']): string {
  return DIRECTION_LABELS[direction]
}

export function getDirectionSourceLabel(source: AttemptPassage['directionSource']): string {
  return DIRECTION_SOURCE_LABELS[source]
}

/** Avistamientos ordenados por hora (sin mutar el original). */
export function sortedSightings(passage: AttemptPassage): PassageSighting[] {
  return [...passage.sightings].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime())
}

