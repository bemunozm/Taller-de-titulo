import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'react-toastify'
import { enableCameraGuardian, enableCameraLpr } from '@/api/CameraAPI'
import { CAMERAS_KEY } from '@/hooks/useCamerasStatus'
import type { Camera } from '@/types/index'

export type CameraFunction = 'plates' | 'guardian'

interface ToggleInput {
  cameraId: string
  enabled: boolean
}

interface ToggleContext {
  previous: Camera[] | undefined
}

const FIELD: Record<CameraFunction, 'enableLpr' | 'enableGuardian'> = {
  plates: 'enableLpr',
  guardian: 'enableGuardian',
}

const FAILURE: Record<CameraFunction, string> = {
  plates: 'No pudimos cambiar la lectura de patentes.',
  guardian: 'No pudimos cambiar el Guardián.',
}

/**
 * Enciende o apaga Patentes o Guardián de una cámara. Es optimista: la lista cambia al instante y, si el
 * servidor rechaza (un 403 incluido), vuelve a su valor y dice por qué. Al terminar, vuelve a leer.
 */
export function useCameraFunctionToggle(fn: CameraFunction) {
  const queryClient = useQueryClient()
  const field = FIELD[fn]

  return useMutation<unknown, Error, ToggleInput, ToggleContext>({
    mutationFn: ({ cameraId, enabled }) =>
      fn === 'plates' ? enableCameraLpr(cameraId, enabled) : enableCameraGuardian(cameraId, enabled),
    onMutate: async ({ cameraId, enabled }) => {
      await queryClient.cancelQueries({ queryKey: CAMERAS_KEY, exact: true })
      const previous = queryClient.getQueryData<Camera[]>(CAMERAS_KEY)
      queryClient.setQueryData<Camera[]>(CAMERAS_KEY, (cameras) =>
        cameras?.map((camera) => (camera.id === cameraId ? { ...camera, [field]: enabled } : camera)),
      )
      return { previous }
    },
    onError: (error, _input, context) => {
      if (context?.previous) queryClient.setQueryData(CAMERAS_KEY, context.previous)
      toast.error(error.message || FAILURE[fn])
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: CAMERAS_KEY }),
  })
}
