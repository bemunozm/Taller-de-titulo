import { Logger } from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  FEEDBACK_EMAIL_TO_INVALID_WARNING,
  isPlainMailAddress,
  parseFeedbackEmailTo,
  validateEnv,
} from './env.validation';

/**
 * `FEEDBACK_EMAIL_TO` (contracts/feedback.json): opcional y TOLERANTE. Vacía o
 * inválida apaga la función; NUNCA tumba el arranque (una variable obligatoria
 * faltante ya tumbó producción).
 */
describe('FEEDBACK_EMAIL_TO', () => {
  function validEnv(
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      DB_HOST: 'localhost',
      DB_PORT: '5455',
      DB_USER: 'vigilia',
      DB_PASSWORD: 'k3Jf92mQpZ8xLw1Rt5Nb',
      DB_NAME: 'vigilia',
      BETTER_AUTH_SECRET: 'pT7vQ2xLm9Zk4Rj8Wc3Yb6Nd1Hs5Fg0AeUi',
      CAMERAS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
      FRONTEND_URL: 'https://app.vigilia.test',
      R2_ENDPOINT: 'https://0123456789abcdef.r2.cloudflarestorage.com',
      R2_BUCKET: 'vigilia-media',
      R2_ACCESS_KEY_ID: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
      R2_SECRET_ACCESS_KEY: 'k9Zq3Lw7Xp2Rt6Yb1Nc5Hd8Jf4Gs0AeUi7Vm3Qx',
      ...overrides,
    };
  }

  it.each([
    ['ausente', undefined],
    ['vacía', ''],
    ['solo espacios', '   '],
    ['válida', 'equipo@vigilia.example'],
    ['inválida', 'esto no es un correo'],
    ['con nombre', 'Equipo <equipo@vigilia.example>'],
  ])('%s: el arranque NO falla', (_name, value) => {
    expect(() =>
      validateEnv(
        validEnv(value === undefined ? {} : { FEEDBACK_EMAIL_TO: value }),
      ),
    ).not.toThrow();
  });

  describe('parseFeedbackEmailTo', () => {
    it('una dirección válida (con espacios alrededor) se devuelve recortada', () => {
      expect(parseFeedbackEmailTo('  equipo@vigilia.example ')).toBe(
        'equipo@vigilia.example',
      );
    });

    it.each([
      undefined,
      '',
      '   ',
      'sin-arroba',
      'a@b',
      'Equipo <equipo@vigilia.example>',
      'a@vigilia.example,b@vigilia.example',
      'a@vigilia.example\r\nBcc: x@y.cl',
      `${'a'.repeat(250)}@vigilia.example`,
    ])('%j -> null (función apagada)', (value) => {
      expect(parseFeedbackEmailTo(value)).toBeNull();
    });
  });

  it('un valor de 600 caracteres arranca y deja la función apagada', () => {
    const long = `${'a'.repeat(590)}@vigilia.example`;
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();

    try {
      expect(() =>
        validateEnv(validEnv({ FEEDBACK_EMAIL_TO: long })),
      ).not.toThrow();

      expect(parseFeedbackEmailTo(long)).toBeNull();
      expect(warn).toHaveBeenCalledWith(FEEDBACK_EMAIL_TO_INVALID_WARNING);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('aaaa');
    } finally {
      warn.mockRestore();
    }
  });

  it('avisa una vez (sin el valor) solo si hay texto inválido; vacía o válida no avisan', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const warned = (value: string | undefined): number => {
      warn.mockClear();
      validateEnv(
        validEnv(value === undefined ? {} : { FEEDBACK_EMAIL_TO: value }),
      );
      return warn.mock.calls.filter(
        ([message]) => message === FEEDBACK_EMAIL_TO_INVALID_WARNING,
      ).length;
    };

    try {
      expect(warned('esto no es un correo')).toBe(1);
      expect(warn.mock.calls.flat().join(' ')).not.toContain('esto no es');
      expect(warned(undefined)).toBe(0);
      expect(warned('   ')).toBe(0);
      expect(warned('equipo@vigilia.example')).toBe(0);
    } finally {
      warn.mockRestore();
    }
  });

  it.each([
    'a\u0000@c.cl',
    'a@b.c\u0085',
    'a@b\u2028.cl',
    'a@b\u2029.cl',
    'a\u0007@c.cl',
  ])(
    'isPlainMailAddress rechaza caracteres de control y separadores de línea: %j',
    (value) => {
      expect(isPlainMailAddress(value)).toBe(false);
      expect(parseFeedbackEmailTo(value)).toBeNull();
    },
  );

  it('isPlainMailAddress rechaza saltos de línea, espacios y nombres', () => {
    expect(isPlainMailAddress('a@b.cl')).toBe(true);
    expect(isPlainMailAddress('a@b.cl\n')).toBe(false);
    expect(isPlainMailAddress('a b@c.cl')).toBe(false);
    expect(isPlainMailAddress('A <a@b.cl>')).toBe(false);
  });

  it('está declarada (sin valor por defecto) en backend/.env.example, deploy/.env.example y el compose de producción', () => {
    const root = join(__dirname, '..', '..', '..');
    const backendExample = readFileSync(
      join(root, 'backend', '.env.example'),
      'utf8',
    );
    const deployExample = readFileSync(
      join(root, 'deploy', '.env.example'),
      'utf8',
    );
    const compose = readFileSync(
      join(root, 'deploy', 'docker-compose.prod.yml'),
      'utf8',
    );

    expect(backendExample).toMatch(/^# FEEDBACK_EMAIL_TO=$/m);
    expect(deployExample).toMatch(/^FEEDBACK_EMAIL_TO=$/m);
    // Opcional: valor por defecto vacío, nunca `:?` (obligatoria).
    expect(compose).toContain('FEEDBACK_EMAIL_TO: ${FEEDBACK_EMAIL_TO:-}');
  });
});
