import { useSyncExternalStore } from 'react'
import type { FacePoseGuide } from '@/hooks/useFacePoseGuide'

/**
 * Sustituto de `@/hooks/useFacePoseGuide` para las pruebas de pantalla: sin MediaPipe, y con el estado de la guía
 * controlado desde la prueba. Uso: `vi.mock('@/hooks/useFacePoseGuide', () => import('@/test/facePoseGuideMock'))`.
 * Por defecto la guía "no está disponible" (la captura es manual, como antes de la guía).
 */

export const consumeSpy = { calls: 0 }

const DEFAULT: FacePoseGuide = {
  status: 'unavailable',
  guidance: { status: 'no_face', progress: 0, direction: null },
  faces: 0,
  readyPose: null,
  autoCaptureReady: false,
  consumeAutoCapture: () => {
    consumeSpy.calls += 1
  },
  getClientPose: () => null,
  debug: null,
}

let current: FacePoseGuide = DEFAULT
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

/**
 * Cambia lo que devuelve la guía. `readyPose` es el "listo" de la guía real (la pose para la que se cumplió la
 * estabilidad) y de él se deriva `autoCaptureReady`; `consumeAutoCapture` lo apaga como el real.
 */
export function setFakeGuide(patch: Partial<FacePoseGuide>): void {
  const readyPose = patch.readyPose === undefined ? current.readyPose : patch.readyPose
  current = {
    ...current,
    ...patch,
    readyPose,
    autoCaptureReady: readyPose !== null,
    consumeAutoCapture: () => {
      consumeSpy.calls += 1
      current = { ...current, readyPose: null, autoCaptureReady: false }
      emit()
    },
  }
  emit()
}

export function resetFakeGuide(): void {
  current = DEFAULT
  consumeSpy.calls = 0
  emit()
}

export function useFacePoseGuide(): FacePoseGuide {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => current,
  )
}
