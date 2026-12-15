import { ConfigService } from '@nestjs/config';
import { createHmac, hkdfSync } from 'node:crypto';
import {
  VISITOR_SESSION_KEY_LABEL,
  VISITOR_SESSION_TTL_MS,
  VisitorSessionTokens,
} from './visitor-session-tokens';

describe('VisitorSessionTokens', () => {
  const SECRET = 'a-better-auth-secret-with-more-than-32-chars';
  const ORG = '11111111-1111-4111-8111-111111111111';
  const ACCESS_TOKEN = 'AbCdEfGhIjKlMnOpQrStUv';
  const NOW = 1_800_000_000_000;

  function makeTokens(secret = SECRET): VisitorSessionTokens {
    return new VisitorSessionTokens(
      new ConfigService({ BETTER_AUTH_SECRET: secret }),
    );
  }

  function issue(tokens: VisitorSessionTokens, now = NOW) {
    return tokens.issue(
      { hubId: `vk-${ORG}`, organizationId: ORG, accessToken: ACCESS_TOKEN },
      now,
    );
  }

  /** Reemplaza el payload conservando el resto (firma incluida). */
  function withPayload(token: string, edit: (claims: object) => object) {
    const [prefix, payload, signature] = token.split('.');
    const claims = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8'),
    ) as object;
    const edited = Buffer.from(JSON.stringify(edit(claims))).toString(
      'base64url',
    );
    return `${prefix}.${edited}.${signature}`;
  }

  /** Firma un payload arbitrario con la MISMA clave derivada (como lo haría el servidor). */
  function signedWith(secret: string, claims: object): string {
    const key = Buffer.from(
      hkdfSync('sha256', secret, '', VISITOR_SESSION_KEY_LABEL, 32),
    );
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const input = `vt1.${payload}`;
    const signature = createHmac('sha256', key)
      .update(`token\0${input}`)
      .digest()
      .toString('base64url');
    return `${input}.${signature}`;
  }

  it('emite un token que se verifica con los claims mínimos', () => {
    const tokens = makeTokens();
    const issued = issue(tokens);

    const claims = tokens.verify(issued.token, NOW + 1_000);

    expect(claims).toEqual({
      v: 1,
      hubId: `vk-${ORG}`,
      organizationId: ORG,
      visitorId: issued.visitorId,
      tokenFingerprint: tokens.fingerprintOf(ACCESS_TOKEN),
      exp: Math.floor((NOW + VISITOR_SESSION_TTL_MS) / 1000),
    });
    expect(issued.expiresAt.getTime()).toBe(
      Math.floor((NOW + VISITOR_SESSION_TTL_MS) / 1000) * 1000,
    );
  });

  it('el token no contiene el publicAccessToken en claro', () => {
    const { token } = issue(makeTokens());
    const decoded = Buffer.from(token.split('.')[1], 'base64url').toString();

    expect(token).not.toContain(ACCESS_TOKEN);
    expect(decoded).not.toContain(ACCESS_TOKEN);
  });

  it('cada sesión recibe un visitorId aleatorio distinto', () => {
    const tokens = makeTokens();
    expect(issue(tokens).visitorId).not.toBe(issue(tokens).visitorId);
  });

  it('vigencia de 20 minutos: vence exactamente al cumplirse', () => {
    const tokens = makeTokens();
    const { token } = issue(tokens);

    expect(
      tokens.verify(token, NOW + VISITOR_SESSION_TTL_MS - 2_000),
    ).not.toBeNull();
    expect(tokens.verify(token, NOW + VISITOR_SESSION_TTL_MS)).toBeNull();
    expect(
      tokens.verify(token, NOW + VISITOR_SESSION_TTL_MS + 60_000),
    ).toBeNull();
  });

  it('firma inválida (un carácter cambiado) -> null', () => {
    const tokens = makeTokens();
    const { token } = issue(tokens);
    // First signature character: all of its 6 bits are significant (the last
    // one carries padding bits, so swapping it can decode to the same bytes).
    const at = token.lastIndexOf('.') + 1;
    const swapped = token[at] === 'A' ? 'B' : 'A';

    expect(
      tokens.verify(
        `${token.slice(0, at)}${swapped}${token.slice(at + 1)}`,
        NOW,
      ),
    ).toBeNull();
  });

  it('payload manipulado (otro condominio / otro hub) con la firma original -> null', () => {
    const tokens = makeTokens();
    const { token } = issue(tokens);

    expect(
      tokens.verify(
        withPayload(token, (c) => ({
          ...c,
          organizationId: '22222222-2222-4222-8222-222222222222',
        })),
        NOW,
      ),
    ).toBeNull();
    expect(
      tokens.verify(
        withPayload(token, (c) => ({ ...c, hubId: 'otro' })),
        NOW,
      ),
    ).toBeNull();
  });

  it('exp extendido a mano con la firma original -> null', () => {
    const tokens = makeTokens();
    const { token } = issue(tokens);

    expect(
      tokens.verify(
        withPayload(token, (c) => ({ ...c, exp: 9_999_999_999 })),
        NOW,
      ),
    ).toBeNull();
  });

  it('firmado con otro secreto -> null (rotar BETTER_AUTH_SECRET corta las sesiones)', () => {
    const { token } = issue(
      makeTokens('otro-secreto-distinto-con-mas-de-32-caracteres'),
    );

    expect(makeTokens().verify(token, NOW)).toBeNull();
  });

  it('un token válido por forma y firma pero con exp lejano (más de TTL + margen) -> null', () => {
    const exp = Math.floor(NOW / 1000) + 3 * 3600;
    const token = signedWith(SECRET, {
      v: 1,
      hubId: 'vk-1',
      organizationId: ORG,
      visitorId: 'AAAAAAAAAAAAAAAAAAAAAA',
      tokenFingerprint: 'BBBBBBBBBBBBBBBBBBBBBB',
      exp,
    });

    expect(makeTokens().verify(token, NOW)).toBeNull();
  });

  it.each([
    ['vacío', ''],
    ['sin puntos', 'abc'],
    ['dos partes', 'vt1.abc'],
    ['cuatro partes', 'vt1.a.b.c'],
    ['prefijo desconocido', 'vt2.abc.def'],
    ['caracteres fuera de base64url', 'vt1.a b.c d'],
    ['muy largo', `vt1.${'a'.repeat(2_000)}.x`],
  ])('forma inválida (%s) -> null sin lanzar', (_label, token) => {
    expect(makeTokens().verify(token, NOW)).toBeNull();
  });

  it('claims con tipos incorrectos (firmados correctamente) -> null', () => {
    const base = {
      v: 1,
      hubId: 'vk-1',
      organizationId: ORG,
      visitorId: 'AAAAAAAAAAAAAAAAAAAAAA',
      tokenFingerprint: 'BBBBBBBBBBBBBBBBBBBBBB',
      exp: Math.floor(NOW / 1000) + 600,
    };
    const tokens = makeTokens();

    expect(tokens.verify(signedWith(SECRET, base), NOW)).not.toBeNull();
    for (const bad of [
      { ...base, v: 2 },
      { ...base, hubId: 'con espacios' },
      { ...base, organizationId: 'no-uuid' },
      { ...base, visitorId: 'corto' },
      { ...base, tokenFingerprint: 7 },
      { ...base, exp: '123' },
      { ...base, exp: 1.5 },
    ]) {
      expect(tokens.verify(signedWith(SECRET, bad), NOW)).toBeNull();
    }
    expect(tokens.verify(signedWith(SECRET, [1, 2, 3]), NOW)).toBeNull();
  });

  it('la huella cambia al rotar el token y no revela el token', () => {
    const tokens = makeTokens();
    const a = tokens.fingerprintOf(ACCESS_TOKEN);
    const b = tokens.fingerprintOf('ZzYyXxWwVvUuTtSsRrQqPp');

    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(a).not.toContain(ACCESS_TOKEN);
  });

  it('la clave se DERIVA con HKDF y la etiqueta fija (no es el secreto crudo)', () => {
    const token = issue(makeTokens()).token;
    const [, payload, signature] = token.split('.');
    const rawKeySignature = createHmac('sha256', SECRET)
      .update(`token\0vt1.${payload}`)
      .digest()
      .toString('base64url');

    expect(signature).not.toBe(rawKeySignature);
    expect(VISITOR_SESSION_KEY_LABEL).toBe('vigilia.visitor-session.v1');
  });

  describe('renovación: issue con el visitorId de un token ya verificado', () => {
    const PARAMS = {
      hubId: `vk-11111111-1111-4111-8111-111111111111`,
      organizationId: '11111111-1111-4111-8111-111111111111',
      accessToken: ACCESS_TOKEN,
    };

    it('conserva el visitorId y el token nuevo verifica con vencimiento renovado', () => {
      const tokens = makeTokens();
      const first = tokens.issue(PARAMS, NOW);

      const renewed = tokens.issue(
        { ...PARAMS, visitorId: first.visitorId },
        NOW + 60_000,
      );

      expect(renewed.visitorId).toBe(first.visitorId);
      expect(renewed.token).not.toBe(first.token);
      expect(renewed.expiresAt.getTime()).toBeGreaterThan(
        first.expiresAt.getTime(),
      );
      expect(tokens.verify(renewed.token, NOW + 60_000)?.visitorId).toBe(
        first.visitorId,
      );
    });

    it.each([
      '',
      'corto',
      'a'.repeat(23),
      'con espacios  aaaaaaaaaa',
      '../../etc/passwd',
    ])(
      'un visitorId con formato inválido (%j) se descarta: genera uno aleatorio',
      (visitorId) => {
        const tokens = makeTokens();

        const issued = tokens.issue({ ...PARAMS, visitorId }, NOW);

        expect(issued.visitorId).not.toBe(visitorId);
        expect(issued.visitorId).toMatch(/^[A-Za-z0-9_-]{22}$/);
        expect(tokens.verify(issued.token, NOW)).not.toBeNull();
      },
    );
  });

  it('sin BETTER_AUTH_SECRET falla al construir (no firma con una clave vacía)', () => {
    expect(() => new VisitorSessionTokens(new ConfigService({}))).toThrow(
      /BETTER_AUTH_SECRET/,
    );
  });
});
