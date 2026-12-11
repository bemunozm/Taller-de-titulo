import api from '@/lib/axios'
import type { Camera, DirectionLine, GuardianFaceMode, GuardianZone, CameraLprSettingsResponse, CreateCameraPayload, LprSettings, UpdateCameraFormData } from '@/types/index'
import { cameraLprSettingsResponseSchema, parseGuardianFaceMode, passageLineSchema, serializeGuardianZones } from '@/types/index'
import { toApiError } from '@/helpers/httpErrors'
import { z } from 'zod'

export const ENABLE_IA_FORBIDDEN_MESSAGE = 'No tienes permiso para encender, apagar ni cambiar el análisis de la cámara.'

export async function enableCameraGuardian(id: string, enableGuardian: boolean): Promise<{ id: string; name: string; enableGuardian: boolean }> {
  try {
    const { data } = await api.patch(`/cameras/${id}/enable-guardian`, { enableGuardian })
    return data
  } catch (error) {
    throw toApiError(error, 'No se pudo cambiar el Guardián', { 403: ENABLE_IA_FORBIDDEN_MESSAGE })
  }
}

export async function listCameras(): Promise<Camera[]> {
  try {
    const { data } = await api.get<Camera[]>('/cameras')
    return data || []
  } catch (error) {
    throw toApiError(error, 'No se pudieron cargar las cámaras')
  }
}

export async function createCamera(formData: CreateCameraPayload): Promise<Camera> {
  try {
    const { data } = await api.post<Camera>('/cameras', formData)
    return data
  } catch (error) {
    throw toApiError(error, 'No se pudo agregar la cámara')
  }
}

export async function updateCamera(id: string, formData: UpdateCameraFormData): Promise<Camera> {
  try {
    const { data } = await api.patch<Camera>(`/cameras/${id}`, formData)
    return data
  } catch (error) {
    throw toApiError(error, 'No se pudo guardar la cámara')
  }
}

export async function deleteCamera(id: string): Promise<unknown> {
  try {
    const { data } = await api.delete(`/cameras/${id}`)
    return data
  } catch (error) {
    throw toApiError(error, 'No se pudo eliminar la cámara')
  }
}

/** Resultado real de reconectar: el servidor responde 200 aunque no logre inscribirla. */
const registerResultSchema = z.object({
  registered: z.boolean().catch(false),
  reason: z.string().optional().catch(undefined),
})

export type RegisterCameraResult = z.infer<typeof registerResultSchema>

export async function registerCamera(id: string): Promise<RegisterCameraResult> {
  try {
    const { data } = await api.post<unknown>(`/cameras/${id}/register`)
    return registerResultSchema.parse(data ?? {})
  } catch (error) {
    throw toApiError(error, 'No se pudo reconectar la cámara')
  }
}

export async function getCameraSourceUrl(id: string): Promise<{ sourceUrl: string | null }> {
  try {
    const { data } = await api.get(`/cameras/${id}/source`)
    return data
  } catch (error) {
    throw toApiError(error, 'No fue posible obtener la dirección de video')
  }
}

export async function getCameraHasSource(id: string): Promise<{ hasSource: boolean }> {
  try {
    const { data } = await api.get(`/cameras/${id}/has-source`)
    return data
  } catch (error) {
    throw toApiError(error, 'No se pudo consultar la dirección de video')
  }
}

export async function enableCameraLpr(id: string, enableLpr: boolean): Promise<{ id: string; name: string; enableLpr: boolean }> {
  try {
    const { data } = await api.patch(`/cameras/${id}/enable-lpr`, { enableLpr })
    return data
  } catch (error) {
    throw toApiError(error, 'No se pudo cambiar la lectura de patentes', { 403: ENABLE_IA_FORBIDDEN_MESSAGE })
  }
}

/** Zonas del Guardián con su tipo (intrusión o merodeo): reemplaza todas las zonas de la cámara. Siempre envía el formato nuevo. */
export async function updateCameraGuardianZones(id: string, zones: GuardianZone[]): Promise<void> {
  try {
    await api.patch(`/cameras/${id}/zones`, { zones: serializeGuardianZones(zones) })
  } catch (error) {
    throw toApiError(error, 'Error al guardar las zonas')
  }
}

/**
 * Línea de paso de la bitácora peatonal (`PATCH /cameras/:id/guardian-passage-line`, permiso
 * `cameras.update`). `null` desactiva el registro de personas en la cámara. Se valida antes
 * de enviar con las mismas reglas que el backend (largo mínimo, sin claves extra).
 */
export async function updateCameraGuardianPassageLine(id: string, passageLine: DirectionLine | null): Promise<void> {
  if (passageLine !== null && !passageLineSchema.safeParse(passageLine).success) {
    throw new Error('La línea de paso no es válida: debe tener un largo mínimo y quedar dentro de la imagen')
  }
  try {
    await api.patch(`/cameras/${id}/guardian-passage-line`, { passageLine })
  } catch (error) {
    throw toApiError(error, 'Error al guardar la línea de paso')
  }
}

/**
 * Nivel de rostro del Guardián (`PATCH /cameras/:id/guardian-face`, permiso `cameras.enable-ia`): `bestshot` guarda el
 * mejor recorte del rostro de cada persona que pasa; `shadow` además lo compara con los rostros registrados, solo para la
 * revisión de la administración, y exige también `biometrics.manage` (sin él, 403 con el mensaje del servidor).
 * Devuelve el modo ya guardado.
 */
export async function updateCameraGuardianFace(id: string, faceMode: GuardianFaceMode): Promise<GuardianFaceMode> {
  try {
    const { data } = await api.patch<unknown>(`/cameras/${id}/guardian-face`, { faceMode })
    return parseGuardianFaceMode((data as { guardianFaceMode?: unknown } | null)?.guardianFaceMode ?? faceMode)
  } catch (error) {
    throw toApiError(error, 'No se pudo guardar el rostro de quien cruza', {
      403: 'Necesitas permiso para administrar el registro de rostros.',
      409: 'El registro de rostros está apagado en esta instalación.',
    })
  }
}

/** Configuración de visión LPR de la cámara; `lprSettings: null` = defaults del worker. */
export async function getCameraLprSettings(id: string): Promise<CameraLprSettingsResponse> {
  try {
    const { data } = await api.get<unknown>(`/cameras/${id}/lpr-settings`)
    return cameraLprSettingsResponseSchema.parse(data)
  } catch (error) {
    throw toApiError(error, 'No se pudo cargar la configuración LPR')
  }
}

/** Reemplaza (no mezcla) la configuración LPR: hay que enviar el objeto completo. */
export async function updateCameraLprSettings(
  id: string,
  settings: LprSettings,
): Promise<CameraLprSettingsResponse> {
  try {
    const { data } = await api.patch<unknown>(`/cameras/${id}/lpr-settings`, settings)
    return cameraLprSettingsResponseSchema.parse(data)
  } catch (error) {
    throw toApiError(error, 'No se pudo guardar la configuración LPR')
  }
}

/** Vuelve a los defaults del worker (el backend interpreta `{}` como `null`). */
export async function resetCameraLprSettings(id: string): Promise<CameraLprSettingsResponse> {
  return updateCameraLprSettings(id, {})
}

const CAMERA_STATES = ['working', 'degraded', 'idle', 'unregistered', 'disabled'] as const
export type CameraHealthState = (typeof CAMERA_STATES)[number]

const FUNCTION_STATUSES = ['ok', 'degraded', 'down', 'disabled'] as const
export type SystemFunctionStatus = (typeof FUNCTION_STATUSES)[number]

const functionReportSchema = z
  .object({
    enabled: z.boolean().catch(false),
    worker: z.string().nullable().catch(null),
  })
  .catch({ enabled: false, worker: null })

export type CameraFunctionReport = z.infer<typeof functionReportSchema>

const cameraStatusSchema = z.object({
  id: z.string(),
  state: z.enum(CAMERA_STATES).catch('idle'),
  video: z
    .object({
      registered: z.boolean().catch(false),
      ready: z.boolean().nullable().catch(null),
    })
    .catch({ registered: false, ready: null }),
  plates: functionReportSchema,
  guardian: functionReportSchema,
})

export type CameraStatusEntry = z.infer<typeof cameraStatusSchema>

/**
 * Resumen del sistema. Si falta o llega malformado queda `undefined` ("sin dato"): nunca se asume que algo
 * funciona. Solo los contadores toleran un valor raro.
 */
const systemStatusSchema = z
  .object({
    video: z.enum(['ok', 'down']),
    plates: z.enum(FUNCTION_STATUSES),
    guardian: z.enum(FUNCTION_STATUSES),
    platesStopped: z.number().catch(0),
    guardianStopped: z.number().catch(0),
  })
  .optional()
  .catch(undefined)

export type SystemStatus = NonNullable<z.infer<typeof systemStatusSchema>>

/**
 * Respuesta de `GET /cameras/status` (requiere `cameras.update`). Tolerante: un
 * estado de cámara desconocido cuenta como `idle`; un resumen del sistema ausente o malformado, como sin dato.
 */
export const camerasStatusResponseSchema = z.object({
  system: systemStatusSchema,
  cameras: z.array(cameraStatusSchema),
})

export type CamerasStatusResponse = z.infer<typeof camerasStatusResponseSchema>

export async function getCamerasStatus(): Promise<CamerasStatusResponse> {
  try {
    const { data } = await api.get<unknown>('/cameras/status')
    return camerasStatusResponseSchema.parse(data)
  } catch (error) {
    throw toApiError(error, 'No se pudo cargar el estado de las cámaras')
  }
}
