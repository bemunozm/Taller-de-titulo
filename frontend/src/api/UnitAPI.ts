import api from '@/lib/axios'
import { toApiError } from '@/helpers/httpErrors'
import type {
  BulkUnitsResult,
  CreateBulkUnitsPayload,
  CreateUnitPayload,
  ListUnitsParams,
  Unit,
  UnitDetail,
  UnitPage,
  UpdateUnitPayload,
} from '@/types/index'

/** Listado paginado en el servidor: búsqueda, estado y conteos (`GET /units`). */
export async function listUnits(params: ListUnitsParams = {}): Promise<UnitPage> {
  try {
    const { data } = await api.get<UnitPage>('/units', { params })
    return data
  } catch (error) {
    throw toApiError(error, 'No pudimos cargar las unidades.')
  }
}

/** Detalle con quién vive hoy y el historial de familias (`GET /units/:id`). */
export async function getUnitById(id: string): Promise<UnitDetail> {
  try {
    const { data } = await api.get<UnitDetail>(`/units/${id}`)
    return data
  } catch (error) {
    throw toApiError(error, 'No pudimos cargar la unidad.')
  }
}

/** Unidades activas sin familia: las que se pueden asignar (`units.view-available`). */
export async function getAvailableUnits(): Promise<Unit[]> {
  try {
    const { data } = await api.get<Unit[]>('/units/available')
    return data
  } catch (error) {
    throw toApiError(error, 'No pudimos cargar las unidades disponibles.')
  }
}

/** Crea una unidad (super administrador: con `organizationId`). 409 si el identificador ya existe. */
export async function createUnit(payload: CreateUnitPayload): Promise<Unit> {
  try {
    const { data } = await api.post<Unit>('/units', payload)
    return data
  } catch (error) {
    throw toApiError(error, 'No pudimos crear la unidad.')
  }
}

/** Crea un rango de unidades; las que ya existían vuelven en `skipped`. */
export async function createBulkUnits(payload: CreateBulkUnitsPayload): Promise<BulkUnitsResult> {
  try {
    const { data } = await api.post<BulkUnitsResult>('/units/bulk', payload)
    return data
  } catch (error) {
    throw toApiError(error, 'No pudimos crear las unidades.')
  }
}

/** Edita, desactiva (`active: false`) o activa una unidad. Desactivar una ocupada responde 409. */
export async function updateUnit({ id, formData }: { id: string; formData: UpdateUnitPayload }): Promise<Unit> {
  try {
    const { data } = await api.patch<Unit>(`/units/${id}`, formData)
    return data
  } catch (error) {
    throw toApiError(error, 'No pudimos guardar la unidad.')
  }
}

/** Borrado lógico: la unidad pasa a "Eliminadas" y se puede restaurar. 409 si vive una familia. */
export async function deleteUnit(id: string): Promise<void> {
  try {
    await api.delete(`/units/${id}`)
  } catch (error) {
    throw toApiError(error, 'No pudimos eliminar la unidad.')
  }
}

/** Vuelve a una unidad eliminada, sin familia. */
export async function restoreUnit(id: string): Promise<Unit> {
  try {
    const { data } = await api.post<Unit>(`/units/${id}/restore`)
    return data
  } catch (error) {
    throw toApiError(error, 'No pudimos restaurar la unidad.')
  }
}
