interface IdentitySource {
  roles?: ReadonlyArray<{ name: string }> | null
  isHouseholdHead?: boolean | null
  family?: { name: string; unit?: { identifier: string } | null } | null
}

/** Los roles en palabras: "Residente", "Administrador, Conserje". */
export function roleNames(user: IdentitySource): string {
  return (user.roles ?? []).map((role) => role.name).join(', ')
}

/** "Residente · Titular" bajo el nombre; sin rol queda solo lo que se sepa. */
export function roleLine(user: IdentitySource): string {
  return [roleNames(user), user.isHouseholdHead === true ? 'Titular' : ''].filter((part) => part !== '').join(' · ')
}

/** "Casa 22, Familia Díaz Soto"; vacío si la persona no está en un hogar. */
export function homeLine(user: IdentitySource): string {
  return [user.family?.unit?.identifier ?? '', user.family?.name ?? ''].filter((part) => part !== '').join(', ')
}

/** El rol de la cuenta en una frase: "Residente, titular del hogar". */
export function roleSentence(user: IdentitySource): string {
  const names = roleNames(user)
  const head = user.isHouseholdHead === true ? 'titular del hogar' : ''
  return [names, head].filter((part) => part !== '').join(', ')
}
