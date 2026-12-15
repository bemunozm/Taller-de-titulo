import { useCallback, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getPushConfig } from '@/api/PushAPI'
import { ApiError } from '@/helpers/httpErrors'
import { assessPushSupport, readPlatformEnv, type PushPlatform, type PushSupport } from '@/helpers/pushPlatform'
import { useAuth } from '@/hooks/useAuth'
import { PUSH_CONFIG_KEY, PUSH_DEVICES_PREFIX, PUSH_LOCAL_KEY, pushDevicesKey } from '@/hooks/pushQueryKeys'
import {
  getBrowserPermission,
  getCurrentSubscription,
  subscribeToPush,
  type BrowserPermission,
} from '@/services/pushClient'
import { loadPushDevices, registerThisDevice } from '@/services/pushDeviceSession'
import type { PushDevice } from '@/types/notificationSettings'

/**
 * En qué punto está el canal "con Vigilia cerrada" en ESTE equipo:
 * - `loading`: todavía se está averiguando.
 * - `unavailable`: no se pudo consultar al servidor (se puede reintentar).
 * - `disabled`: el servidor no tiene el canal encendido: no se ofrece nada ni se muestran errores.
 * - `unsupported`: este navegador no puede (ver `support.reason`).
 * - `ios-install`: iPhone/iPad con Vigilia sin agregar a la pantalla de inicio.
 * - `blocked`: la persona bloqueó los avisos en el navegador.
 * - `ready`: se puede activar.
 * - `active`: este equipo está registrado y recibe avisos.
 */
export type PushChannelStatus =
  | 'loading'
  | 'unavailable'
  | 'disabled'
  | 'unsupported'
  | 'ios-install'
  | 'blocked'
  | 'ready'
  | 'active'

export type ActivationPhase = 'idle' | 'working' | 'done' | 'dismissed' | 'error'

export interface ActivationState {
  phase: ActivationPhase
  message: string | null
  /** El equipo recién registrado (para enviarle el aviso de prueba). */
  device: PushDevice | null
}

const IDLE_ACTIVATION: ActivationState = { phase: 'idle', message: null, device: null }

export interface LocalPushState {
  permission: BrowserPermission
  endpoint: string | null
}

async function readLocalPushState(): Promise<LocalPushState> {
  const subscription = await getCurrentSubscription()
  return { permission: getBrowserPermission(), endpoint: subscription?.endpoint ?? null }
}

export interface PushChannel {
  status: PushChannelStatus
  platform: PushPlatform
  support: PushSupport
  permission: BrowserPermission
  /** Todos los equipos de la persona con avisos activos (no solo este). */
  devices: PushDevice[]
  thisDevice: PushDevice | null
  devicesStatus: 'pending' | 'error' | 'success' | 'idle'
  activation: ActivationState
  /**
   * Pide el permiso, suscribe este navegador y lo registra. Llamarla DIRECTO desde el manejador
   * del clic: iOS exige que el permiso se pida dentro del gesto de la persona.
   */
  activate: () => Promise<void>
  /** Vuelve a revisar el permiso y los equipos (p. ej. tras "Ya los permití"). */
  recheck: () => Promise<void>
  resetActivation: () => void
  retryConfig: () => void
}

/**
 * Estado y activación de los avisos con Vigilia cerrada para esta persona y este equipo.
 * Un solo lugar para toda la lógica: la invitación, "Qué me avisan" y "Dónde recibo avisos"
 * lo leen, y comparten los datos por TanStack Query.
 */
export function usePushChannel(): PushChannel {
  const { data: user } = useAuth()
  const userId = user?.id
  const queryClient = useQueryClient()

  const support = useMemo(() => assessPushSupport(readPlatformEnv()), [])

  const config = useQuery({
    queryKey: PUSH_CONFIG_KEY,
    queryFn: getPushConfig,
    enabled: Boolean(userId),
    staleTime: 10 * 60_000,
    retry: 1,
  })
  const channelOn = config.data?.enabled === true

  const local = useQuery({
    queryKey: PUSH_LOCAL_KEY,
    queryFn: readLocalPushState,
    enabled: Boolean(userId) && channelOn,
    // El permiso se cambia desde los ajustes del navegador: se relee al volver a la pestaña.
    staleTime: 0,
  })
  const endpoint = local.data?.endpoint ?? null

  const devicesQuery = useQuery({
    queryKey: pushDevicesKey(userId, endpoint),
    queryFn: () => loadPushDevices(endpoint),
    enabled: Boolean(userId) && channelOn && local.isSuccess,
    staleTime: 30_000,
  })
  const devices = devicesQuery.data ?? []
  const thisDevice = devices.find((device) => device.current) ?? null
  const permission = local.data?.permission ?? 'default'

  const [activation, setActivation] = useState<ActivationState>(IDLE_ACTIVATION)
  const publicKey = config.data?.publicKey ?? null
  const working = useRef(false)

  const refreshLocal = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: PUSH_LOCAL_KEY })
    await queryClient.invalidateQueries({ queryKey: PUSH_DEVICES_PREFIX })
  }, [queryClient])

  const activate = useCallback(async (): Promise<void> => {
    if (working.current) return
    // IMPORTANTE: nada asíncrono antes de pedir el permiso. Esta función corre síncrona hasta su
    // primer `await`, así que el permiso se pide dentro del gesto de la persona (iOS lo exige).
    const asking: Promise<NotificationPermission> =
      typeof window !== 'undefined' && 'Notification' in window
        ? Promise.resolve(window.Notification.requestPermission())
        : Promise.resolve('denied')
    working.current = true
    setActivation({ phase: 'working', message: null, device: null })
    try {
      const result = await asking
      if (result === 'denied') {
        await refreshLocal()
        setActivation(IDLE_ACTIVATION)
        return
      }
      if (result !== 'granted') {
        // Cerró el diálogo sin elegir: el navegador permite volver a preguntar.
        setActivation({
          phase: 'dismissed',
          message: 'No diste el permiso. Puedes activar los avisos cuando quieras.',
          device: null,
        })
        return
      }
      if (!publicKey) throw new Error('Los avisos con Vigilia cerrada no están disponibles por ahora.')
      const subscription = await subscribeToPush(publicKey)
      const device = await registerThisDevice(subscription, publicKey)
      await refreshLocal()
      setActivation({ phase: 'done', message: null, device })
    } catch (error) {
      await refreshLocal().catch(() => undefined)
      setActivation({
        phase: 'error',
        message:
          error instanceof ApiError || error instanceof Error
            ? error.message
            : 'No pudimos activar los avisos en este equipo. Inténtalo de nuevo.',
        device: null,
      })
    } finally {
      working.current = false
    }
  }, [publicKey, refreshLocal])

  const status = deriveStatus({
    userId,
    configStatus: config.status,
    enabled: channelOn,
    support,
    localStatus: local.status,
    permission,
    endpoint,
    devicesStatus: devicesQuery.status,
    hasThisDevice: thisDevice !== null,
  })

  return {
    status,
    platform: support.platform,
    support,
    permission,
    devices,
    thisDevice,
    devicesStatus: channelOn && local.isSuccess ? devicesQuery.status : 'idle',
    activation,
    activate,
    recheck: refreshLocal,
    resetActivation: () => setActivation(IDLE_ACTIVATION),
    retryConfig: () => {
      void config.refetch()
    },
  }
}

interface DeriveInput {
  userId: string | undefined
  configStatus: 'pending' | 'error' | 'success'
  enabled: boolean
  support: PushSupport
  localStatus: 'pending' | 'error' | 'success'
  permission: BrowserPermission
  endpoint: string | null
  devicesStatus: 'pending' | 'error' | 'success'
  hasThisDevice: boolean
}

export function deriveStatus(input: DeriveInput): PushChannelStatus {
  if (!input.userId || input.configStatus === 'pending') return 'loading'
  if (input.configStatus === 'error') return 'unavailable'
  if (!input.enabled) return 'disabled'
  if (input.support.status === 'ios-install') return 'ios-install'
  if (input.support.status === 'unsupported') return 'unsupported'
  if (input.localStatus === 'pending') return 'loading'
  if (input.permission === 'denied') return 'blocked'
  const hasLocalSubscription = input.permission === 'granted' && input.endpoint !== null
  if (hasLocalSubscription && input.devicesStatus === 'pending') return 'loading'
  return hasLocalSubscription && input.hasThisDevice ? 'active' : 'ready'
}
