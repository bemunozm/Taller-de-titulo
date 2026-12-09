import { useMutation, useQueryClient } from '@tanstack/react-query'
import { PUSH_TEST_UNREGISTERED, removePushDevice, sendPushDeviceTest } from '@/api/PushAPI'
import { ApiError } from '@/helpers/httpErrors'
import { PUSH_DEVICES_PREFIX, PUSH_LOCAL_KEY } from '@/hooks/pushQueryKeys'
import { unsubscribeFromPush } from '@/services/pushClient'
import type { PushDevice } from '@/types/notificationSettings'

export interface TestFeedback {
  deviceId: string
  status: 'sending' | 'sent' | 'error'
  message: string | null
}

interface PushDeviceActions {
  remove: (device: PushDevice) => void
  removing: boolean
  removingId: string | null
  removeError: string | null
  sendTest: (device: PushDevice) => void
  testFeedback: TestFeedback | null
}

function messageOf(error: unknown, fallback: string): string {
  return error instanceof ApiError || error instanceof Error ? error.message : fallback
}

/** Quitar un equipo y enviarle un aviso de prueba (para "Dónde recibo avisos" y la confirmación al activar). */
export function usePushDeviceActions(): PushDeviceActions {
  const queryClient = useQueryClient()

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: PUSH_DEVICES_PREFIX })
    void queryClient.invalidateQueries({ queryKey: PUSH_LOCAL_KEY })
  }

  const removeMutation = useMutation({
    mutationFn: async (device: PushDevice) => {
      await removePushDevice(device.id)
      // Quitar ESTE equipo también cancela la suscripción del navegador: si no, seguiría recibiendo.
      if (device.current) await unsubscribeFromPush()
    },
    onSettled: refresh,
  })

  const testMutation = useMutation({
    mutationFn: (device: PushDevice) => sendPushDeviceTest(device.id),
    onError: (error) => {
      // 410: el servicio de avisos dice que la suscripción ya no existe y el servidor dio de baja el equipo.
      if (error instanceof ApiError && error.status === PUSH_TEST_UNREGISTERED) refresh()
    },
  })

  const testDevice = testMutation.variables
  const testFeedback: TestFeedback | null = testDevice
    ? {
        deviceId: testDevice.id,
        status: testMutation.isPending ? 'sending' : testMutation.isError ? 'error' : 'sent',
        message: testMutation.isError
          ? messageOf(testMutation.error, 'No pudimos enviar el aviso de prueba.')
          : testMutation.isSuccess
            ? 'Listo. El aviso de prueba debería llegar en unos segundos.'
            : null,
      }
    : null

  return {
    remove: (device) => removeMutation.mutate(device),
    removing: removeMutation.isPending,
    removingId: removeMutation.isPending ? (removeMutation.variables?.id ?? null) : null,
    removeError: removeMutation.isError ? messageOf(removeMutation.error, 'No pudimos quitar el equipo.') : null,
    sendTest: (device) => testMutation.mutate(device),
    testFeedback,
  }
}
