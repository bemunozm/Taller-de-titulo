/**
 * Espera con reintentos a que una condición asíncrona se cumpla.
 *
 * La auditoría se escribe en segundo plano (best-effort, sin esperar la
 * respuesta de la request): una fila puede tardar en aparecer, sobre todo con
 * la base cargada en CI. En vez de un plazo fijo y corto, se reintenta con una
 * espera creciente (200 ms -> 1 s) hasta `timeoutMs` (30 s por defecto, muy por
 * debajo del `testTimeout` de 120 s). Falla con QUÉ se esperaba.
 */
export const EVENTUALLY_TIMEOUT_MS = 30_000;

export async function eventually<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  what: string,
  timeoutMs: number = EVENTUALLY_TIMEOUT_MS,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let delayMs = 200;
  for (;;) {
    const value = await read();
    if (done(value)) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`Sin resultado en ${timeoutMs} ms: ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    delayMs = Math.min(delayMs * 2, 1_000);
  }
}
