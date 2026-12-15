/**
 * ¿Los dos identificadores (UUID) son el mismo, sin distinguir mayúsculas?
 *
 * Postgres compara un `uuid` sin distinguir mayúsculas, así que una guarda de
 * identidad en TypeScript ("es la propia cuenta") debe hacer lo mismo. Las
 * rutas ya normalizan el parámetro con `ParseUuidLowercasePipe`; esto cubre a
 * los servicios que se llaman desde otro lado (cintura y tirantes).
 */
export function isSameId(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  return (
    typeof a === 'string' &&
    typeof b === 'string' &&
    a.toLowerCase() === b.toLowerCase()
  );
}
