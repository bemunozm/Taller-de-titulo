import type { OrganizationScoped } from './index'

/*
 * Unidades y familias tal como las entrega el servidor (contrato `GET /units`, `GET /families`).
 * Las fechas llegan como texto ISO: no se convierten, se formatean al mostrarlas.
 */

/** Persona resumida: lo único que ve quien no tiene `users.update`. */
export interface PersonPreview {
  id: string
  name: string
}

// ---------------------------------------------------------------------------------------------
// Unidades
// ---------------------------------------------------------------------------------------------

export interface Unit {
  id: string
  organizationId?: string | null
  block?: string | null
  number: string
  identifier: string
  floor?: number | null
  type?: string | null
  active: boolean
  deactivatedAt?: string | null
  deactivatedById?: string | null
  deletedAt?: string | null
  deletedById?: string | null
  createdAt: string
  updatedAt: string
}

/** La familia que vive hoy en la unidad, resumida. */
export interface UnitCurrentFamily {
  id: string
  name: string
  memberCount: number
  memberPreview: PersonPreview[]
  digitalConciergeEnabled: boolean
}

export interface UnitListItem extends Unit {
  currentFamily?: UnitCurrentFamily | null
  /** Solo con alcance sobre todo el condominio; si no, `null`. */
  deactivatedBy?: PersonPreview | null
  deletedBy?: PersonPreview | null
}

/** Una familia que vivió (o vive) en la unidad. `endedAt: null` = vigente. */
export interface UnitOccupancy {
  id: string
  familyId: string
  familyName: string
  familyDeleted: boolean
  startedAt: string
  endedAt: string | null
  startedById?: string | null
  endedById?: string | null
  startedByName?: string | null
  endedByName?: string | null
}

export interface UnitDetail extends UnitListItem {
  /** Vacío, o solo con la familia propia, para quien no ve todo el condominio; puede faltar. */
  occupancyHistory?: UnitOccupancy[]
}

export type UnitStatus = 'all' | 'occupied' | 'available' | 'inactive' | 'deleted'
export const UNIT_STATUSES: ReadonlyArray<UnitStatus> = ['all', 'occupied', 'available', 'inactive', 'deleted']

export interface UnitCounts {
  all: number
  occupied: number
  available: number
  inactive: number
  /** Solo con `units.delete`; sin él puede faltar. */
  deleted?: number
}

export interface ListUnitsParams {
  search?: string
  status?: UnitStatus
  page?: number
  limit?: number
}

export interface UnitPage {
  items: UnitListItem[]
  total: number
  counts: UnitCounts
  page: number
  limit: number
}

/** Cuerpo de `POST /units`. `organizationId` solo lo envía el super administrador. */
export interface CreateUnitPayload extends OrganizationScoped {
  number: string
  block?: string
  floor?: number
  type?: string
  active?: boolean
}

/** Cuerpo de `PATCH /units/:id`: `null` quita el valor (bloque, piso, tipo). */
export interface UpdateUnitPayload {
  number?: string
  block?: string | null
  floor?: number | null
  type?: string | null
  active?: boolean
}

/** Cuerpo de `POST /units/bulk`. */
export interface CreateBulkUnitsPayload extends OrganizationScoped {
  numberFrom: number
  numberTo: number
  block?: string
  floor?: number
  type?: string
  active?: boolean
}

export interface BulkUnitsResult {
  created: Unit[]
  skipped: string[]
  total: number
}

// ---------------------------------------------------------------------------------------------
// Familias
// ---------------------------------------------------------------------------------------------

/** La unidad de una familia: los datos que el listado necesita para nombrarla. */
export interface FamilyUnit {
  id: string
  identifier: string
  type?: string | null
  block?: string | null
  number?: string | null
  floor?: number | null
  active?: boolean
}

/** Persona de una familia. Quien no tiene `users.update` solo recibe `id` y `name`. */
export interface FamilyMember extends PersonPreview {
  email?: string | null
  rut?: string | null
  emailVerified?: boolean
  status?: 'active' | 'pending' | 'disabled' | 'anonymized'
  /** Titular del hogar (si el detalle de la familia lo informa). */
  isHead?: boolean
}

export interface Family {
  id: string
  organizationId?: string | null
  name: string
  description?: string | null
  unit?: FamilyUnit | null
  active: boolean
  digitalConciergeEnabled?: boolean
  deletedAt?: string | null
  deletedById?: string | null
  deletedBy?: PersonPreview | null
  createdAt?: string
  updatedAt?: string
}

export interface FamilyListItem extends Family {
  memberCount: number
  memberPreview: PersonPreview[]
}

/** Una unidad en la que la familia ya no vive. */
export interface FamilyPreviousUnit {
  id: string
  unitId: string
  unitIdentifier: string
  unitType?: string | null
  unitDeleted?: boolean
  startedAt: string
  endedAt: string | null
}

export interface FamilyDetail extends Family {
  members?: FamilyMember[]
  /** Titular del hogar; `null` si la familia aún no tiene uno. */
  headUserId?: string | null
  previousUnits?: FamilyPreviousUnit[]
  /** Desde cuándo vive en la unidad actual. */
  unitSince?: string | null
}

export type FamilyStatus = 'all' | 'with-unit' | 'without-unit' | 'inactive' | 'deleted'
export const FAMILY_STATUSES: ReadonlyArray<FamilyStatus> = ['all', 'with-unit', 'without-unit', 'inactive', 'deleted']

export interface FamilyCounts {
  all: number
  withUnit: number
  withoutUnit: number
  inactive: number
  /** Solo con `families.delete`; sin él puede faltar. */
  deleted?: number
}

export interface ListFamiliesParams {
  search?: string
  status?: FamilyStatus
  page?: number
  limit?: number
}

export interface FamilyPage {
  items: FamilyListItem[]
  total: number
  counts: FamilyCounts
  page: number
  limit: number
}

/** Cuerpo de `POST /families`. */
export interface CreateFamilyPayload extends OrganizationScoped {
  name: string
  description?: string
  unitId?: string
  active?: boolean
}

/**
 * Cuerpo de `PATCH /families/:id` (`UpdateFamilyDto`). `unitId: null` quita la unidad; `description: null`
 * borra la descripción. Un campo de más o `organizationId` responde 400.
 */
export interface UpdateFamilyPayload {
  name?: string
  description?: string | null
  unitId?: string | null
  active?: boolean
  digitalConciergeEnabled?: boolean
}

/** Candidato a miembro: con `users.update` trae correo y RUT; sin él, solo `id` y `name`. */
export interface AvailableUser extends PersonPreview {
  email?: string | null
  rut?: string | null
}

export interface AvailableUsersParams {
  search?: string
  limit?: number
}
