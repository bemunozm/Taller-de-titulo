interface HouseholdMembership {
  familyId?: string | null
  family?: { id?: string | null } | null
}

/**
 * ¿La cuenta pertenece a una familia (vive en el condominio)? Se lee de la sesión (`GET /auth/user`): `familyId`
 * es el dato canónico y `family.id` respalda una respuesta que solo trae el objeto. Sin sesión (carga o error)
 * no se afirma nada: `false`.
 */
export function belongsToHousehold(user: HouseholdMembership | null | undefined): boolean {
  if (!user) return false
  const familyId = user.familyId ?? user.family?.id
  return typeof familyId === 'string' && familyId.trim() !== ''
}
