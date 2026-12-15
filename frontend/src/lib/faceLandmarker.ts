import type { FaceLandmarker as MediaPipeFaceLandmarker } from '@mediapipe/tasks-vision'
import type { NormalizedPoint } from '@/helpers/facePose'
import { MEDIAPIPE_ASSETS_FOLDER, MEDIAPIPE_VERSION } from '@/lib/mediapipeAssets'

/**
 * MediaPipe Face Landmarker para la guía de ángulo del registro del rostro. Se carga solo cuando se necesita
 * (`import()` diferido: ni el JS ni el WASM de MediaPipe entran al bundle principal) y se comparte entre
 * quienes lo piden (un solo modelo por página, con conteo de usuarios para liberarlo).
 *
 * Los archivos (WASM y modelo) los sirve este mismo sitio desde `/mediapipe/<versión>-<hash del modelo>/`
 * (`npm run prepare:face-assets`, sin red; el modelo fuente está versionado en `vendor/mediapipe/`), así que no se
 * piden a un CDN. Todo se ejecuta en el navegador; el cuadro de video no sale del equipo.
 *
 * Ojo: `@mediapipe/tasks-vision` trae por defecto telemetría de uso hacia Google (POST a `odml.pa.googleapis.com`, sin
 * opción para apagarla). El build la neutraliza (`build/neutralizeMediapipeTelemetry.ts` reemplaza esa URL por
 * `about:blank`) y `scripts/check-dist-hosts.mjs` falla el build si el endpoint reaparece en `dist/`.
 */

export { MEDIAPIPE_VERSION }
export const MEDIAPIPE_BASE_PATH = `${import.meta.env.BASE_URL}mediapipe/${MEDIAPIPE_ASSETS_FOLDER}`
export const FACE_LANDMARKER_MODEL_PATH = `${MEDIAPIPE_BASE_PATH}/face_landmarker.task`

/** Detecciones consecutivas fallidas que se toleran (recreando el modelo) antes de rendirse. */
const MAX_CONSECUTIVE_FAILURES = 3
/** Pérdidas de contexto WebGL seguidas antes de pasar a CPU. */
const MAX_CONTEXT_LOSSES_ON_GPU = 2

export type FaceLandmarks = NormalizedPoint[][]

export interface FaceLandmarkerLease {
  /**
   * Detecta las caras del cuadro actual del video. `null` si el modelo se está recreando (se reintenta en el
   * siguiente cuadro). Lanza `FaceLandmarkerFailedError` cuando ya no hay forma de recuperarlo.
   */
  detect: (video: HTMLVideoElement, timestampMs: number) => FaceLandmarks | null
  /** Devuelve el modelo: cuando nadie lo usa se cierra. Idempotente. */
  release: () => void
}

export class FaceLandmarkerFailedError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'FaceLandmarkerFailedError'
  }
}

interface Entry {
  landmarker: MediaPipeFaceLandmarker
  canvas: HTMLCanvasElement
  delegate: 'GPU' | 'CPU'
  lastTimestamp: number
  lost: boolean
  onLost: (event: Event) => void
}

type Module = typeof import('@mediapipe/tasks-vision')

let modulePromise: Promise<Module> | null = null
let entry: Entry | null = null
let creating: Promise<Entry> | null = null
let users = 0
let failures = 0
let contextLosses = 0
let preferCpu = false
let failed: FaceLandmarkerFailedError | null = null
// Cambia al cerrar todo: una carga que termina después de eso ya no es de nadie.
let generation = 0

function loadModule(): Promise<Module> {
  if (!modulePromise) {
    modulePromise = import('@mediapipe/tasks-vision').catch((failure: unknown) => {
      // Un fallo de red al traer el chunk no debe quedar guardado para siempre.
      modulePromise = null
      throw failure
    })
  }
  return modulePromise
}

function closeEntry(target: Entry | null): void {
  if (!target) return
  target.canvas.removeEventListener('webglcontextlost', target.onLost)
  try {
    target.landmarker.close()
  } catch {
    // `close()` puede lanzar si el runtime ya se perdió: no hay nada más que liberar.
  }
}

async function createEntry(): Promise<Entry> {
  const { FilesetResolver, FaceLandmarker } = await loadModule()
  const fileset = await FilesetResolver.forVisionTasks(MEDIAPIPE_BASE_PATH)

  const build = async (delegate: 'GPU' | 'CPU'): Promise<Entry> => {
    const canvas = document.createElement('canvas')
    const landmarker = await FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: FACE_LANDMARKER_MODEL_PATH, delegate },
      runningMode: 'VIDEO',
      numFaces: 2,
      canvas,
    })
    const created: Entry = {
      landmarker,
      canvas,
      delegate,
      lastTimestamp: -1,
      lost: false,
      onLost: (event) => {
        // Sin `preventDefault` el navegador no intenta restaurar el contexto; igual se recrea el modelo.
        event.preventDefault()
        created.lost = true
      },
    }
    canvas.addEventListener('webglcontextlost', created.onLost)
    return created
  }

  if (!preferCpu) {
    try {
      return await build('GPU')
    } catch {
      preferCpu = true
    }
  }
  return build('CPU')
}

function ensureEntry(): Promise<Entry> {
  if (entry && !entry.lost) return Promise.resolve(entry)
  if (!creating) {
    const previous = entry
    entry = null
    closeEntry(previous)
    const mine = generation
    const promise: Promise<Entry> = createEntry()
      .then((created) => {
        if (mine !== generation || users === 0) {
          // Todos se fueron mientras cargaba: no queda nadie para usarlo.
          closeEntry(created)
          return created
        }
        creating = null
        entry = created
        return created
      })
      .catch((failure: unknown) => {
        if (mine === generation) creating = null
        throw failure
      })
    creating = promise
  }
  return creating
}

/** Tras un fallo de detección o una pérdida de contexto: se cierra el modelo y se recrea en segundo plano. */
function scheduleRecovery(reason: 'detect' | 'context'): void {
  if (reason === 'detect') {
    failures += 1
    preferCpu = true
  } else {
    contextLosses += 1
    if (contextLosses >= MAX_CONTEXT_LOSSES_ON_GPU) preferCpu = true
  }
  if (failures >= MAX_CONSECUTIVE_FAILURES) {
    failed = new FaceLandmarkerFailedError('La detección de la cara falló de forma repetida')
    return
  }
  if (entry) {
    entry.lost = true
  }
  ensureEntry().catch((failure: unknown) => {
    failed = new FaceLandmarkerFailedError('No se pudo recrear el modelo de la cara', { cause: failure })
  })
}

function closeAll(): void {
  generation += 1
  closeEntry(entry)
  entry = null
  creating = null
  failures = 0
  contextLosses = 0
  preferCpu = false
  failed = null
}

/**
 * Pide el detector (lo crea si hace falta). Rechaza si no se pudo cargar (módulo, WASM o modelo): quien lo pide
 * decide qué hacer (la captura sigue manual). Cada llamada exitosa debe terminar en `release()`.
 */
export async function acquireFaceLandmarker(): Promise<FaceLandmarkerLease> {
  users += 1
  let released = false
  const release = () => {
    if (released) return
    released = true
    users -= 1
    if (users <= 0) {
      users = 0
      closeAll()
    }
  }
  try {
    failed = null
    await ensureEntry()
  } catch (failure) {
    release()
    throw failure
  }
  if (released || entry === null) {
    release()
    throw new FaceLandmarkerFailedError('Se liberó antes de terminar de cargar')
  }

  return {
    release,
    detect: (video, timestampMs) => {
      if (released) return null
      if (failed) throw failed
      const current = entry
      if (!current || current.lost) {
        if (current?.lost && !creating) scheduleRecovery('context')
        return null
      }
      // MediaPipe exige timestamps estrictamente crecientes por instancia.
      const timestamp = Math.max(timestampMs, current.lastTimestamp + 1)
      current.lastTimestamp = timestamp
      try {
        const result = current.landmarker.detectForVideo(video, timestamp)
        failures = 0
        return result.faceLandmarks
      } catch {
        scheduleRecovery('detect')
        return null
      }
    },
  }
}

/** Solo para pruebas: deja el módulo como recién cargado. */
export function resetFaceLandmarkerForTests(): void {
  closeAll()
  modulePromise = null
  users = 0
}
