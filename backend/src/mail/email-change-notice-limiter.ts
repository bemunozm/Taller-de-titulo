/** Avisos de cambio de correo que una cuenta puede disparar por ventana. */
export const EMAIL_CHANGE_NOTICES_PER_WINDOW = 5;

/** Ventana (ms) del tope: una hora. */
export const EMAIL_CHANGE_NOTICE_WINDOW_MS = 60 * 60 * 1000;

/** Cuentas distintas que se recuerdan antes de barrer las vencidas. */
const SWEEP_THRESHOLD = 1_000;

/**
 * Tope de correos disparados por el cambio de correo de UNA cuenta (5 por
 * hora). Los endpoints de perfil dejan cambiar el correo a quien tenga sesión
 * y cada cambio manda correos a dos direcciones: sin tope, una sesión robada
 * (o un guion) podría usar a Vigilia para llenar la bandeja de un tercero. El
 * tope solo frena los AVISOS: el cambio de correo en sí no se bloquea (eso lo
 * limita la política `@RateLimit` de la ruta). Memoria del proceso: alcanza
 * para un backend de una sola instancia, y con varias el tope real es
 * `N x 5`.
 */
export class EmailChangeNoticeLimiter {
  private readonly windows = new Map<string, number[]>();

  constructor(
    private readonly limit: number = EMAIL_CHANGE_NOTICES_PER_WINDOW,
    private readonly windowMs: number = EMAIL_CHANGE_NOTICE_WINDOW_MS,
  ) {}

  /** `true` y cuenta el aviso si aún hay cupo; `false` si la cuenta ya lo agotó. */
  tryAcquire(key: string, now: number = Date.now()): boolean {
    if (this.windows.size >= SWEEP_THRESHOLD) {
      this.sweep(now);
    }
    const recent = (this.windows.get(key) ?? []).filter(
      (at) => now - at < this.windowMs,
    );
    if (recent.length >= this.limit) {
      this.windows.set(key, recent);
      return false;
    }
    recent.push(now);
    this.windows.set(key, recent);
    return true;
  }

  private sweep(now: number): void {
    for (const [key, stamps] of this.windows) {
      if (stamps.every((at) => now - at >= this.windowMs)) {
        this.windows.delete(key);
      }
    }
  }
}
