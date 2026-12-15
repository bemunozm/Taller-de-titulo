import { Injectable } from '@nestjs/common';
import type { HubType } from '../../hub/entities/hub.entity';

/** Cuánto se confía en el estado cacheado de un kiosco virtual (la invalidación explícita corta antes). */
export const VIRTUAL_HUB_STATE_TTL_MS = 10_000;

/** Tope de entradas (hay un kiosco virtual por condominio). */
export const VIRTUAL_HUB_STATE_MAX_ENTRIES = 1_000;

/** Lo que `VisitorSessionGuard` necesita saber del hub en CADA request. */
export interface VirtualHubState {
  active: boolean;
  type: HubType;
  organizationId: string | null;
  /** Huella del `publicAccessToken` vigente; `null` si no tiene. */
  fingerprint: string | null;
}

interface CacheEntry {
  state: VirtualHubState | null;
  expiresAt: number;
}

/**
 * Caché corta del estado del kiosco virtual, para que cada request de un
 * visitante no sea una consulta a la BD. Mismo enfoque que `HubCredentialCache`:
 *  - TTL de `VIRTUAL_HUB_STATE_TTL_MS` (cota de lo que tarda en notarse un
 *    cambio hecho directo en la BD).
 *  - `invalidate(hubId)` explícito al rotar, deshabilitar o habilitar: el corte
 *    es inmediato en esta instancia. Una lectura que empezó antes de la
 *    invalidación no repuebla la caché (`generation`).
 *  - Acotada (`VIRTUAL_HUB_STATE_MAX_ENTRIES`, se descarta lo más antiguo).
 *  - También guarda "no existe" (`null`) para que un `hubId` falso firmado
 *    no sea una consulta por request (no puede firmarlo un tercero igualmente).
 *
 * LIMITACIÓN: vive en el proceso. Con varias instancias del backend la
 * invalidación solo corta en la que atendió el cambio; las demás lo notan al
 * vencer el TTL (10 s).
 */
@Injectable()
export class VirtualHubStateCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly invalidations = new Map<string, number>();
  private sequence = 0;

  /** `undefined` = no hay entrada vigente (hay que leer la BD). */
  get(
    hubId: string,
    now: number = Date.now(),
  ): VirtualHubState | null | undefined {
    const entry = this.entries.get(hubId);
    if (!entry) {
      return undefined;
    }
    if (entry.expiresAt <= now) {
      this.entries.delete(hubId);
      return undefined;
    }
    return entry.state ? { ...entry.state } : null;
  }

  /** Marca de invalidación vigente para `hubId` (leer ANTES de ir a la BD). */
  generation(hubId: string): number {
    return this.invalidations.get(hubId) ?? 0;
  }

  /** Guarda el estado leído, salvo que `hubId` se invalidara desde `generationAtStart`. */
  set(
    hubId: string,
    state: VirtualHubState | null,
    generationAtStart: number,
    now: number = Date.now(),
  ): void {
    if (this.generation(hubId) !== generationAtStart) {
      return;
    }
    this.entries.delete(hubId);
    this.entries.set(hubId, {
      state: state ? { ...state } : null,
      expiresAt: now + VIRTUAL_HUB_STATE_TTL_MS,
    });
    evictOldest(this.entries, VIRTUAL_HUB_STATE_MAX_ENTRIES);
  }

  /** Olvida el estado de `hubId` y descarta las lecturas en curso. */
  invalidate(hubId: string): void {
    this.entries.delete(hubId);
    this.sequence += 1;
    this.invalidations.delete(hubId);
    this.invalidations.set(hubId, this.sequence);
    evictOldest(this.invalidations, VIRTUAL_HUB_STATE_MAX_ENTRIES);
  }

  size(): number {
    return this.entries.size;
  }
}

function evictOldest<V>(map: Map<string, V>, maxKeys: number): void {
  while (map.size > maxKeys) {
    const oldest = map.keys().next();
    if (oldest.done) {
      return;
    }
    map.delete(oldest.value);
  }
}
