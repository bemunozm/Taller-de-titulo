/**
 * Casa o departamento que el visitante quiere llamar. Espejo de `houseNumber` en el backend
 * (`backend/src/common/validation/house-number.ts`): hasta 32 caracteres, palabras de letras y números
 * separadas por UN espacio o guion ("1203", "A-303", "Casa 5"). Un test de contrato compara ambos lados.
 */
export const HOUSE_NUMBER_MAX_LENGTH = 32
export const HOUSE_NUMBER_PATTERN = /^[A-Za-z0-9]+(?:[ -][A-Za-z0-9]+)*$/

/** Lo que el campo deja escribir: letras, números, espacio y guion; nada más llega al estado. */
export function typedHouseNumber(raw: string): string {
  return raw
    .replace(/[^A-Za-z0-9 -]/g, '')
    .replace(/^[ -]+/, '')
    .slice(0, HOUSE_NUMBER_MAX_LENGTH)
}

/** Lo que se envía: sin separadores al final ni repetidos ("A - 303 " -> "A-303"). */
export function normalizeHouseNumber(raw: string): string {
  return typedHouseNumber(raw)
    .replace(/\s*-\s*/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/ {2,}/g, ' ')
    .replace(/[ -]+$/, '')
}

export function isValidHouseNumber(value: string): boolean {
  return value.length > 0 && value.length <= HOUSE_NUMBER_MAX_LENGTH && HOUSE_NUMBER_PATTERN.test(value)
}
