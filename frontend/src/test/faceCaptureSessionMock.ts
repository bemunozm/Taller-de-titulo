import { useQueryClient } from '@tanstack/react-query'
import { useMemo, useRef, useState } from 'react'
import type { FaceCameraStatus, FaceCaptureSession, PoseCaptureState } from '@/hooks/useFaceCaptureSession'
import { BIOMETRIC_STATE_KEY } from '@/hooks/useBiometrics'
import { BIOMETRIC_POSES } from '@/types/biometrics'
import type { BiometricPose, EnrollmentErrorCode, EnrollmentUploadResult } from '@/types/biometrics'

/** Controles de la sesión de captura simulada. Se crean con `vi.hoisted` y se pasan a `createFakeFaceCaptureSession`. */
export interface FaceCaptureFake {
  start: () => void
  stop: () => void
  /** Lo que "el servidor" responde a la siguiente foto. */
  upload: (clientPose?: { yaw: number; pitch: number } | null) => Promise<EnrollmentUploadResult>
  /** Estado en que queda la cámara al encenderla (por defecto, en vivo). */
  cameraAfterStart?: FaceCameraStatus
}

/**
 * Sustituto de `useFaceCaptureSession` para las pruebas de pantalla: la cámara y el envío real viven en la
 * prueba del hook. Mantiene el mismo contrato (poses, envío, error, `stop`).
 */
export function createFakeFaceCaptureSession(fake: FaceCaptureFake) {
  return function useFakeFaceCaptureSession({ accepted = [], initialPose = 'front' }: { accepted?: readonly BiometricPose[]; initialPose?: BiometricPose } = {}): FaceCaptureSession {
    const queryClient = useQueryClient()
    const videoRef = useRef<HTMLVideoElement | null>(null)
    const [cameraStatus, setCameraStatus] = useState<FaceCameraStatus>('idle')
    const [currentPose, setCurrentPose] = useState<BiometricPose>(initialPose)
    const [session, setSession] = useState<Partial<Record<BiometricPose, PoseCaptureState>>>({})
    const [sending, setSending] = useState(false)
    const [error, setError] = useState<EnrollmentErrorCode | null>(null)
    const [retryAfterSeconds, setRetryAfterSeconds] = useState<number | null>(null)

    const acceptedKey = accepted.join(',')
    const poseStates = useMemo(() => {
      const server = new Set(acceptedKey === '' ? [] : acceptedKey.split(','))
      const states = {} as Record<BiometricPose, PoseCaptureState>
      for (const pose of BIOMETRIC_POSES) states[pose] = session[pose] ?? (server.has(pose) ? { status: 'accepted' } : { status: 'pending' })
      return states
    }, [session, acceptedKey])

    return {
      cameraStatus,
      videoRef,
      videoSize: null,
      mirrored: true,
      start: () => {
        fake.start()
        setCameraStatus(fake.cameraAfterStart ?? 'live')
      },
      stop: () => {
        fake.stop()
        setCameraStatus('idle')
      },
      currentPose,
      selectPose: setCurrentPose,
      poseStates,
      sending,
      error,
      retryAfterSeconds,
      capture: async (pose: BiometricPose = currentPose, clientPose?: { yaw: number; pitch: number } | null) => {
        setSending(true)
        setError(null)
        setRetryAfterSeconds(null)
        const result = await fake.upload(clientPose ?? null)
        setSending(false)
        if (result.kind === 'accepted') {
          if (result.state) queryClient.setQueryData(BIOMETRIC_STATE_KEY, result.state)
          setSession((previous) => ({ ...previous, [pose]: { status: 'accepted' } }))
        } else if (result.kind === 'rejected') {
          setSession((previous) => ({ ...previous, [pose]: { status: 'rejected', reason: result.reason, detectedPose: result.detectedPose, yaw: result.yaw, pitch: result.pitch } }))
        } else {
          setError(result.code)
          setRetryAfterSeconds(result.retryAfterSeconds)
        }
        return result
      },
      reset: () => setSession({}),
    }
  }
}
