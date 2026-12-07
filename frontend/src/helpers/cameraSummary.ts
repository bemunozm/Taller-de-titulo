import type { Camera } from '@/types/index'
import { parseGuardianZones } from '@/types/index'

export type CameraSummarySubject = Pick<
  Camera,
  'enableLpr' | 'lprSettings' | 'enableGuardian' | 'guardianZones' | 'guardianPassageLine'
>

export interface ZoneCounts {
  /** Intrusión y merodeo. */
  alert: number
  /** Zonas que protegen el portón. */
  gate: number
}

export function countZones(camera: Pick<Camera, 'guardianZones'>): ZoneCounts {
  const zones = parseGuardianZones(camera.guardianZones)
  const gate = zones.filter((zone) => zone.type === 'gate-safety').length
  return { alert: zones.length - gate, gate }
}

/** ¿Abre el portón? Solo con patentes encendido y en modo control de acceso. */
export function opensGate(camera: Pick<Camera, 'enableLpr' | 'lprSettings'>): boolean {
  return camera.enableLpr === true && camera.lprSettings?.action === 'access'
}

function zoneWord(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

export interface FunctionSummary {
  sentence: string
  /** Aviso en tono de advertencia bajo la frase. */
  warning: string | null
}

/** La frase de Patentes. */
export function summarizePlates(camera: Pick<Camera, 'enableLpr' | 'lprSettings'>): FunctionSummary {
  if (camera.enableLpr !== true) return { sentence: 'Apagado.', warning: null }
  const settings = camera.lprSettings
  if (settings?.action === 'access') {
    const who = settings.direction === 'entry' ? ' que entran' : settings.direction === 'exit' ? ' que salen' : ''
    return { sentence: `Abre el portón a los vehículos autorizados${who}.`, warning: null }
  }
  return { sentence: 'Registra cada patente. No abre el portón.', warning: null }
}

/** "2 zonas de alerta y 1 que protege el portón". */
function describeZones(alert: number, gate: number): string {
  const alertText = zoneWord(alert, 'zona de alerta', 'zonas de alerta')
  if (gate === 0) return alertText
  if (alert === 0) return `${gate} ${gate === 1 ? 'zona que protege' : 'zonas que protegen'} el portón`
  return `${alertText} y ${gate} que ${gate === 1 ? 'protege' : 'protegen'} el portón`
}

/** La frase de Guardián y sus avisos. */
export function summarizeGuardian(
  camera: Pick<Camera, 'enableGuardian' | 'guardianZones' | 'guardianPassageLine'>,
): FunctionSummary {
  const { alert, gate } = countZones(camera)
  const total = alert + gate
  const on = camera.enableGuardian === true
  const hasLine = Boolean(camera.guardianPassageLine)

  let sentence: string
  if (!on) {
    sentence =
      total === 0
        ? 'Apagado.'
        : `Apagado. Tiene ${describeZones(alert, gate)}, pero no ${total === 1 ? 'está' : 'están'} actuando.`
  } else if (total === 0) {
    sentence = hasLine ? 'Encendido, sin zonas de alerta.' : 'Encendido, sin zonas: no avisará de nada.'
  } else if (alert === 0 && gate === 1) {
    sentence = '1 zona protege el portón: no se abre solo si hay una persona.'
  } else if (alert === 0) {
    sentence = `${gate} zonas protegen el portón: no se abre solo si hay una persona.`
  } else {
    sentence = `${describeZones(alert, gate)}.`
  }

  let warning: string | null = null
  if (on && total === 0 && !hasLine) warning = 'Falta dibujar al menos una zona.'
  else if (!on && gate > 0) warning = 'Enciéndelo para que el portón espere a las personas.'

  return { sentence, warning }
}

/** La frase de Conteo de personas. */
export function summarizePassage(
  camera: Pick<Camera, 'enableGuardian' | 'guardianPassageLine'>,
): FunctionSummary & { hasLine: boolean } {
  const hasLine = Boolean(camera.guardianPassageLine)
  if (!hasLine) return { sentence: 'Sin línea de paso.', warning: null, hasLine }
  return {
    sentence: 'Cuenta quién entra y quién sale por la línea.',
    warning: camera.enableGuardian === true ? null : 'Enciende el Guardián para que cuente.',
    hasLine,
  }
}

/** Lo que hace la cámara, en etiquetas para la lista. `opensGate` va aparte porque lleva color. */
export interface CameraDoes {
  opensGate: boolean
  tags: string[]
}

export function summarizeWhatItDoes(camera: CameraSummarySubject): CameraDoes {
  const opens = opensGate(camera)
  const tags: string[] = []
  const { alert, gate } = countZones(camera)
  const guardianOn = camera.enableGuardian === true

  if (camera.enableLpr === true && !opens) tags.push('Registra patentes')
  if (guardianOn && alert > 0) tags.push(zoneWord(alert, 'zona de alerta', 'zonas de alerta'))
  if (guardianOn && gate > 0) tags.push('Protege el portón')
  if (guardianOn && camera.guardianPassageLine) tags.push('Cuenta personas')
  if (!opens && tags.length === 0) tags.push('Solo video')

  return { opensGate: opens, tags }
}
