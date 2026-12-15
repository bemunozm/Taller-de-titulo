import { readFileSync } from 'fs';
import { join } from 'path';
import { buildHttpCorsOptions } from '../http/http-cors.options';
import {
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENT_BODY_MISMATCH_MESSAGE,
  IDEMPOTENT_RECORD_DELETED_MESSAGE,
  IDEMPOTENT_REPLAY_WINDOW_MS,
  IDEMPOTENT_REQUEST_EXPIRED_MESSAGE,
  INVALID_IDEMPOTENCY_KEY_MESSAGE,
} from './idempotency';

interface IdempotencyContract {
  header: { name: string };
  endpoints: Array<{ method: string; path: string }>;
  messages: {
    invalidKey: string;
    deletedRecord: string;
    expired: string;
    bodyMismatch: string;
  };
  responses: Record<string, number>;
  replayWindowHours: number;
  health: { statuses: { ok: number; unavailable: number } };
  cors: { allowedRequestHeader: string };
}

/** El backend cumple `contracts/idempotency.json` (el frontend lo prueba por su lado). */
describe('contracts/idempotency.json', () => {
  const contract = JSON.parse(
    readFileSync(
      join(__dirname, '..', '..', '..', '..', 'contracts', 'idempotency.json'),
      'utf8',
    ),
  ) as IdempotencyContract;

  it('la cabecera es la que lee el backend (Node la entrega en minúsculas)', () => {
    expect(contract.header.name.toLowerCase()).toBe(IDEMPOTENCY_KEY_HEADER);
  });

  it('los mensajes coinciden con los del backend', () => {
    expect(contract.messages.invalidKey).toBe(INVALID_IDEMPOTENCY_KEY_MESSAGE);
    expect(contract.messages.deletedRecord).toBe(
      IDEMPOTENT_RECORD_DELETED_MESSAGE,
    );
  });

  it('el vencimiento y el cuerpo distinto coinciden con el backend', () => {
    expect(contract.messages.expired).toBe(IDEMPOTENT_REQUEST_EXPIRED_MESSAGE);
    expect(contract.messages.bodyMismatch).toBe(
      IDEMPOTENT_BODY_MISMATCH_MESSAGE,
    );
    expect(contract.replayWindowHours * 60 * 60 * 1000).toBe(
      IDEMPOTENT_REPLAY_WINDOW_MS,
    );
    expect(contract.responses).toMatchObject({
      deletedRecord: 409,
      expired: 409,
      bodyMismatch: 422,
    });
  });

  it('la salud pública tiene solo dos estados: 200 y 503', () => {
    expect(contract.health.statuses).toEqual({ ok: 200, unavailable: 503 });
  });

  it('CORS permite la cabecera del contrato', () => {
    const allowed = buildHttpCorsOptions('https://vigilia.example')
      .allowedHeaders as string[];
    expect(allowed).toContain(contract.cors.allowedRequestHeader);
  });

  it('declara exactamente los endpoints que la aceptan', () => {
    expect(contract.endpoints.map((e) => `${e.method} ${e.path}`)).toEqual([
      'POST /visits',
      'POST /vehicles',
    ]);
  });
});
