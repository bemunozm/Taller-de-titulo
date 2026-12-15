import api from '@/lib/axios'
import { toApiError, type StatusMessages } from '@/helpers/httpErrors'
import { idempotencyConfig } from '@/helpers/idempotency'
import {
  vehicleDetailSchema,
  vehicleListSchema,
  vehiclePassagesSchema,
  vehicleStatsSchema,
  type CreateVehiclePayload,
  type ListVehiclesParams,
  type UpdateVehiclePayload,
  type Vehicle,
  type VehicleDetail,
  type VehicleList,
  type VehiclePassages,
  type VehicleStats,
} from '@/types/index'

// Mensajes de los rechazos del backend (P5.C) cuando no traen `message`.
const WRITE_ERRORS: StatusMessages = {
    400: 'Revisa los datos: tipo de vehículo o nivel de acceso no válido',
    403: 'No puedes registrar un vehículo a nombre de ese propietario',
    409: 'Ya existe un vehículo con esa patente en el condominio',
}

/** El servidor topa `limit` en 100. */
const MAX_PAGE_SIZE = 100

/** Solo viajan los parámetros presentes: uno vacío o desconocido es un 400. */
function toQuery(params: ListVehiclesParams): Record<string, string | number | boolean> {
    const query: Record<string, string | number | boolean> = {}
    if (params.limit !== undefined) query.limit = params.limit
    if (params.offset !== undefined) query.offset = params.offset
    if (params.search) query.search = params.search
    if (params.group) query.group = params.group
    if (params.active !== undefined) query.active = params.active
    if (params.sort) query.sort = params.sort
    return query
}

// Una página de vehículos con búsqueda, grupo, estado y orden (400 si un parámetro es inválido)
export async function listVehicles(params: ListVehiclesParams = {}): Promise<VehicleList> {
    try {
        const { data } = await api.get<unknown>('/vehicles', { params: toQuery(params) })
        return vehicleListSchema.parse(data)
    } catch (error) {
        throw toApiError(error, 'Error al obtener los vehículos')
    }
}

// Todos los vehículos de una sola página (hasta 100): para los paneles del inicio que solo cuentan o listan.
export async function getVehicles(): Promise<Vehicle[]> {
    const { items } = await listVehicles({ limit: MAX_PAGE_SIZE })
    return items
}

// Totales por grupo; los inactivos cuentan aparte (transversales a los grupos)
export async function getVehicleStats(): Promise<VehicleStats> {
    try {
        const { data } = await api.get<unknown>('/vehicles/stats')
        return vehicleStatsSchema.parse(data)
    } catch (error) {
        throw toApiError(error, 'Error al obtener los totales de vehículos')
    }
}

// Un vehículo; 404 si no existe o es de otra casa, 400 si el id no es un UUID
export async function getVehicle(id: string): Promise<VehicleDetail> {
    try {
        const { data } = await api.get<unknown>(`/vehicles/${encodeURIComponent(id)}`)
        return vehicleDetailSchema.parse(data)
    } catch (error) {
        throw toApiError(error, 'Error al obtener el vehículo')
    }
}

// Un vehículo por su patente (404 si no está registrada)
export async function getVehicleByPlate(plate: string): Promise<VehicleDetail> {
    try {
        const { data } = await api.get<unknown>(`/vehicles/plate/${encodeURIComponent(plate)}`)
        return vehicleDetailSchema.parse(data)
    } catch (error) {
        throw toApiError(error, 'Error al buscar el vehículo')
    }
}

// Últimos pasos por el portón y total de los últimos 30 días
export async function getVehiclePassages(id: string, limit?: number): Promise<VehiclePassages> {
    try {
        const { data } = await api.get<unknown>(`/vehicles/${encodeURIComponent(id)}/passages`, {
            params: limit === undefined ? undefined : { limit },
        })
        return vehiclePassagesSchema.parse(data)
    } catch (error) {
        throw toApiError(error, 'Error al obtener los últimos pasos del vehículo')
    }
}

// Crear un nuevo vehículo (400 enum inválido, 403 dueño ajeno, 409 patente duplicada)
// `idempotencyKey` (UUID, uno por intento lógico): reintentar con la misma clave no duplica el vehículo
export async function createVehicle(payload: CreateVehiclePayload, idempotencyKey?: string) {
    try {
        const { data } = await api.post<Vehicle>('/vehicles', payload, idempotencyConfig(idempotencyKey))
        return data
    } catch (error) {
        throw toApiError(error, 'Error al crear el vehículo', WRITE_ERRORS)
    }
}

// Actualizar un vehículo
export async function updateVehicle({ id, formData }: { id: string; formData: UpdateVehiclePayload }) {
    try {
        const { data } = await api.put<Vehicle>(`/vehicles/${id}`, formData)
        return data
    } catch (error) {
        throw toApiError(error, 'Error al actualizar el vehículo', WRITE_ERRORS)
    }
}

// Eliminar un vehículo
export async function deleteVehicle(id: string) {
    try {
        await api.delete(`/vehicles/${id}`)
    } catch (error) {
        throw toApiError(error, 'Error al eliminar el vehículo', {
            403: 'No puedes eliminar este vehículo',
            409: 'El vehículo tiene visitas asociadas y no se puede eliminar; márcalo como inactivo',
        })
    }
}
