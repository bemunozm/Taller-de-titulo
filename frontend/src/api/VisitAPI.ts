import api from '@/lib/axios'
import { isAxiosError } from 'axios'
import { ApiError } from '@/helpers/httpErrors'
import { idempotencyConfig } from '@/helpers/idempotency'
import type { Visit, CreateVisitFormData, UpdateVisitFormData } from '@/types/index'

// Shape de error de los endpoints de Nest: `message` es un string (p.ej. el 409
// de una transición inválida) o un string[] (errores de ValidationPipe).
interface NestErrorBody {
    message?: unknown
}

/**
 * Mensaje del backend tal cual; el `fallback` solo cubre lo que no trae uno
 * (red caída, proxy con HTML, cuerpo vacío).
 */
function getApiErrorMessage(error: unknown, fallback: string): string {
    if (!isAxiosError<NestErrorBody>(error)) {
        return fallback
    }

    const message = error.response?.data?.message
    if (typeof message === 'string' && message.trim() !== '') {
        return message
    }
    if (Array.isArray(message)) {
        const parts = message.filter(
            (part): part is string => typeof part === 'string' && part.trim() !== '',
        )
        if (parts.length > 0) {
            return parts.join('. ')
        }
    }
    return fallback
}

/**
 * Error tipado de la API de visitas: conserva el mensaje del backend y el
 * estado HTTP (`null` si no hubo respuesta), para que la UI distinga un 404
 * de un 403 o de una red caída sin parsear el texto. Es un `Error` normal:
 * quien solo lee `message` no nota la diferencia.
 */
export class VisitApiError extends ApiError {
    constructor(message: string, status: number | null, networkFailure = false) {
        super(message, status, null, null, networkFailure)
        this.name = 'VisitApiError'
    }
}

function toVisitApiError(error: unknown, fallback: string): VisitApiError {
    const status = isAxiosError(error) ? (error.response?.status ?? null) : null
    const networkFailure = isAxiosError(error) && error.response === undefined
    return new VisitApiError(getApiErrorMessage(error, fallback), status, networkFailure)
}

// Obtener todas las visitas
export async function getVisits() {
    try {
        const { data } = await api.get<Visit[]>('/visits')
        return data
    } catch (error) {
        throw toVisitApiError(error, 'Error al obtener las visitas')
    }
}

// Obtener una visita por ID
export async function getVisitById(id: string) {
    try {
        const { data } = await api.get<Visit>(`/visits/${id}`)
        return data
    } catch (error) {
        throw toVisitApiError(error, 'Error al obtener la visita')
    }
}

/**
 * Busca la visita de un código leído o escrito en portería: el contenido del
 * QR o el código corto de 8 caracteres. Va en el cuerpo (nunca en la URL ni en
 * la `queryKey`): es una credencial de acceso. 404 si no existe, 403 sin
 * permiso, 429 por límite y 400 si el formato no es el de un código.
 */
export async function lookupVisit(code: string) {
    try {
        const { data } = await api.post<Visit>('/visits/lookup', { code })
        return data
    } catch (error) {
        throw toVisitApiError(error, 'Error al buscar la visita')
    }
}

export type VisitCheckKindApi = 'check-in' | 'check-out'

/** Una entrada o salida que registró la cuenta, para "Lo último que registraste". */
export interface RecentCheck {
    id: string
    visitId: string
    visitorName: string
    kind: VisitCheckKindApi
    /** Instante ISO 8601. */
    at: string
}

interface RecentChecksResponse {
    items: RecentCheck[]
}

/** Las últimas entradas y salidas de la cuenta (máx. 20, la más reciente primero). */
export async function getMyRecentChecks(): Promise<RecentCheck[]> {
    try {
        const { data } = await api.get<RecentChecksResponse>('/visits/my-recent-checks')
        return Array.isArray(data?.items) ? data.items : []
    } catch (error) {
        throw toVisitApiError(error, 'Error al obtener los últimos registros')
    }
}

/**
 * Crear una nueva visita. `idempotencyKey` (UUID, uno por intento lógico) permite reintentar
 * sin duplicar: con la misma clave el servidor devuelve la visita ya creada.
 */
export async function createVisit(formData: CreateVisitFormData, idempotencyKey?: string) {
    try {
        const { data } = await api.post<Visit>('/visits', formData, idempotencyConfig(idempotencyKey))
        return data
    } catch (error) {
        throw toVisitApiError(error, 'Error al crear la visita')
    }
}

// Actualizar una visita (409 si no está en pending/ready)
export async function updateVisit({ id, formData }: { id: string; formData: UpdateVisitFormData }) {
    try {
        const { data } = await api.patch<Visit>(`/visits/${id}`, formData)
        return data
    } catch (error) {
        throw toVisitApiError(error, 'Error al actualizar la visita')
    }
}

// Cancelar una visita (409 si no está en pending)
export async function cancelVisit(id: string) {
    try {
        const { data } = await api.post<Visit>(`/visits/${id}/cancel`)
        return data
    } catch (error) {
        throw toVisitApiError(error, 'Error al cancelar la visita')
    }
}

// Check-in de una visita (409 si no está en pending/ready)
export async function checkInVisit(id: string) {
    try {
        const { data } = await api.post<Visit>(`/visits/${id}/check-in`)
        return data
    } catch (error) {
        throw toVisitApiError(error, 'Error al realizar el check-in')
    }
}

// Check-out de una visita (solo desde active)
export async function checkOutVisit(id: string) {
    try {
        const { data } = await api.post<Visit>(`/visits/${id}/check-out`)
        return data
    } catch (error) {
        throw toVisitApiError(error, 'Error al realizar el check-out')
    }
}

// Eliminar una visita
export async function deleteVisit(id: string) {
    try {
        await api.delete(`/visits/${id}`)
    } catch (error) {
        throw toVisitApiError(error, 'Error al eliminar la visita')
    }
}
