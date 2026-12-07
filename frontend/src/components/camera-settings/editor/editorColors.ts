import type { GuardianZoneType } from '@/types/index'

/**
 * Colores del dibujo. Van sobre la imagen de la cámara (siempre oscura), así que no cambian con el tema:
 * reutilizan los tonos claros fijos del rediseño (`--c-pass-tone-*`). El violeta de "Protege el portón"
 * es el único que no tiene token: se mantiene aquí, en un solo lugar, junto a los demás.
 */
export const DRAW_COLORS = {
  green: 'var(--c-pass-tone-success)',
  amber: 'var(--c-pass-tone-warning)',
  red: 'var(--c-pass-tone-danger)',
  cyan: 'var(--c-pass-tone-accent)',
  violet: '#b69cff',
  trace: '#ffffff',
} as const

export const GUARDIAN_ZONE_COLOR: Record<GuardianZoneType, string> = {
  intrusion: DRAW_COLORS.red,
  loitering: DRAW_COLORS.amber,
  'gate-safety': DRAW_COLORS.violet,
}

/** Color de la línea según para qué sirve: sentido de los vehículos (ámbar) o paso de personas (celeste). */
export const LINE_COLOR = {
  direction: DRAW_COLORS.amber,
  passage: DRAW_COLORS.cyan,
} as const
