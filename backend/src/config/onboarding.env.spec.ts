import {
  DEFAULT_FAMILY_MAX_MEMBERS,
  DEFAULT_MAIL_FROM,
  DEFAULT_ACTIVATION_LINK_TTL_HOURS,
  parseFamilyMaxMembers,
  parseMailFrom,
  parseActivationLinkTtlHours,
  validateEnv,
} from './env.validation';

const validKey = Buffer.alloc(32, 7).toString('base64');

function validEnv(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    R2_ENDPOINT: 'https://0123456789abcdef.r2.cloudflarestorage.com',
    R2_BUCKET: 'vigilia-media',
    R2_ACCESS_KEY_ID: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
    R2_SECRET_ACCESS_KEY: 'k9Zq3Lw7Xp2Rt6Yb1Nc5Hd8Jf4Gs0AeUi7Vm3Qx',
    DB_HOST: 'localhost',
    DB_PORT: '5455',
    DB_USER: 'vigilia',
    DB_PASSWORD: 'k3Jf92mQpZ8xLw1Rt5Nb',
    DB_NAME: 'vigilia',
    BETTER_AUTH_SECRET: 'pT7vQ2xLm9Zk4Rj8Wc3Yb6Nd1Hs5Fg0AeUi',
    CAMERAS_ENCRYPTION_KEY: validKey,
    FRONTEND_URL: 'https://app.vigilia.test',
    ...overrides,
  };
}

describe('MAIL_FROM', () => {
  it('es opcional y, sin ella, usa un remitente de desarrollo que no es de terceros', () => {
    expect(() => validateEnv(validEnv())).not.toThrow();
    expect(parseMailFrom(undefined)).toBe(DEFAULT_MAIL_FROM);
    expect(parseMailFrom('  ')).toBe(DEFAULT_MAIL_FROM);
    expect(DEFAULT_MAIL_FROM).not.toMatch(/uptask/i);
  });

  it.each([
    'no-reply@vigilia.cl',
    'Vigilia <no-reply@vigilia.cl>',
    ' Vigilia Condominios <avisos@mail.vigilia.cl> ',
  ])('acepta %p', (value) => {
    expect(() => validateEnv(validEnv({ MAIL_FROM: value }))).not.toThrow();
    expect(parseMailFrom(value)).toBe(value.trim());
  });

  it.each([
    'sin-arroba',
    'Nombre <>',
    'a@b',
    'Vigilia <no-reply@vigilia.cl>, otro@x.cl',
    'Vigilia <no-reply@vigilia.cl>\r\nBcc: espia@x.cl',
    'x@y.cl\nBcc: espia@x.cl',
    `${'a'.repeat(250)}@vigilia.cl`,
  ])('rechaza %p y nombra la variable', (value) => {
    expect(() => validateEnv(validEnv({ MAIL_FROM: value }))).toThrow(
      /MAIL_FROM/,
    );
    expect(() => parseMailFrom(value)).toThrow(/MAIL_FROM/);
  });
});

describe('MAIL_FROM obligatoria en producción', () => {
  it('NODE_ENV=production sin MAIL_FROM falla al arrancar con un mensaje claro', () => {
    expect(() => validateEnv(validEnv({ NODE_ENV: 'production' }))).toThrow(
      /MAIL_FROM: es obligatoria en producción/,
    );
  });

  it('con MAIL_FROM valida en producción', () => {
    expect(() =>
      validateEnv(
        validEnv({
          NODE_ENV: 'production',
          MAIL_FROM: 'Vigilia <no-reply@vigilia.cl>',
        }),
      ),
    ).not.toThrow();
  });

  it('fuera de producción sigue siendo opcional', () => {
    expect(() =>
      validateEnv(validEnv({ NODE_ENV: 'development' })),
    ).not.toThrow();
    expect(() => validateEnv(validEnv({ NODE_ENV: 'test' }))).not.toThrow();
  });
});

describe('ACTIVATION_LINK_TTL_HOURS', () => {
  it('default 168 horas (una semana)', () => {
    expect(DEFAULT_ACTIVATION_LINK_TTL_HOURS).toBe(168);
    expect(parseActivationLinkTtlHours(undefined)).toBe(168);
    expect(parseActivationLinkTtlHours('')).toBe(168);
  });

  it.each(['1', '24', ' 72 ', '168', '336'])('acepta %p', (value) => {
    expect(() =>
      validateEnv(validEnv({ ACTIVATION_LINK_TTL_HOURS: value })),
    ).not.toThrow();
    expect(parseActivationLinkTtlHours(value)).toBe(Number(value.trim()));
  });

  it.each(['0', '337', '-1', '1.5', 'tres', '72h'])(
    'rechaza %p (mínimo 1, máximo 336)',
    (value) => {
      expect(() =>
        validateEnv(validEnv({ ACTIVATION_LINK_TTL_HOURS: value })),
      ).toThrow(
        /ACTIVATION_LINK_TTL_HOURS: debe ser un entero de horas entre 1 y 336/,
      );
      expect(() => parseActivationLinkTtlHours(value)).toThrow(
        /ACTIVATION_LINK_TTL_HOURS/,
      );
    },
  );

  it('la variable anterior PASSWORD_LINK_TTL_HOURS ya no existe (se ignora)', () => {
    expect(() =>
      validateEnv(validEnv({ PASSWORD_LINK_TTL_HOURS: '999' })),
    ).not.toThrow();
  });
});

describe('FAMILY_MAX_MEMBERS', () => {
  it('default 10', () => {
    expect(DEFAULT_FAMILY_MAX_MEMBERS).toBe(10);
    expect(parseFamilyMaxMembers(undefined)).toBe(10);
  });

  it.each(['1', '10', '100'])('acepta %p', (value) => {
    expect(() =>
      validateEnv(validEnv({ FAMILY_MAX_MEMBERS: value })),
    ).not.toThrow();
    expect(parseFamilyMaxMembers(value)).toBe(Number(value));
  });

  it.each(['0', '101', '-3', '2.5', 'diez'])('rechaza %p', (value) => {
    expect(() => validateEnv(validEnv({ FAMILY_MAX_MEMBERS: value }))).toThrow(
      /FAMILY_MAX_MEMBERS/,
    );
  });
});
