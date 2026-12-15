import { formatAgo, formatAtMoment, formatSinceText } from '@/helpers/homeFormat'
import { formatCount } from '@/helpers/metricsFormat'
import type { TraceTone } from '@/helpers/traceTone'
import type { Health, SystemStatus } from '@/types/home'

export type SystemIcon = 'video' | 'plates' | 'guardian' | 'gate' | 'door' | 'intercom'

export interface SystemStatusChip {
  label: string
  tone: TraceTone
}

export interface SystemRow {
  key: string
  icon: SystemIcon
  name: string
  detail: string
  status: SystemStatusChip
}

const HEALTH_TONE: Record<Health, TraceTone> = { ok: 'success', degraded: 'warning', down: 'danger', unknown: 'muted' }

function healthStatus(health: Health, down: string): SystemStatusChip {
  const labels: Record<Health, string> = { ok: 'Funcionando', degraded: 'Con fallas', down, unknown: 'Sin dato' }
  return { label: labels[health], tone: HEALTH_TONE[health] }
}

function passageText(passage: SystemStatus['passage']): string | null {
  switch (passage) {
    case 'clear':
      return 'paso despejado'
    case 'occupied':
      return 'hay alguien en el paso'
    case 'no-signal':
      return 'el sensor no responde'
    case 'not-configured':
      return null
  }
}

function cameras(count: number): string {
  return `${formatCount(count)} ${count === 1 ? 'cámara' : 'cámaras'}`
}

/**
 * Las filas del estado del sistema, en el orden de la maqueta y con frases simples ("Funcionando",
 * "Con fallas", "Sin conexión"). Los detalles técnicos del módulo (wifi, IP, firmware) no llegan aquí.
 */
export function buildSystemRows(system: SystemStatus, now: Date): SystemRow[] {
  const { video, plates, guardian } = system
  const rows: SystemRow[] = [
    {
      key: 'video',
      icon: 'video',
      name: 'Video de las cámaras',
      detail:
        video.total === 0
          ? 'Sin cámaras registradas'
          : `${formatCount(video.registered)} de ${cameras(video.total)} ${video.total === 1 ? 'registrada' : 'registradas'}`,
      status: healthStatus(video.health, 'Sin video'),
    },
    {
      key: 'plates',
      icon: 'plates',
      name: 'Lectura de patentes',
      detail:
        plates.enabled === 0
          ? 'Ninguna cámara con lectura activada'
          : `${formatCount(plates.reading)} de ${cameras(plates.enabled)} leyendo`,
      status: healthStatus(plates.health, 'Detenida'),
    },
    {
      key: 'guardian',
      icon: 'guardian',
      name: 'Guardián',
      detail:
        guardian.enabled === 0
          ? 'Ninguna cámara con Guardián activado'
          : guardian.watching === guardian.enabled
            ? `${cameras(guardian.watching)} vigilando`
            : `${formatCount(guardian.watching)} de ${cameras(guardian.enabled)} vigilando`,
      status: healthStatus(guardian.health, 'Detenido'),
    },
  ]

  for (const point of system.accessPoints) {
    const pedestrian = point.kind === 'pedestrian'
    const passage = pedestrian && point.connected ? passageText(system.passage) : null
    const sensorFailing = pedestrian && point.connected && system.passage === 'no-signal'
    let base: string
    if (!point.connected) {
      const since = formatSinceText(point.since, now)
      base = since ? `Sin conexión ${since}` : 'Sin conexión'
    } else {
      base = point.since ? `Respondió ${formatAgo(point.since, now)}` : 'Conectado'
    }
    rows.push({
      key: `access-${point.id}`,
      icon: pedestrian ? 'door' : 'gate',
      name: point.name,
      detail: passage ? `${base} · ${passage}` : base,
      status: !point.connected
        ? { label: 'Sin conexión', tone: 'danger' }
        : sensorFailing
          ? { label: 'Con fallas', tone: 'warning' }
          : { label: pedestrian ? 'Conectada' : 'Conectado', tone: 'success' },
    })
  }

  if (system.intercom) {
    const { connected, lastCallAt } = system.intercom
    rows.push({
      key: 'intercom',
      icon: 'intercom',
      name: 'Citófono de portería',
      detail: lastCallAt ? `Última llamada ${formatAtMoment(lastCallAt, now)}` : 'Sin llamadas todavía',
      status: connected ? { label: 'Encendido', tone: 'success' } : { label: 'Apagado', tone: 'danger' },
    })
  }

  return rows
}

/**
 * ¿El sistema está limpio? Sin nada caído, con fallas, desconectado ni sin señal. Solo con esto Inicio
 * puede afirmar "Cámaras, lectura de patentes, portón y puerta funcionan".
 */
export function isSystemClean(system: SystemStatus): boolean {
  const parts = [system.video.health, system.plates.health, system.guardian.health]
  if (parts.some((health) => health === 'down' || health === 'degraded')) return false
  if (system.accessPoints.some((point) => !point.connected)) return false
  if (system.passage === 'no-signal') return false
  if (system.intercom && !system.intercom.connected) return false
  return true
}
