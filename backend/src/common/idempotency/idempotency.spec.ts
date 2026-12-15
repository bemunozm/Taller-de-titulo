import {
  BadRequestException,
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  assertReplayNotExpired,
  assertSameBody,
  hashIdempotentBody,
  IDEMPOTENT_BODY_MISMATCH_MESSAGE,
  IDEMPOTENT_REPLAY_WINDOW_MS,
  IDEMPOTENT_REQUEST_EXPIRED_MESSAGE,
  INVALID_IDEMPOTENCY_KEY_MESSAGE,
  parseIdempotencyKey,
  skipAuditOnReplay,
} from './idempotency';

const KEY = '3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6b';

describe('parseIdempotencyKey', () => {
  it('sin cabecera -> null (comportamiento de siempre)', () => {
    expect(parseIdempotencyKey(undefined)).toBeNull();
  });

  it('un UUID válido se devuelve en minúsculas y sin espacios', () => {
    expect(parseIdempotencyKey(KEY)).toBe(KEY);
    expect(parseIdempotencyKey(` ${KEY.toUpperCase()} `)).toBe(KEY);
  });

  it.each([
    ['vacía', ''],
    ['espacios', '   '],
    ['no es un UUID', 'abc'],
    ['UUID con un carácter de más', `${KEY}0`],
    ['dos claves juntas', `${KEY}, ${KEY}`],
    ['con salto de línea', `${KEY}\n`.replace('\n', 'x')],
    ['no es texto', ['a']],
    ['número', 1],
  ])('%s -> 400 con el mensaje en español', (_label, raw) => {
    expect(() => parseIdempotencyKey(raw)).toThrow(BadRequestException);
    expect(() => parseIdempotencyKey(raw)).toThrow(
      INVALID_IDEMPOTENCY_KEY_MESSAGE,
    );
  });

  it('el mensaje es exactamente el del contrato', () => {
    expect(INVALID_IDEMPOTENCY_KEY_MESSAGE).toBe(
      'La clave de idempotencia no es válida.',
    );
  });
});

describe('skipAuditOnReplay', () => {
  it('una repetición pide no auditar', () => {
    const request: { auditSkip?: boolean } = {};
    skipAuditOnReplay(request, { entity: {}, replayed: true });
    expect(request.auditSkip).toBe(true);
  });

  it('una creación nueva se audita', () => {
    const request: { auditSkip?: boolean } = {};
    skipAuditOnReplay(request, { entity: {}, replayed: false });
    expect(request.auditSkip).toBeUndefined();
  });
});

describe('hashIdempotentBody', () => {
  it('SHA-256 en hexadecimal de 64 caracteres', () => {
    expect(hashIdempotentBody({ a: 1 })).toMatch(/^[0-9a-f]{64}$/);
  });

  it('no depende del orden de las claves, ni en objetos anidados', () => {
    expect(
      hashIdempotentBody({ a: 1, b: { c: 2, d: [1, { y: 1, x: 2 }] } }),
    ).toBe(hashIdempotentBody({ b: { d: [1, { x: 2, y: 1 }], c: 2 }, a: 1 }));
  });

  it('los campos indefinidos no cuentan; los nulos sí', () => {
    expect(hashIdempotentBody({ a: 1, b: undefined })).toBe(
      hashIdempotentBody({ a: 1 }),
    );
    expect(hashIdempotentBody({ a: 1, b: null })).not.toBe(
      hashIdempotentBody({ a: 1 }),
    );
  });

  it('el orden de un arreglo sí importa y un valor distinto cambia la huella', () => {
    expect(hashIdempotentBody({ a: [1, 2] })).not.toBe(
      hashIdempotentBody({ a: [2, 1] }),
    );
    expect(hashIdempotentBody({ a: 'x' })).not.toBe(
      hashIdempotentBody({ a: 'y' }),
    );
  });

  it('una instancia de clase (el DTO transformado) y un objeto plano con lo mismo coinciden', () => {
    class Dto {
      plate = 'ABCD12';
      brand?: string;
    }
    expect(hashIdempotentBody(new Dto())).toBe(
      hashIdempotentBody({ plate: 'ABCD12' }),
    );
  });

  it('las fechas se normalizan a ISO', () => {
    const date = new Date('2026-12-01T10:00:00.000Z');
    expect(hashIdempotentBody({ at: date })).toBe(
      hashIdempotentBody({ at: date.toISOString() }),
    );
  });
});

describe('assertReplayNotExpired', () => {
  const createdAt = new Date('2026-12-01T10:00:00.000Z');

  it('la ventana es de 24 horas', () => {
    expect(IDEMPOTENT_REPLAY_WINDOW_MS).toBe(24 * 60 * 60 * 1000);
  });

  it('dentro de la ventana, y justo en el límite, no lanza', () => {
    expect(() =>
      assertReplayNotExpired(createdAt, createdAt.getTime() + 1_000),
    ).not.toThrow();
    expect(() =>
      assertReplayNotExpired(
        createdAt,
        createdAt.getTime() + IDEMPOTENT_REPLAY_WINDOW_MS,
      ),
    ).not.toThrow();
  });

  it('un milisegundo después: 409 con el mensaje del contrato', () => {
    const attempt = () =>
      assertReplayNotExpired(
        createdAt,
        createdAt.getTime() + IDEMPOTENT_REPLAY_WINDOW_MS + 1,
      );

    expect(attempt).toThrow(ConflictException);
    expect(attempt).toThrow(IDEMPOTENT_REQUEST_EXPIRED_MESSAGE);
  });
});

describe('assertSameBody', () => {
  it('misma huella: no lanza', () => {
    expect(() => assertSameBody('a'.repeat(64), 'a'.repeat(64))).not.toThrow();
  });

  it('otra huella: 422 con el mensaje del contrato', () => {
    const attempt = () => assertSameBody('a'.repeat(64), 'b'.repeat(64));

    expect(attempt).toThrow(UnprocessableEntityException);
    expect(attempt).toThrow(IDEMPOTENT_BODY_MISMATCH_MESSAGE);
  });

  it('sin huella guardada no hay con qué comparar: no lanza', () => {
    expect(() => assertSameBody(null, 'b'.repeat(64))).not.toThrow();
    expect(() => assertSameBody(undefined, 'b'.repeat(64))).not.toThrow();
  });
});
