import { useCallback, useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getNotificationPreferences, updateNotificationPreferences } from '@/api/NotificationSettingsAPI'
import { ApiError } from '@/helpers/httpErrors'
import { useAuth } from '@/hooks/useAuth'
import type {
  DoNotDisturbChange,
  DoNotDisturbSettings,
  NotificationPreferences,
  UpdateNotificationPreferencesBody,
} from '@/types/notificationSettings'

export const notificationPreferencesKey = (userId: string | undefined) => ['notification-preferences', userId] as const
const UPDATE_MUTATION_KEY = ['notification-preferences', 'update'] as const

export type PreferenceChannel = 'inApp' | 'push'

type PreferenceChange =
  | { kind: 'event'; eventKey: string; channel: PreferenceChannel; value: boolean }
  | { kind: 'doNotDisturb'; next: DoNotDisturbChange }

interface RollbackContext {
  /** Lo que valía lo que este cambio tocó, para devolverlo si el servidor lo rechaza. */
  previous: boolean | DoNotDisturbSettings | null
}

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error'

export interface SaveState {
  status: SaveStatus
  message: string | null
}

const SAVED_VISIBLE_MS = 2500

function applyChange(preferences: NotificationPreferences, change: PreferenceChange): NotificationPreferences {
  if (change.kind === 'doNotDisturb') {
    return { ...preferences, doNotDisturb: { ...preferences.doNotDisturb, ...change.next } }
  }
  return {
    ...preferences,
    events: preferences.events.map((event) =>
      event.key !== change.eventKey
        ? event
        : change.channel === 'inApp'
          ? { ...event, inApp: { ...event.inApp, value: change.value } }
          : { ...event, push: { ...event.push, value: change.value } },
    ),
  }
}

function previousValueOf(preferences: NotificationPreferences, change: PreferenceChange): RollbackContext['previous'] {
  if (change.kind === 'doNotDisturb') return preferences.doNotDisturb
  const event = preferences.events.find((candidate) => candidate.key === change.eventKey)
  if (!event) return null
  return change.channel === 'inApp' ? event.inApp.value : event.push.value
}

/** Devuelve SOLO lo que este cambio había tocado, sin pisar otros cambios que sigan en vuelo. */
function revertChange(
  preferences: NotificationPreferences,
  change: PreferenceChange,
  previous: RollbackContext['previous'],
): NotificationPreferences {
  if (previous === null) return preferences
  if (change.kind === 'doNotDisturb') {
    return typeof previous === 'object' ? { ...preferences, doNotDisturb: previous } : preferences
  }
  return typeof previous === 'boolean' ? applyChange(preferences, { ...change, value: previous }) : preferences
}

function toBody(change: PreferenceChange): UpdateNotificationPreferencesBody {
  if (change.kind === 'doNotDisturb') return { doNotDisturb: change.next }
  return { preferences: [{ eventKey: change.eventKey, [change.channel]: change.value }] }
}

export interface UseNotificationPreferences {
  query: { isPending: boolean; isError: boolean; error: unknown; refetch: () => void }
  preferences: NotificationPreferences | undefined
  saveState: SaveState
  setChannel: (eventKey: string, channel: PreferenceChannel, value: boolean) => void
  setDoNotDisturb: (next: DoNotDisturbChange) => void
}

/**
 * Preferencias de "Qué me avisan". Cada cambio se guarda al instante: se refleja de inmediato
 * (actualización optimista) y, si el servidor lo rechaza, se devuelve lo que había y se avisa.
 * Los guardados corren de a uno (mismo `scope`), así la respuesta de uno nunca pisa a otro.
 */
export function useNotificationPreferences(): UseNotificationPreferences {
  const { data: user } = useAuth()
  const userId = user?.id
  const queryClient = useQueryClient()
  const key = notificationPreferencesKey(userId)
  const [saveState, setSaveState] = useState<SaveState>({ status: 'idle', message: null })

  const query = useQuery({
    queryKey: key,
    queryFn: getNotificationPreferences,
    enabled: Boolean(userId),
    staleTime: 60_000,
  })

  const mutation = useMutation<NotificationPreferences, Error, PreferenceChange, RollbackContext>({
    mutationKey: UPDATE_MUTATION_KEY,
    scope: { id: 'notification-preferences' },
    mutationFn: (change) => updateNotificationPreferences(toBody(change)),
    onMutate: async (change) => {
      await queryClient.cancelQueries({ queryKey: key })
      const current = queryClient.getQueryData<NotificationPreferences>(key)
      setSaveState({ status: 'saving', message: null })
      if (!current) return { previous: null }
      queryClient.setQueryData<NotificationPreferences>(key, applyChange(current, change))
      return { previous: previousValueOf(current, change) }
    },
    onError: (error, change, context) => {
      queryClient.setQueryData<NotificationPreferences>(key, (current) =>
        current ? revertChange(current, change, context?.previous ?? null) : current,
      )
      const reason = error instanceof ApiError ? error.message : 'No pudimos guardar el cambio.'
      setSaveState({ status: 'error', message: `No se guardó el cambio. ${reason}` })
      // Si ya no queda nada en vuelo, se vuelve a leer lo guardado para no quedar desfasados.
      if (queryClient.isMutating({ mutationKey: UPDATE_MUTATION_KEY }) <= 1) {
        void queryClient.invalidateQueries({ queryKey: key })
      }
    },
    onSuccess: (saved) => {
      // La respuesta es la vista completa y ya actualizada: se adopta solo si es la última en vuelo.
      if (queryClient.isMutating({ mutationKey: UPDATE_MUTATION_KEY }) <= 1) {
        queryClient.setQueryData<NotificationPreferences>(key, saved)
      }
      setSaveState({ status: 'saved', message: null })
    },
  })

  useEffect(() => {
    if (saveState.status !== 'saved') return
    const timer = setTimeout(() => setSaveState({ status: 'idle', message: null }), SAVED_VISIBLE_MS)
    return () => clearTimeout(timer)
  }, [saveState])

  const { mutate } = mutation
  const setChannel = useCallback(
    (eventKey: string, channel: PreferenceChannel, value: boolean) => {
      mutate({ kind: 'event', eventKey, channel, value })
    },
    [mutate],
  )
  const setDoNotDisturb = useCallback(
    (next: DoNotDisturbChange) => {
      mutate({ kind: 'doNotDisturb', next })
    },
    [mutate],
  )

  return {
    query: {
      isPending: query.isPending,
      isError: query.isError,
      error: query.error,
      refetch: () => {
        void query.refetch()
      },
    },
    preferences: query.data,
    saveState,
    setChannel,
    setDoNotDisturb,
  }
}
