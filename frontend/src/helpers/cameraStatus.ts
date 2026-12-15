import type { CameraFunctionReport, CameraStatusEntry } from '@/api/CameraAPI'

export type CameraStatusKey = 'working' | 'degraded' | 'connecting' | 'idle' | 'unregistered' | 'disabled' | 'unknown'

/** Color del punto y del texto de estado: tokens del rediseño. */
export type CameraStatusTone = 'success' | 'warning' | 'danger' | 'accent' | 'muted'

export interface CameraProblem {
  /** "Con fallas" o "Sin registrar". */
  title: string
  text: string
  /** Se puede intentar reconectar desde el panel. */
  canReconnect: boolean
}

export interface CameraStatusInfo {
  key: CameraStatusKey
  label: string
  tone: CameraStatusTone
  /** Una frase que explica el estado (panel y lectores de pantalla). */
  sentence: string
  problem: CameraProblem | null
}

interface CameraStatusSubject {
  active?: boolean
  registeredInMediamtx?: boolean
}

/** Procesos que no corren aunque la función esté encendida (o no existen en el servicio). */
const STOPPED_WORKERS: ReadonlySet<string> = new Set(['missing', 'restarting', 'failed', 'stopped', 'stopping'])
const STARTING_WORKERS: ReadonlySet<string> = new Set(['starting', 'pending'])

function isStopped(report: CameraFunctionReport): boolean {
  return report.enabled && report.worker !== null && STOPPED_WORKERS.has(report.worker)
}

function isStarting(report: CameraFunctionReport): boolean {
  return report.enabled && report.worker !== null && STARTING_WORKERS.has(report.worker)
}

/** Funciones de análisis detenidas, con el nombre que ve la persona. */
export function stoppedFunctions(entry: Pick<CameraStatusEntry, 'plates' | 'guardian'>): string[] {
  const stopped: string[] = []
  if (isStopped(entry.plates)) stopped.push('La lectura de patentes')
  if (isStopped(entry.guardian)) stopped.push('El Guardián')
  return stopped
}

function describeStopped(names: ReadonlyArray<string>): string {
  if (names.length === 0) return 'Algo no funciona. Reconecta la cámara o revisa su dirección de video.'
  if (names.length === 1) return `${names[0]} está detenid${names[0].startsWith('La') ? 'a' : 'o'}. Si sigue así, avisa a soporte.`
  return 'La lectura de patentes y el Guardián están detenidos. Si siguen así, avisa a soporte.'
}

const UNREGISTERED_TEXT = 'El servicio de video no tiene esta cámara. Reconéctala para que llegue la imagen.'

/**
 * Estado de una cámara para la lista y el panel. El servidor no puede saber si llega video cuando
 * nadie mira (conecta bajo demanda), así que "Funcionando" significa que sus funciones corren, no
 * que se haya visto una imagen. Sin el estado del servidor se usan solo los datos de la cámara.
 */
export function getCameraStatus(camera: CameraStatusSubject, entry?: CameraStatusEntry): CameraStatusInfo {
  if (camera.active === false || entry?.state === 'disabled') {
    return {
      key: 'disabled',
      label: 'Desactivada',
      tone: 'muted',
      sentence: 'Está desactivada: no transmite ni analiza.',
      problem: null,
    }
  }

  if (!entry) {
    if (camera.registeredInMediamtx === false) {
      return { key: 'unregistered', label: 'Sin registrar', tone: 'danger', sentence: UNREGISTERED_TEXT, problem: { title: 'Sin registrar', text: UNREGISTERED_TEXT, canReconnect: true } }
    }
    return { key: 'unknown', label: 'Sin dato', tone: 'muted', sentence: 'No pudimos consultar el estado.', problem: null }
  }

  if (entry.state === 'unregistered') {
    return { key: 'unregistered', label: 'Sin registrar', tone: 'danger', sentence: UNREGISTERED_TEXT, problem: { title: 'Sin registrar', text: UNREGISTERED_TEXT, canReconnect: true } }
  }

  const stopped = stoppedFunctions(entry)
  if (entry.state === 'degraded' || stopped.length > 0) {
    const text = describeStopped(stopped)
    return {
      key: 'degraded',
      label: 'Con fallas',
      tone: 'warning',
      sentence: stopped.length > 0 ? describeStopped(stopped) : text,
      problem: { title: 'Con fallas', text, canReconnect: stopped.length === 0 },
    }
  }

  if (isStarting(entry.plates) || isStarting(entry.guardian)) {
    return {
      key: 'connecting',
      label: 'Conectando',
      tone: 'accent',
      sentence: 'Sus funciones se están iniciando. Se actualiza sola.',
      problem: null,
    }
  }

  if (entry.state === 'working') {
    return { key: 'working', label: 'Funcionando', tone: 'success', sentence: 'Todo en orden.', problem: null }
  }

  return {
    key: 'idle',
    label: 'En espera',
    tone: 'muted',
    sentence: 'La imagen se conecta cuando alguien la mira.',
    problem: null,
  }
}

/** Las desactivadas van al final; dentro de cada grupo se respeta el orden recibido. */
export function sortCamerasForList<T extends { active?: boolean }>(cameras: ReadonlyArray<T>): T[] {
  const enabled = cameras.filter((camera) => camera.active !== false)
  const disabled = cameras.filter((camera) => camera.active === false)
  return [...enabled, ...disabled]
}
