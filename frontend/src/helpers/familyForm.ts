import { z } from 'zod'
import type { CreateFamilyPayload, FamilyDetail, FamilyListItem, UpdateFamilyPayload } from '@/types/index'

/** Límites del servidor (contrato de familias): el formulario valida exactamente lo mismo. */
export const FAMILY_LIMITS = { name: 128, description: 256 } as const

export const FAMILY_NAME_REQUIRED_MESSAGE = 'Escribe el nombre de la familia.'

export const familyFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, FAMILY_NAME_REQUIRED_MESSAGE)
    .max(FAMILY_LIMITS.name, `El nombre admite hasta ${FAMILY_LIMITS.name} caracteres.`),
  /** Id de la unidad; vacío = "Sin unidad". */
  unitId: z.string(),
  description: z.string().trim().max(FAMILY_LIMITS.description, `La descripción admite hasta ${FAMILY_LIMITS.description} caracteres.`),
  /** Solo el super administrador al crear. */
  organizationId: z.string().optional(),
})

export type FamilyFormValues = z.infer<typeof familyFormSchema>

export const EMPTY_FAMILY_FORM: FamilyFormValues = { name: '', unitId: '', description: '', organizationId: '' }

export function familyToFormValues(family: Pick<FamilyListItem | FamilyDetail, 'name' | 'description' | 'unit'>): FamilyFormValues {
  return {
    name: family.name,
    unitId: family.unit?.id ?? '',
    description: family.description ?? '',
    organizationId: '',
  }
}

/** Cuerpo de `POST /families`: lo vacío no se envía. */
export function toCreateFamilyPayload(values: FamilyFormValues, organizationId?: string): CreateFamilyPayload {
  const payload: CreateFamilyPayload = { name: values.name.trim() }
  const description = values.description.trim()
  if (description) payload.description = description
  if (values.unitId) payload.unitId = values.unitId
  if (organizationId) payload.organizationId = organizationId
  return payload
}

/**
 * Cuerpo de `PATCH /families/:id`. La unidad solo viaja si cambió, y "Sin unidad" viaja como `null` de verdad
 * (si no, el servidor no se enteraría de que la familia dejó la casa). La descripción vacía se envía `null`.
 */
export function toUpdateFamilyPayload(values: FamilyFormValues, currentUnitId: string | null): UpdateFamilyPayload {
  const payload: UpdateFamilyPayload = {
    name: values.name.trim(),
    description: values.description.trim() || null,
  }
  const nextUnitId = values.unitId || null
  if (nextUnitId !== currentUnitId) payload.unitId = nextUnitId
  return payload
}
