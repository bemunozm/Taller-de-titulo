import type { SystemFunctionStatus, SystemStatus } from '@/api/CameraAPI'
import type { CameraStatusTone } from '@/helpers/cameraStatus'

export interface HealthIndicator {
  key: 'video' | 'plates' | 'guardian'
  tone: CameraStatusTone
  text: string
  /** Algo falla: el texto se pinta de color. */
  failing: boolean
}

function plural(count: number): string {
  return `${count} ${count === 1 ? 'cámara detenida' : 'cámaras detenidas'}`
}

function describeFunction(name: string, status: SystemFunctionStatus, stopped: number): Omit<HealthIndicator, 'key'> {
  switch (status) {
    case 'ok':
      return { tone: 'success', text: `${name} funcionando`, failing: false }
    case 'degraded':
      return { tone: 'warning', text: stopped > 0 ? `${name}: ${plural(stopped)}` : `${name}: con fallas`, failing: true }
    case 'down':
      return { tone: 'danger', text: `${name} detenida`, failing: true }
    case 'disabled':
      return { tone: 'muted', text: `${name} en espera`, failing: false }
  }
}

/** Los tres indicadores de salud del sistema, con el texto del diseño. Solo se pintan de color cuando algo falla. */
export function describeHealth(system: SystemStatus): HealthIndicator[] {
  const video: HealthIndicator =
    system.video === 'ok'
      ? { key: 'video', tone: 'success', text: 'Video funcionando', failing: false }
      : { key: 'video', tone: 'danger', text: 'Video detenido: ninguna cámara transmite', failing: true }
  const plates = { key: 'plates' as const, ...describeFunction('Lectura de patentes', system.plates, system.platesStopped) }
  const guardianBase = describeFunction('Guardián', system.guardian, system.guardianStopped)
  const guardian = {
    key: 'guardian' as const,
    ...guardianBase,
    text: system.guardian === 'down' ? 'Guardián detenido' : guardianBase.text,
  }
  return [video, plates, guardian]
}
