import { z } from 'zod'
import { CONDOMINIUM_REQUIRED_MESSAGE } from '@/helpers/condominium'
import type { Camera, CreateCameraFormData, UpdateCameraFormData } from '@/types/index'

/** Lo que se muestra en lugar de la dirección guardada (nunca viaja al servidor). */
export const SOURCE_MASK_CHAR = '•'
export const SOURCE_MASK = SOURCE_MASK_CHAR.repeat(8)

export const NAME_REQUIRED_MESSAGE = 'Escribe un nombre.'
export const SOURCE_REQUIRED_MESSAGE = 'Escribe la dirección de video.'
export const SOURCE_INVALID_MESSAGE = 'La dirección debe empezar con rtsp:// o rtsps://, con el equipo al que conectarse y sin espacios.'
export const ROLES_REQUIRED_MESSAGE = 'Elige al menos un rol. Una cámara sin roles no la ve nadie.'

/** Mismas reglas que el servidor: `rtsp://` o `rtsps://`, con host y sin espacios ni `"'<>`. */
const SOURCE_PATTERN = /^rtsps?:\/\/[^\s"'<>]+$/i

export function isValidSourceUrl(value: string): boolean {
  if (!SOURCE_PATTERN.test(value)) return false
  try {
    const url = new URL(value)
    return (url.protocol === 'rtsp:' || url.protocol === 'rtsps:') && url.hostname.length > 0
  } catch {
    return false
  }
}

export type CameraFormMode = 'create' | 'edit'

export interface CameraFormValues {
  name: string
  location: string
  /** Al editar, vacío significa "no tocar": la guardada se conserva. */
  sourceUrl: string
  roleIds: string[]
  organizationId: string
}

export interface CameraFormSchemaOptions {
  mode: CameraFormMode
  /** El super administrador al crear debe elegir condominio. */
  requireCondominium: boolean
}

export function buildCameraFormSchema({ mode, requireCondominium }: CameraFormSchemaOptions) {
  return z.object({
    name: z.string().trim().min(1, NAME_REQUIRED_MESSAGE).max(150, 'El nombre admite hasta 150 letras.'),
    location: z.string().trim().max(200, 'El lugar admite hasta 200 letras.'),
    sourceUrl: z
      .string()
      .trim()
      .superRefine((value, ctx) => {
        if (value === '') {
          if (mode === 'create') ctx.addIssue({ code: 'custom', message: SOURCE_REQUIRED_MESSAGE })
          return
        }
        if (value.length > 500) ctx.addIssue({ code: 'custom', message: 'La dirección admite hasta 500 letras.' })
        else if (!isValidSourceUrl(value)) ctx.addIssue({ code: 'custom', message: SOURCE_INVALID_MESSAGE })
      }),
    roleIds: z.array(z.string()).min(1, ROLES_REQUIRED_MESSAGE),
    organizationId: requireCondominium ? z.string().min(1, CONDOMINIUM_REQUIRED_MESSAGE) : z.string(),
  })
}

export function toCameraFormValues(camera: Camera | null): CameraFormValues {
  return {
    name: camera?.name ?? '',
    location: camera?.location ?? '',
    // La dirección guardada no se trae a la pantalla: se muestra una máscara.
    sourceUrl: '',
    roleIds: camera?.roles?.map((role) => role.id) ?? [],
    organizationId: '',
  }
}

/** Cuerpo de `POST /cameras`: nunca lleva `enableLpr` ni `enableGuardian` (el servidor los rechaza sin `cameras.enable-ia`). */
export function toCreatePayload(values: CameraFormValues, sendOrganization: boolean): CreateCameraFormData & { organizationId?: string } {
  const payload: CreateCameraFormData & { organizationId?: string } = {
    name: values.name.trim(),
    sourceUrl: values.sourceUrl.trim(),
    roleIds: values.roleIds,
  }
  const location = values.location.trim()
  if (location !== '') payload.location = location
  if (sendOrganization && values.organizationId) payload.organizationId = values.organizationId
  return payload
}

export interface EditPayloadOptions {
  /** La dirección que el usuario hizo visible (para saber si la cambió). */
  revealedSource: string | null
}

/**
 * Cuerpo de `PATCH /cameras/:id`. La dirección solo viaja si la persona escribió una distinta de la
 * guardada: la máscara, el campo sin tocar y el campo vacío conservan la actual.
 */
export function toEditPayload(values: CameraFormValues, { revealedSource }: EditPayloadOptions): UpdateCameraFormData {
  const payload: UpdateCameraFormData = {
    name: values.name.trim(),
    location: values.location.trim(),
    roleIds: values.roleIds,
  }
  const typed = values.sourceUrl.trim()
  if (typed !== '' && typed !== revealedSource) payload.sourceUrl = typed
  return payload
}

/** ¿Hay algo que guardar? Compara con lo que había al abrir. */
export function isCameraFormDirty(values: CameraFormValues, initial: CameraFormValues, sourceEdited: boolean): boolean {
  if (values.name !== initial.name || values.location !== initial.location || values.organizationId !== initial.organizationId) {
    return true
  }
  if (sourceEdited) return true
  if (values.roleIds.length !== initial.roleIds.length) return true
  const chosen = new Set(values.roleIds)
  return initial.roleIds.some((id) => !chosen.has(id))
}

export type CameraFormServerField = 'roleIds' | 'sourceUrl' | 'name' | null

/** A qué campo corresponde un error del servidor, para mostrarlo ahí y no en un aviso suelto. */
export function routeServerError(message: string, status: number | null): CameraFormServerField {
  if (status === 409) return 'sourceUrl'
  if (status !== null && status !== 400) return null
  const text = message.toLowerCase()
  if (/\brol(es)?\b/.test(text)) return 'roleIds'
  if (/(url|direcci[oó]n|fuente|rtsp)/.test(text)) return 'sourceUrl'
  if (/nombre/.test(text)) return 'name'
  return null
}
