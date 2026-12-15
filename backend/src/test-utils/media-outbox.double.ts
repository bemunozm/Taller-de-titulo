import type { DataSource, FindOperator, Repository } from 'typeorm';
import type { MediaOutboxItem } from '../storage/entities/media-outbox-item.entity';

/**
 * Doble en memoria de `media_outbox`: el repositorio (lo que usa `MediaService`
 * y el drenador) y un `DataSource` cuya transacción reproduce el "claim"
 * (`FOR UPDATE SKIP LOCKED` + arriendo). Sin BD: solo para specs.
 */
export class InMemoryMediaOutbox {
  rows: MediaOutboxItem[] = [];
  /** `true`: el INSERT falla (BD caída). */
  failInsert = false;
  private nextId = 1;

  private matchesKeys(row: MediaOutboxItem, keys: string[]): boolean {
    return keys.includes(row.objectKey);
  }

  private builder(): Record<string, unknown> {
    const state: {
      mode: 'select' | 'delete' | 'update';
      keys: string[];
      now?: Date;
      limit?: number;
      patch?: Partial<MediaOutboxItem>;
      ids?: string[];
    } = { mode: 'select', keys: [] };
    const qb: Record<string, unknown> = {
      select: () => qb,
      addSelect: () => qb,
      setLock: () => qb,
      setOnLocked: () => qb,
      orderBy: () => qb,
      limit: (n: number) => {
        state.limit = n;
        return qb;
      },
      delete: () => {
        state.mode = 'delete';
        return qb;
      },
      update: () => {
        state.mode = 'update';
        return qb;
      },
      set: (patch: Partial<MediaOutboxItem>) => {
        state.patch = patch;
        return qb;
      },
      whereInIds: (ids: string[]) => {
        state.ids = ids;
        return qb;
      },
      where: (_sql: string, params?: { keys?: string[]; now?: Date }) => {
        if (params?.keys) state.keys = params.keys;
        if (params?.now) state.now = params.now;
        return qb;
      },
      getRawOne: () =>
        Promise.resolve({
          rows: String(this.rows.length),
          bytes: String(this.rows.reduce((sum, r) => sum + r.sizeBytes, 0)),
        }),
      getMany: () =>
        Promise.resolve(
          this.rows
            .filter((row) => !state.now || row.nextAttemptAt <= state.now)
            .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
            .slice(0, state.limit ?? this.rows.length),
        ),
      execute: () => {
        if (state.mode === 'delete') {
          const before = this.rows.length;
          this.rows = this.rows.filter((r) => !this.matchesKeys(r, state.keys));
          return Promise.resolve({ affected: before - this.rows.length });
        }
        if (state.mode === 'update' && state.patch && state.ids) {
          for (const row of this.rows) {
            if (state.ids.includes(row.id)) Object.assign(row, state.patch);
          }
        }
        return Promise.resolve({ affected: 0 });
      },
    };
    return qb;
  }

  readonly repository = {
    findOne: ({ where }: { where: { objectKey: string } }) =>
      Promise.resolve(
        this.rows.find((row) => row.objectKey === where.objectKey) ?? null,
      ),
    insert: (data: Partial<MediaOutboxItem>) => {
      if (this.failInsert) return Promise.reject(new Error('db down'));
      if (this.rows.some((row) => row.objectKey === data.objectKey)) {
        return Promise.reject(new Error('duplicate key'));
      }
      this.rows.push({
        id: `outbox-${this.nextId++}`,
        attempts: 0,
        nextAttemptAt: new Date(0),
        lastError: null,
        createdAt: new Date(),
        ...data,
      } as MediaOutboxItem);
      return Promise.resolve({});
    },
    delete: (criteria: { id?: string; createdAt?: FindOperator<Date> }) => {
      const before = this.rows.length;
      if (criteria.id) {
        this.rows = this.rows.filter((row) => row.id !== criteria.id);
      } else if (criteria.createdAt) {
        const limit = criteria.createdAt.value;
        this.rows = this.rows.filter((row) => row.createdAt >= limit);
      }
      return Promise.resolve({ affected: before - this.rows.length });
    },
    update: (criteria: { id: string }, patch: Partial<MediaOutboxItem>) => {
      const row = this.rows.find((r) => r.id === criteria.id);
      if (row) Object.assign(row, patch);
      return Promise.resolve({ affected: row ? 1 : 0 });
    },
    count: () => Promise.resolve(this.rows.length),
    createQueryBuilder: () => this.builder(),
  };

  asRepository(): Repository<MediaOutboxItem> {
    return this.repository as unknown as Repository<MediaOutboxItem>;
  }

  asDataSource(): DataSource {
    const manager = { getRepository: () => this.repository };
    return {
      transaction: (work: (m: typeof manager) => Promise<unknown>) =>
        work(manager),
    } as unknown as DataSource;
  }
}
