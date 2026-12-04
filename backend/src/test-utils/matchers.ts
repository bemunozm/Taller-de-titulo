/**
 * `expect.any(...)` tipado: devuelve `any`, y asignarlo a una propiedad de un
 * objeto literal rompe `no-unsafe-assignment`. Estos helpers lo devuelven con
 * el tipo que el matcher acepta.
 */
export function anyString(): string {
  return expect.any(String) as string;
}

export function anyNumber(): number {
  return expect.any(Number) as number;
}
