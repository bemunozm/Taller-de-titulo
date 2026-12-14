/** Ventana del tope global de comentarios: una hora. */
export const FEEDBACK_GLOBAL_WINDOW_MS = 60 * 60 * 1000;

/**
 * Comentarios que el sistema entero acepta por ventana (todas las personas y
 * condominios): el correo sale por la misma cuenta SMTP que las activaciones y
 * los restablecimientos de contraseña, y ese canal no debe saturarse.
 */
export const FEEDBACK_GLOBAL_MAX_PER_WINDOW = 40;

/**
 * Tope en una ventana DESLIZANTE, en memoria: guarda la hora de cada intento
 * aceptado (a lo más `max`, así que la memoria está acotada). El backend corre
 * en UNA sola instancia, por eso el contador vive en el proceso; con varias
 * réplicas cada una tendría el suyo y habría que moverlo a un almacén común.
 * Un reinicio lo pone en cero.
 */
export class SlidingWindowCap {
  private readonly acceptedAt: number[] = [];

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Registra un intento y devuelve `true`; `false` si la ventana ya está llena. */
  tryAcquire(): boolean {
    const current = this.now();
    const cutoff = current - this.windowMs;
    while (this.acceptedAt.length > 0 && this.acceptedAt[0] <= cutoff) {
      this.acceptedAt.shift();
    }
    if (this.acceptedAt.length >= this.max) {
      return false;
    }
    this.acceptedAt.push(current);
    return true;
  }
}
