/**
 * Lectura de una cosa vigilada (una cámara, un módulo del portón) en un
 * instante: funciona (`up`) o no (`down`). Lo que NO se pudo averiguar no se
 * informa: se omite de la lectura (ver `OutageTracker.observe`).
 */
export type OutageReading = 'up' | 'down';

interface OutageEntry {
  downSince: number;
  notified: boolean;
}

/**
 * Transición de estado con espera mínima: decide CUÁNDO avisar una caída,
 * sin hacer E/S (la lógica es pura y se prueba sin reloj ni base de datos).
 *
 *  - Una caída solo se avisa cuando lleva `graceMs` de forma CONTINUA. Un
 *    corte corto (un reinicio de WiFi, un worker que se reinicia solo) no
 *    avisa nada.
 *  - UN solo aviso por caída: tras avisar, la clave queda marcada hasta que
 *    vuelva a funcionar.
 *  - Arranque en frío: el estado vive en memoria, así que tras un reinicio
 *    del servidor cada caída parte de cero y recién avisa después de
 *    `graceMs` de verla caída. Nada se avisa "de golpe" al arrancar.
 *  - Lo que no está en la lectura (no se pudo averiguar, o ya no existe) no
 *    cambia nada ni avisa: la clave que desaparece se olvida, así una cámara
 *    eliminada o un módulo dado de baja no queda "caído" para siempre.
 *
 * No avisa la recuperación: el catálogo de avisos no la contempla.
 */
export class OutageTracker {
  private readonly entries = new Map<string, OutageEntry>();

  constructor(private readonly graceMs: number) {}

  /**
   * Aplica una lectura y devuelve las claves que hay que avisar AHORA (caídas
   * que cumplieron la espera y aún no se avisaron).
   */
  observe(readings: ReadonlyMap<string, OutageReading>, now: number): string[] {
    for (const key of this.entries.keys()) {
      if (!readings.has(key)) {
        this.entries.delete(key);
      }
    }

    const toNotify: string[] = [];
    for (const [key, reading] of readings) {
      if (reading === 'up') {
        this.entries.delete(key);
        continue;
      }
      const entry = this.entries.get(key);
      if (!entry) {
        this.entries.set(key, { downSince: now, notified: false });
        // Con espera 0 la caída se avisa en la primera lectura.
        if (this.graceMs <= 0) {
          this.markNotified(key, toNotify);
        }
        continue;
      }
      if (!entry.notified && now - entry.downSince >= this.graceMs) {
        this.markNotified(key, toNotify);
      }
    }
    return toNotify;
  }

  /** Desde cuándo está caída una clave (`null` si no lo está o no se vio caer). */
  downSince(key: string): number | null {
    return this.entries.get(key)?.downSince ?? null;
  }

  /** Cuántas caídas se están siguiendo (avisadas o no). */
  size(): number {
    return this.entries.size;
  }

  private markNotified(key: string, toNotify: string[]): void {
    const entry = this.entries.get(key);
    if (entry) {
      entry.notified = true;
      toNotify.push(key);
    }
  }
}
