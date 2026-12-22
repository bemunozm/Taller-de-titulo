import { readFileSync } from 'fs';
import { join } from 'path';
import {
  DEFAULT_LPR_CROSSING_MATCH_AFTER_SECONDS,
  DEFAULT_LPR_CROSSING_MATCH_BEFORE_SECONDS,
  DEFAULT_LPR_PASSAGE_WINDOW_SECONDS,
  DEFAULT_OPENAI_API_BASE_URL,
  DEFAULT_VISIT_APPROVAL_TTL_MINUTES,
  DEFAULT_VISIT_CONCIERGE_VALIDITY_HOURS,
  DEFAULT_VISIT_EXIT_COOLDOWN_MINUTES,
  isPlaceholderValue,
  LOG_LEVEL_VALUES,
  normalizeIp,
  parseBooleanFlag,
  parseGateSafetyMaxHoldMs,
  parseGateSafetyOnNoSignal,
  parseGateSafetyStaleMs,
  hhmmToMinutes,
  parseLprCrossingMatchAfterSeconds,
  parseLprCrossingMatchBeforeSeconds,
  parseMetricsDaytimeBand,
  parseLprPassageFuzzySeconds,
  parseLprPassageOrphanSeconds,
  parseLprPassageReverseMinSeconds,
  parseAiVisionDailyCap,
  parseAiVisionRatePerMinute,
  parseLprPassageWindowSeconds,
  parseOpenAiApiBaseUrl,
  parseOpenAiLiveConfig,
  parseRetentionDays,
  parseMediamtxAuthAllowedIps,
  parseTrustProxy,
  parseVisitActiveGraceHours,
  parseVisitApprovalTtlMinutes,
  parseVisitConciergeValidityHours,
  parseVisitExitCooldownMinutes,
  RETENTION_PERIODS,
  type RetentionPeriodName,
  validateEnv,
} from './env.validation';
import { LOG_LEVEL_THRESHOLDS } from '../common/logging/log-levels';

const validKey = Buffer.alloc(32, 7).toString('base64');
const STRONG_WORKER_SECRET = 'Wm7Qz2Lp9Xv4Rt8Ks1Nc6Hd3Jf5Gb0YaUe';

const R2_ENV = {
  R2_ENDPOINT: 'https://0123456789abcdef.r2.cloudflarestorage.com',
  R2_BUCKET: 'vigilia-media',
  R2_ACCESS_KEY_ID: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
  R2_SECRET_ACCESS_KEY: 'k9Zq3Lw7Xp2Rt6Yb1Nc5Hd8Jf4Gs0AeUi7Vm3Qx',
};

/** R2 es obligatoria en producción y con URLs https: el env válido la trae. */
function validEnv(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ...R2_ENV,
    // Remitente: obligatorio en producción.
    MAIL_FROM: 'Vigilia <no-reply@vigilia.test>',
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

function without(key: string): Record<string, unknown> {
  const env = validEnv();
  delete env[key];
  return env;
}

describe('validateEnv', () => {
  it('acepta una configuración válida y devuelve la config original', () => {
    const env = validEnv({
      TRUST_PROXY: '1',
      DB_SYNCHRONIZE: 'false',
      NODE_ENV: 'production',
    });
    expect(validateEnv(env)).toBe(env);
  });

  it.each([
    'DB_HOST',
    'DB_PORT',
    'DB_USER',
    'DB_PASSWORD',
    'DB_NAME',
    'BETTER_AUTH_SECRET',
    'CAMERAS_ENCRYPTION_KEY',
    'FRONTEND_URL',
  ])('rechaza si falta %s y nombra la variable', (key) => {
    expect(() => validateEnv(without(key))).toThrow(key);
  });

  it('rechaza BETTER_AUTH_SECRET de menos de 32 caracteres', () => {
    expect(() =>
      validateEnv(validEnv({ BETTER_AUTH_SECRET: 'corto-pero-real-123' })),
    ).toThrow(/32 caracteres/);
  });

  it('rechaza CAMERAS_ENCRYPTION_KEY que no es base64 de 32 bytes', () => {
    expect(() =>
      validateEnv(
        validEnv({
          CAMERAS_ENCRYPTION_KEY: Buffer.alloc(16, 1).toString('base64'),
        }),
      ),
    ).toThrow(/32 bytes/);
    expect(() =>
      validateEnv(validEnv({ CAMERAS_ENCRYPTION_KEY: 'no es base64 !!!' })),
    ).toThrow(/32 bytes/);
  });

  it('rechaza FRONTEND_URL que no es una URL http(s)', () => {
    expect(() =>
      validateEnv(validEnv({ FRONTEND_URL: 'localhost:5173' })),
    ).toThrow(/FRONTEND_URL/);
  });

  it('rechaza TRUST_PROXY y DB_SYNCHRONIZE con formato inválido', () => {
    expect(() => validateEnv(validEnv({ TRUST_PROXY: 'muchos' }))).toThrow(
      /TRUST_PROXY/,
    );
    expect(() => validateEnv(validEnv({ DB_SYNCHRONIZE: 'yes' }))).toThrow(
      /DB_SYNCHRONIZE/,
    );
  });

  it('rechaza placeholders sin imprimir el valor', () => {
    const placeholder = 'your_database_password';
    let message = '';
    try {
      validateEnv(validEnv({ DB_PASSWORD: placeholder }));
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('DB_PASSWORD');
    expect(message).toContain('placeholder');
    expect(message).not.toContain(placeholder);
  });

  it('rechaza todos los secretos de ejemplo de backend/.env.example', () => {
    const example = readFileSync(
      join(__dirname, '..', '..', '.env.example'),
      'utf8',
    );
    const values = new Map<string, string>();
    for (const line of example.split(/\r?\n/)) {
      const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
      if (match) values.set(match[1], match[2]);
    }
    for (const key of [
      'DB_PASSWORD',
      'BETTER_AUTH_SECRET',
      'CAMERAS_ENCRYPTION_KEY',
      'WORKER_MANAGER_SECRET',
      'MEDIAMTX_AUTH_SECRET',
    ]) {
      const value = values.get(key);
      expect(value).toBeTruthy();
      expect(() =>
        validateEnv(
          validEnv({
            WORKER_MANAGER_URL: 'http://localhost:8000',
            WORKER_MANAGER_SECRET: STRONG_WORKER_SECRET,
            [key]: value,
          }),
        ),
      ).toThrow(key);
    }
  });

  it('rechaza un NODE_ENV fuera de development/test/production', () => {
    expect(() => validateEnv(validEnv({ NODE_ENV: 'staging' }))).toThrow(
      /NODE_ENV/,
    );
  });

  it.each(['0', '70000', 'abc', '-1', '54.5'])('rechaza DB_PORT=%s', (port) => {
    expect(() => validateEnv(validEnv({ DB_PORT: port }))).toThrow(/DB_PORT/);
  });

  it.each(['DB_PASSWORD', 'BETTER_AUTH_SECRET', 'CAMERAS_ENCRYPTION_KEY'])(
    'rechaza %s compuesto solo de espacios',
    (key) => {
      expect(() => validateEnv(validEnv({ [key]: ' '.repeat(44) }))).toThrow(
        new RegExp(`${key}: es obligatoria`),
      );
    },
  );

  it.each(['no-es-una-url', 'ftp://auth.vigilia.test', '//sin-protocolo'])(
    'rechaza BETTER_AUTH_URL=%s',
    (url) => {
      expect(() => validateEnv(validEnv({ BETTER_AUTH_URL: url }))).toThrow(
        /BETTER_AUTH_URL/,
      );
    },
  );

  it('no filtra el valor de BETTER_AUTH_SECRET ni de CAMERAS_ENCRYPTION_KEY', () => {
    const shortSecret = 'SecretoCortoQueNoDebeVerse';
    const badKey = Buffer.from('clave-de-16-bytes').toString('base64');
    const message = captureError(() =>
      validateEnv(
        validEnv({
          BETTER_AUTH_SECRET: shortSecret,
          CAMERAS_ENCRYPTION_KEY: badKey,
        }),
      ),
    );
    expect(message).toContain('BETTER_AUTH_SECRET');
    expect(message).toContain('CAMERAS_ENCRYPTION_KEY');
    expect(message).not.toContain(shortSecret);
    expect(message).not.toContain(badKey);
  });

  it('no filtra secretos válidos cuando falla otra variable', () => {
    const env = validEnv({ DB_HOST: '' });
    const message = captureError(() => validateEnv(env));
    expect(message).toContain('DB_HOST');
    for (const key of [
      'DB_PASSWORD',
      'BETTER_AUTH_SECRET',
      'CAMERAS_ENCRYPTION_KEY',
    ]) {
      expect(message).not.toContain(env[key] as string);
    }
  });

  it('reporta todos los errores en un solo mensaje', () => {
    const env = validEnv({
      DB_PORT: 'abc',
      BETTER_AUTH_SECRET: 'corto-pero-real-123',
      FRONTEND_URL: 'localhost:5173',
    });
    delete env.DB_HOST;
    const message = captureError(() => validateEnv(env));
    for (const key of [
      'DB_HOST',
      'DB_PORT',
      'BETTER_AUTH_SECRET',
      'FRONTEND_URL',
    ]) {
      expect(message).toContain(`- ${key}:`);
    }
    expect(
      message.split('\n').filter((l) => l.startsWith('  - ')),
    ).toHaveLength(4);
  });

  describe('WORKER_MANAGER_SECRET', () => {
    it('es opcional si no hay WORKER_MANAGER_URL', () => {
      expect(() => validateEnv(validEnv())).not.toThrow();
      expect(() =>
        validateEnv(validEnv({ WORKER_MANAGER_URL: '  ' })),
      ).not.toThrow();
    });

    it('acepta un secreto real de 32+ caracteres junto a la URL', () => {
      expect(() =>
        validateEnv(
          validEnv({
            WORKER_MANAGER_URL: 'http://localhost:8000',
            WORKER_MANAGER_SECRET: STRONG_WORKER_SECRET,
          }),
        ),
      ).not.toThrow();
    });

    it.each([
      ['ausente', undefined],
      ['vacío', ''],
      ['solo espacios', '      '],
    ])('es obligatorio con WORKER_MANAGER_URL (%s)', (_label, secret) => {
      const env = validEnv({ WORKER_MANAGER_URL: 'http://localhost:8000' });
      if (secret !== undefined) env.WORKER_MANAGER_SECRET = secret;
      expect(() => validateEnv(env)).toThrow(
        /WORKER_MANAGER_SECRET: es obligatoria cuando WORKER_MANAGER_URL/,
      );
    });

    it('rechaza un secreto de menos de 32 caracteres sin imprimirlo', () => {
      const weak = 'secreto-del-manager-123';
      const message = captureError(() =>
        validateEnv(
          validEnv({
            WORKER_MANAGER_URL: 'http://localhost:8000',
            WORKER_MANAGER_SECRET: weak,
          }),
        ),
      );
      expect(message).toMatch(/WORKER_MANAGER_SECRET: .*32 caracteres/);
      expect(message).not.toContain(weak);
    });

    it.each([
      'change-me-to-a-secure-random-value',
      'change-me-generate-with-openssl-rand-base64-32',
      'your_worker_manager_secret_of_32_chars_min',
    ])('rechaza el placeholder %s', (placeholder) => {
      expect(() =>
        validateEnv(validEnv({ WORKER_MANAGER_SECRET: placeholder })),
      ).toThrow(/WORKER_MANAGER_SECRET: .*placeholder/);
    });
  });
});

/**
 * Fase 4 · P6.M (D14): secreto con el que el forward WHEP se autentica ante
 * MediaMTX (`authMethod: http`). Obligatorio si el backend usa MediaMTX.
 */
describe('MEDIAMTX_AUTH_SECRET (Fase 4 · P6.M)', () => {
  const STRONG_MEDIAMTX_SECRET = 'Hq4Vt8Zm2Lc7Rx1Nw5Kp9Bd3Fs6Gy0JaTe';

  it('es opcional si el backend no usa MediaMTX (sin URL ni registro)', () => {
    expect(() => validateEnv(validEnv())).not.toThrow();
    expect(() =>
      validateEnv(
        validEnv({ CAMERAS_REGISTER_IN_MEDIAMTX: 'false', MEDIAMTX_URL: ' ' }),
      ),
    ).not.toThrow();
  });

  it.each([
    ['MEDIAMTX_URL definida', { MEDIAMTX_URL: 'http://127.0.0.1:8889' }],
    [
      'CAMERAS_REGISTER_IN_MEDIAMTX=true',
      { CAMERAS_REGISTER_IN_MEDIAMTX: 'true' },
    ],
    [
      'CAMERAS_REGISTER_IN_MEDIAMTX=TRUE',
      { CAMERAS_REGISTER_IN_MEDIAMTX: 'TRUE' },
    ],
  ])('es obligatoria con %s', (_label, overrides) => {
    expect(() => validateEnv(validEnv(overrides))).toThrow(
      /MEDIAMTX_AUTH_SECRET: es obligatoria cuando MEDIAMTX_URL está definida o CAMERAS_REGISTER_IN_MEDIAMTX=true/,
    );
    expect(() =>
      validateEnv(validEnv({ ...overrides, MEDIAMTX_AUTH_SECRET: '   ' })),
    ).toThrow(/MEDIAMTX_AUTH_SECRET: es obligatoria/);
  });

  it('acepta un secreto real de 32+ caracteres', () => {
    expect(() =>
      validateEnv(
        validEnv({
          MEDIAMTX_URL: 'http://127.0.0.1:8889',
          CAMERAS_REGISTER_IN_MEDIAMTX: 'true',
          MEDIAMTX_AUTH_SECRET: STRONG_MEDIAMTX_SECRET,
        }),
      ),
    ).not.toThrow();
  });

  it('rechaza un secreto corto sin imprimir su valor', () => {
    const weak = 'corto-pero-real-123';
    const message = captureError(() =>
      validateEnv(
        validEnv({
          MEDIAMTX_URL: 'http://127.0.0.1:8889',
          MEDIAMTX_AUTH_SECRET: weak,
        }),
      ),
    );
    expect(message).toMatch(/MEDIAMTX_AUTH_SECRET: .*32 caracteres/);
    expect(message).not.toContain(weak);
  });

  it.each([
    'change-me-generate-with-openssl-rand-base64-32',
    'your_mediamtx_auth_secret_of_32_chars_min',
    '<secreto-compartido-con-mediamtx-de-32>',
  ])('rechaza el placeholder %s (aunque no se use MediaMTX)', (placeholder) => {
    expect(() =>
      validateEnv(validEnv({ MEDIAMTX_AUTH_SECRET: placeholder })),
    ).toThrow(/MEDIAMTX_AUTH_SECRET: .*placeholder/);
  });

  it('MEDIAMTX_URL debe ser una URL http(s)', () => {
    expect(() =>
      validateEnv(
        validEnv({
          MEDIAMTX_URL: 'mediamtx:8889',
          MEDIAMTX_AUTH_SECRET: STRONG_MEDIAMTX_SECRET,
        }),
      ),
    ).toThrow(/MEDIAMTX_URL: MEDIAMTX_URL debe ser una URL http\(s\) válida/);
  });
});

/**
 * Fase 4 · P6.M (corrección cyber): IPs desde las que MediaMTX llama al
 * endpoint interno de auth.
 */
describe('MEDIAMTX_AUTH_ALLOWED_IPS', () => {
  it('opcional; acepta IPv4/IPv6 separadas por coma', () => {
    expect(() => validateEnv(validEnv())).not.toThrow();
    expect(() =>
      validateEnv(
        validEnv({ MEDIAMTX_AUTH_ALLOWED_IPS: '127.0.0.1, ::1,10.0.0.6' }),
      ),
    ).not.toThrow();
  });

  it.each(['10.0.0.0/24', 'mediamtx.local', '127.0.0.1;10.0.0.5', ' , '])(
    'rechaza %p',
    (value) => {
      expect(() =>
        validateEnv(validEnv({ MEDIAMTX_AUTH_ALLOWED_IPS: value })),
      ).toThrow(/MEDIAMTX_AUTH_ALLOWED_IPS: debe ser una lista de IPs/);
    },
  );

  it('parseMediamtxAuthAllowedIps: default loopback y formas canónicas', () => {
    expect([...parseMediamtxAuthAllowedIps(undefined)]).toEqual([
      '127.0.0.1',
      '::1',
    ]);
    expect([...parseMediamtxAuthAllowedIps('  ')]).toEqual([
      '127.0.0.1',
      '::1',
    ]);
    expect([
      ...parseMediamtxAuthAllowedIps('::FFFF:10.0.0.6, 0:0:0:0:0:0:0:1'),
    ]).toEqual(['10.0.0.6', '::1']);
    expect(() => parseMediamtxAuthAllowedIps('no-es-ip')).toThrow(
      /MEDIAMTX_AUTH_ALLOWED_IPS/,
    );
  });

  it('normalizeIp', () => {
    expect(normalizeIp('::ffff:127.0.0.1')).toBe('127.0.0.1');
    expect(normalizeIp('0:0:0:0:0:0:0:1')).toBe('::1');
    expect(normalizeIp('FE80::1')).toBe('fe80::1');
    expect(normalizeIp('10.0.0.300')).toBeNull();
    expect(normalizeIp('host')).toBeNull();
  });
});

function captureError(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('se esperaba que la validación fallara');
}

describe('isPlaceholderValue', () => {
  it.each([
    'change-me',
    'CHANGE_ME_please',
    'your_secret_here',
    'my-example-key',
    '<generate>',
    'changeme',
  ])('detecta %s', (value) => {
    expect(isPlaceholderValue(value)).toBe(true);
  });

  it('no marca valores reales', () => {
    expect(isPlaceholderValue('k3Jf92mQpZ8xLw1Rt5Nb')).toBe(false);
  });
});

describe('TRUST_PROXY', () => {
  it.each(['0', '1', '2', ' 3 ', 'false', '', '   '])(
    'acepta TRUST_PROXY=%p (entero >= 0, "false" o vacío)',
    (value) => {
      expect(() => validateEnv(validEnv({ TRUST_PROXY: value }))).not.toThrow();
    },
  );

  it.each(['true', 'TRUE', ' True '])(
    'rechaza TRUST_PROXY=%p con un mensaje que explica el riesgo',
    (value) => {
      const message = captureError(() =>
        validateEnv(validEnv({ TRUST_PROXY: value })),
      );
      expect(message).toMatch(/TRUST_PROXY: "true" no está permitido/);
      expect(message).toContain('X-Forwarded-For');
    },
  );

  it.each(['-1', '1.5', 'yes', 'loopback', '1,2', 'False'])(
    'rechaza TRUST_PROXY=%p',
    (value) => {
      expect(() => validateEnv(validEnv({ TRUST_PROXY: value }))).toThrow(
        /TRUST_PROXY: debe ser un entero >= 0/,
      );
    },
  );
});

describe('parseTrustProxy', () => {
  it('sin proxy: ausente, vacío o "false" -> false', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy('')).toBe(false);
    expect(parseTrustProxy('  ')).toBe(false);
    expect(parseTrustProxy('false')).toBe(false);
  });

  it('un entero -> cantidad de proxies', () => {
    expect(parseTrustProxy('0')).toBe(0);
    expect(parseTrustProxy('2')).toBe(2);
    expect(parseTrustProxy(' 1 ')).toBe(1);
  });

  it.each(['true', 'TRUE', 'muchos', '-1'])(
    'nunca devuelve true: lanza ante %p (fail-closed)',
    (value) => {
      expect(() => parseTrustProxy(value)).toThrow(/TRUST_PROXY/);
    },
  );
});

describe('VISIT_APPROVAL_TTL_MINUTES (Fase 4 · P3)', () => {
  it('es opcional', () => {
    expect(() => validateEnv(validEnv())).not.toThrow();
  });

  it.each(['1', '30', ' 45 ', '1440', '', '   '])(
    'acepta VISIT_APPROVAL_TTL_MINUTES=%p',
    (value) => {
      expect(() =>
        validateEnv(validEnv({ VISIT_APPROVAL_TTL_MINUTES: value })),
      ).not.toThrow();
    },
  );

  it.each(['0', '1441', '-5', '1.5', 'treinta', '30m'])(
    'rechaza VISIT_APPROVAL_TTL_MINUTES=%p y nombra la variable',
    (value) => {
      expect(() =>
        validateEnv(validEnv({ VISIT_APPROVAL_TTL_MINUTES: value })),
      ).toThrow(/VISIT_APPROVAL_TTL_MINUTES: debe ser un entero de minutos/);
    },
  );

  it('parseVisitApprovalTtlMinutes: ausente o vacío -> default 30', () => {
    expect(DEFAULT_VISIT_APPROVAL_TTL_MINUTES).toBe(30);
    expect(parseVisitApprovalTtlMinutes(undefined)).toBe(30);
    expect(parseVisitApprovalTtlMinutes('  ')).toBe(30);
  });

  it('parseVisitApprovalTtlMinutes: entero válido', () => {
    expect(parseVisitApprovalTtlMinutes(' 15 ')).toBe(15);
  });

  it.each(['0', '5000', 'abc'])(
    'parseVisitApprovalTtlMinutes lanza ante %p (fail-closed)',
    (value) => {
      expect(() => parseVisitApprovalTtlMinutes(value)).toThrow(
        /VISIT_APPROVAL_TTL_MINUTES/,
      );
    },
  );
});

describe('VISIT_EXIT_COOLDOWN_MINUTES (Fase 4 · P3)', () => {
  it('es opcional', () => {
    expect(() => validateEnv(validEnv())).not.toThrow();
  });

  it.each(['1', '5', ' 10 ', '120', '', '   '])(
    'acepta VISIT_EXIT_COOLDOWN_MINUTES=%p',
    (value) => {
      expect(() =>
        validateEnv(validEnv({ VISIT_EXIT_COOLDOWN_MINUTES: value })),
      ).not.toThrow();
    },
  );

  it.each(['0', '121', '-5', '2.5', 'cinco', '5m'])(
    'rechaza VISIT_EXIT_COOLDOWN_MINUTES=%p y nombra la variable',
    (value) => {
      expect(() =>
        validateEnv(validEnv({ VISIT_EXIT_COOLDOWN_MINUTES: value })),
      ).toThrow(
        /VISIT_EXIT_COOLDOWN_MINUTES: debe ser un entero de minutos entre 1 y 120/,
      );
    },
  );

  it('parseVisitExitCooldownMinutes: ausente o vacío -> default 5', () => {
    expect(DEFAULT_VISIT_EXIT_COOLDOWN_MINUTES).toBe(5);
    expect(parseVisitExitCooldownMinutes(undefined)).toBe(5);
    expect(parseVisitExitCooldownMinutes('  ')).toBe(5);
  });

  it('parseVisitExitCooldownMinutes: entero válido', () => {
    expect(parseVisitExitCooldownMinutes(' 15 ')).toBe(15);
    expect(parseVisitExitCooldownMinutes('120')).toBe(120);
  });

  it.each(['0', '121', 'abc'])(
    'parseVisitExitCooldownMinutes lanza ante %p (fail-closed)',
    (value) => {
      expect(() => parseVisitExitCooldownMinutes(value)).toThrow(
        /VISIT_EXIT_COOLDOWN_MINUTES/,
      );
    },
  );
});

describe('LPR_PASSAGE_WINDOW_SECONDS', () => {
  it.each(['1', '60', ' 90 ', '600', '', '   '])(
    'acepta LPR_PASSAGE_WINDOW_SECONDS=%p',
    (value) => {
      expect(() =>
        validateEnv(validEnv({ LPR_PASSAGE_WINDOW_SECONDS: value })),
      ).not.toThrow();
    },
  );

  it.each(['0', '601', '-5', '1.5', 'sesenta', '60s'])(
    'rechaza LPR_PASSAGE_WINDOW_SECONDS=%p y nombra la variable',
    (value) => {
      expect(() =>
        validateEnv(validEnv({ LPR_PASSAGE_WINDOW_SECONDS: value })),
      ).toThrow(
        /LPR_PASSAGE_WINDOW_SECONDS: debe ser un entero de segundos entre 1 y 600/,
      );
    },
  );

  it('parseLprPassageWindowSeconds: default 60, valor válido y fail-closed', () => {
    expect(DEFAULT_LPR_PASSAGE_WINDOW_SECONDS).toBe(60);
    expect(parseLprPassageWindowSeconds(undefined)).toBe(60);
    expect(parseLprPassageWindowSeconds('  ')).toBe(60);
    expect(parseLprPassageWindowSeconds(' 45 ')).toBe(45);
    expect(() => parseLprPassageWindowSeconds('601')).toThrow(
      /LPR_PASSAGE_WINDOW_SECONDS/,
    );
  });
});

describe('ventana de vinculación cruce-pasada (BEFORE / AFTER / alias)', () => {
  it.each([
    ['LPR_CROSSING_MATCH_BEFORE_SECONDS', 900],
    ['LPR_CROSSING_MATCH_AFTER_SECONDS', 300],
    ['LPR_CROSSING_MATCH_SECONDS', 300],
  ])('%s: opcional, entero entre 1 y %i', (name, max) => {
    for (const value of ['1', ' 45 ', String(max), '', '   ']) {
      expect(() => validateEnv(validEnv({ [name]: value }))).not.toThrow();
    }
    for (const value of ['0', String(max + 1), '-5', '1.5', 'treinta']) {
      expect(() => validateEnv(validEnv({ [name]: value }))).toThrow(
        new RegExp(`${name}: debe ser un entero de segundos entre 1 y ${max}`),
      );
    }
  });

  it('BEFORE: default 180, valor válido y fail-closed', () => {
    expect(DEFAULT_LPR_CROSSING_MATCH_BEFORE_SECONDS).toBe(180);
    expect(parseLprCrossingMatchBeforeSeconds(undefined)).toBe(180);
    expect(parseLprCrossingMatchBeforeSeconds(' 240 ')).toBe(240);
    expect(() => parseLprCrossingMatchBeforeSeconds('901')).toThrow(
      /LPR_CROSSING_MATCH_BEFORE_SECONDS/,
    );
  });

  it('AFTER: default 30; el alias antiguo solo rige si AFTER no está definida', () => {
    expect(DEFAULT_LPR_CROSSING_MATCH_AFTER_SECONDS).toBe(30);
    expect(parseLprCrossingMatchAfterSeconds(undefined)).toBe(30);
    expect(parseLprCrossingMatchAfterSeconds(undefined, ' 45 ')).toBe(45);
    expect(parseLprCrossingMatchAfterSeconds('  ', '45')).toBe(45);
    expect(parseLprCrossingMatchAfterSeconds('20', '45')).toBe(20);
    expect(() => parseLprCrossingMatchAfterSeconds('301')).toThrow(
      /LPR_CROSSING_MATCH_AFTER_SECONDS/,
    );
    expect(() => parseLprCrossingMatchAfterSeconds('', '301')).toThrow(
      /LPR_CROSSING_MATCH_SECONDS/,
    );
  });
});

describe('METRICS_DAYTIME_START / METRICS_DAYTIME_END (franja diurna, opcionales)', () => {
  it('NO son obligatorias: sin ellas el entorno es válido y rige 07:00-20:00', () => {
    expect(() => validateEnv(validEnv())).not.toThrow();
    expect(parseMetricsDaytimeBand(undefined, undefined)).toEqual({
      start: '07:00',
      end: '20:00',
      startMinutes: 420,
      endMinutes: 1200,
    });
    expect(parseMetricsDaytimeBand('', '  ')).toMatchObject({
      start: '07:00',
      end: '20:00',
    });
  });

  it.each([
    ['06:30', '19:45'],
    ['00:00', '23:59'],
    [' 08:00 ', ' 18:00 '],
  ])('acepta %p - %p', (start, end) => {
    expect(() =>
      validateEnv(
        validEnv({ METRICS_DAYTIME_START: start, METRICS_DAYTIME_END: end }),
      ),
    ).not.toThrow();
  });

  it.each(['7:00', '24:00', '07:60', '0700', '07h', 'amanecer', '07:00:00'])(
    'rechaza el formato %p y nombra la variable',
    (value) => {
      expect(() =>
        validateEnv(validEnv({ METRICS_DAYTIME_START: value })),
      ).toThrow(/METRICS_DAYTIME_START: debe tener el formato HH:MM/);
      expect(() =>
        validateEnv(validEnv({ METRICS_DAYTIME_END: value })),
      ).toThrow(/METRICS_DAYTIME_END: debe tener el formato HH:MM/);
    },
  );

  it('rechaza inicio >= fin (con los defaults de la otra si falta)', () => {
    expect(() =>
      validateEnv(
        validEnv({
          METRICS_DAYTIME_START: '20:00',
          METRICS_DAYTIME_END: '07:00',
        }),
      ),
    ).toThrow(
      /METRICS_DAYTIME_END: debe ser posterior a METRICS_DAYTIME_START/,
    );
    expect(() =>
      validateEnv(
        validEnv({
          METRICS_DAYTIME_START: '10:00',
          METRICS_DAYTIME_END: '10:00',
        }),
      ),
    ).toThrow(/METRICS_DAYTIME_END/);
    expect(() =>
      validateEnv(validEnv({ METRICS_DAYTIME_START: '21:00' })),
    ).toThrow(/METRICS_DAYTIME_END/);
    expect(() =>
      validateEnv(validEnv({ METRICS_DAYTIME_END: '06:00' })),
    ).toThrow(/METRICS_DAYTIME_END/);
  });

  it('parseMetricsDaytimeBand es fail-closed ante un valor inválido', () => {
    expect(parseMetricsDaytimeBand(' 06:15 ', '21:30')).toEqual({
      start: '06:15',
      end: '21:30',
      startMinutes: 375,
      endMinutes: 1290,
    });
    expect(() => parseMetricsDaytimeBand('x', undefined)).toThrow(
      /METRICS_DAYTIME_START/,
    );
    expect(() => parseMetricsDaytimeBand(undefined, '25:00')).toThrow(
      /METRICS_DAYTIME_END/,
    );
    expect(() => parseMetricsDaytimeBand('20:00', '07:00')).toThrow(
      /posterior/,
    );
  });

  it('hhmmToMinutes', () => {
    expect(hhmmToMinutes('00:00')).toBe(0);
    expect(hhmmToMinutes('23:59')).toBe(1439);
    expect(hhmmToMinutes('24:00')).toBeNull();
  });
});

describe('presupuesto de IA del Guardián', () => {
  it('AI_VISION_RATE_PER_MINUTE: default 10, válido y fail-closed', () => {
    expect(parseAiVisionRatePerMinute(undefined)).toBe(10);
    expect(parseAiVisionRatePerMinute(' ')).toBe(10);
    expect(parseAiVisionRatePerMinute(' 25 ')).toBe(25);
    expect(() => parseAiVisionRatePerMinute('0')).toThrow(
      /AI_VISION_RATE_PER_MINUTE/,
    );
    expect(() => parseAiVisionRatePerMinute('601')).toThrow(
      /AI_VISION_RATE_PER_MINUTE/,
    );
    expect(() => parseAiVisionRatePerMinute('abc')).toThrow(
      /AI_VISION_RATE_PER_MINUTE/,
    );
  });

  it('AI_VISION_DAILY_CAP: default 300, válido y fail-closed', () => {
    expect(parseAiVisionDailyCap(undefined)).toBe(300);
    expect(parseAiVisionDailyCap('1000')).toBe(1000);
    expect(() => parseAiVisionDailyCap('100001')).toThrow(
      /AI_VISION_DAILY_CAP/,
    );
    expect(() => parseAiVisionDailyCap('-5')).toThrow(/AI_VISION_DAILY_CAP/);
  });
});

describe.each([
  ['LPR_PASSAGE_REVERSE_MIN_SECONDS', parseLprPassageReverseMinSeconds, 15],
  ['LPR_PASSAGE_ORPHAN_SECONDS', parseLprPassageOrphanSeconds, 30],
] as const)('%s', (name, parse, fallback) => {
  it.each(['1', '45', ' 90 ', '600', '', '   '])('acepta %p', (value) => {
    expect(() => validateEnv(validEnv({ [name]: value }))).not.toThrow();
  });

  it.each(['0', '601', '-5', '1.5', 'diez', '15s'])(
    'rechaza %p y nombra la variable',
    (value) => {
      expect(() => validateEnv(validEnv({ [name]: value }))).toThrow(
        new RegExp(`${name}: debe ser un entero de segundos entre 1 y 600`),
      );
    },
  );

  it('parse: default, valor válido y fail-closed', () => {
    expect(parse(undefined)).toBe(fallback);
    expect(parse('  ')).toBe(fallback);
    expect(parse(' 45 ')).toBe(45);
    expect(() => parse('601')).toThrow(new RegExp(name));
  });
});

describe('LPR_PASSAGE_FUZZY_SECONDS', () => {
  it.each(['0', '1', '30', ' 45 ', '600', '', '   '])(
    'acepta LPR_PASSAGE_FUZZY_SECONDS=%p (0 la desactiva)',
    (value) => {
      expect(() =>
        validateEnv(validEnv({ LPR_PASSAGE_FUZZY_SECONDS: value })),
      ).not.toThrow();
    },
  );

  it.each(['601', '-5', '1.5', 'treinta', '30s'])(
    'rechaza LPR_PASSAGE_FUZZY_SECONDS=%p y nombra la variable',
    (value) => {
      expect(() =>
        validateEnv(validEnv({ LPR_PASSAGE_FUZZY_SECONDS: value })),
      ).toThrow(
        /LPR_PASSAGE_FUZZY_SECONDS: debe ser un entero de segundos entre 0 y 600/,
      );
    },
  );

  it('parseLprPassageFuzzySeconds: default 30, 0 válido y fail-closed', () => {
    expect(parseLprPassageFuzzySeconds(undefined)).toBe(30);
    expect(parseLprPassageFuzzySeconds('  ')).toBe(30);
    expect(parseLprPassageFuzzySeconds('0')).toBe(0);
    expect(parseLprPassageFuzzySeconds(' 45 ')).toBe(45);
    expect(() => parseLprPassageFuzzySeconds('601')).toThrow(
      /LPR_PASSAGE_FUZZY_SECONDS/,
    );
  });
});

describe('VISIT_CONCIERGE_VALIDITY_HOURS (Fase 4 · P3, QA N1)', () => {
  it('es opcional', () => {
    expect(() => validateEnv(validEnv())).not.toThrow();
  });

  it.each(['1', '4', ' 12 ', '24', '', '   '])(
    'acepta VISIT_CONCIERGE_VALIDITY_HOURS=%p',
    (value) => {
      expect(() =>
        validateEnv(validEnv({ VISIT_CONCIERGE_VALIDITY_HOURS: value })),
      ).not.toThrow();
    },
  );

  it.each(['0', '25', '-1', '1.5', 'cuatro', '4h'])(
    'rechaza VISIT_CONCIERGE_VALIDITY_HOURS=%p y nombra la variable',
    (value) => {
      expect(() =>
        validateEnv(validEnv({ VISIT_CONCIERGE_VALIDITY_HOURS: value })),
      ).toThrow(
        /VISIT_CONCIERGE_VALIDITY_HOURS: debe ser un entero de horas entre 1 y 24/,
      );
    },
  );

  it('parseVisitConciergeValidityHours: ausente o vacío -> default 4', () => {
    expect(DEFAULT_VISIT_CONCIERGE_VALIDITY_HOURS).toBe(4);
    expect(parseVisitConciergeValidityHours(undefined)).toBe(4);
    expect(parseVisitConciergeValidityHours('  ')).toBe(4);
  });

  it('parseVisitConciergeValidityHours: entero válido', () => {
    expect(parseVisitConciergeValidityHours(' 2 ')).toBe(2);
    expect(parseVisitConciergeValidityHours('24')).toBe(24);
  });

  it.each(['0', '25', 'abc'])(
    'parseVisitConciergeValidityHours lanza ante %p (fail-closed)',
    (value) => {
      expect(() => parseVisitConciergeValidityHours(value)).toThrow(
        /VISIT_CONCIERGE_VALIDITY_HOURS/,
      );
    },
  );
});

describe('Retención (Fase 4 · P7.R)', () => {
  const NAMES = Object.keys(RETENTION_PERIODS) as RetentionPeriodName[];

  it('los defaults son los de la tabla del §3 de privacidad-ley-21719.md', () => {
    expect(
      Object.fromEntries(
        NAMES.map((name) => [name, RETENTION_PERIODS[name].defaultDays]),
      ),
    ).toEqual({
      RETENTION_IMAGES_DAYS: 30,
      RETENTION_VISITS_DAYS: 90,
      RETENTION_ACCESS_LOG_DAYS: 90,
      RETENTION_ANOMALIES_DAYS: 90,
      RETENTION_NOTIFICATIONS_DAYS: 90,
      RETENTION_PENDING_ACTIONS_DAYS: 90,
      RETENTION_AUDIT_DAYS: 365,
      RETENTION_SYSTEM_LOGS_DAYS: 30,
      RETENTION_DISABLED_USERS_DAYS: 30,
      RETENTION_INVITATIONS_CLOSED_DAYS: 90,
      RETENTION_INVITATIONS_APPROVED_DAYS: 30,
      FACE_CAMERA_LEARNED_TTL_DAYS: 180,
      RETENTION_BIOMETRICS_INACTIVE_DAYS: 365,
      RETENTION_BIOMETRIC_EVIDENCE_DAYS: 365,
    });
  });

  it('todas son opcionales (ausentes o vacías)', () => {
    expect(() => validateEnv(validEnv())).not.toThrow();
    const blanks = Object.fromEntries(NAMES.map((name) => [name, '  ']));
    expect(() =>
      validateEnv(
        validEnv({ ...blanks, RETENTION_ENABLED: '', RETENTION_DRY_RUN: '' }),
      ),
    ).not.toThrow();
  });

  it.each(NAMES)('%s acepta 1, el default y su máximo', (name) => {
    const { defaultDays, maxDays } = RETENTION_PERIODS[name];
    for (const value of ['1', String(defaultDays), ` ${maxDays} `]) {
      expect(() => validateEnv(validEnv({ [name]: value }))).not.toThrow();
    }
  });

  // La evidencia biométrica admite 0 (= se anula al revocar): el único plazo con mínimo 0.
  const MIN_ZERO: readonly RetentionPeriodName[] = [
    'RETENTION_BIOMETRIC_EVIDENCE_DAYS',
  ];

  it.each(NAMES.filter((name) => !MIN_ZERO.includes(name)))(
    '%s rechaza 0, negativos, decimales, texto y más que el máximo',
    (name) => {
      const { maxDays } = RETENTION_PERIODS[name];
      for (const value of [
        '0',
        '-30',
        '1.5',
        'treinta',
        '30d',
        `${maxDays + 1}`,
      ]) {
        expect(() => validateEnv(validEnv({ [name]: value }))).toThrow(
          new RegExp(
            `${name}: debe ser un entero de días entre 1 y ${maxDays}`,
          ),
        );
      }
    },
  );

  it('RETENTION_BIOMETRIC_EVIDENCE_DAYS: acepta 0 (se anula al revocar), default 365, máximo 1825; rechaza negativos, decimales y texto', () => {
    const name = 'RETENTION_BIOMETRIC_EVIDENCE_DAYS';
    for (const value of ['0', '1', '365', ' 1825 ']) {
      expect(() => validateEnv(validEnv({ [name]: value }))).not.toThrow();
    }
    for (const value of ['-1', '1.5', 'abc', '1826']) {
      expect(() => validateEnv(validEnv({ [name]: value }))).toThrow(
        new RegExp(`${name}: debe ser un entero de días entre 0 y 1825`),
      );
    }
    expect(parseRetentionDays(name, undefined)).toBe(365);
    expect(parseRetentionDays(name, '  ')).toBe(365);
    expect(parseRetentionDays(name, '0')).toBe(0);
    expect(() => parseRetentionDays(name, '-1')).toThrow(new RegExp(name));
    // Los demás plazos siguen sin aceptar 0.
    expect(() => parseRetentionDays('RETENTION_IMAGES_DAYS', '0')).toThrow(
      /entre 1 y 365/,
    );
  });

  it('los máximos son razonables (imágenes y logs hasta 1 año, auditoría hasta 10)', () => {
    expect(RETENTION_PERIODS.RETENTION_IMAGES_DAYS.maxDays).toBe(365);
    expect(RETENTION_PERIODS.RETENTION_SYSTEM_LOGS_DAYS.maxDays).toBe(365);
    expect(RETENTION_PERIODS.RETENTION_AUDIT_DAYS.maxDays).toBe(3650);
    for (const name of NAMES) {
      expect(RETENTION_PERIODS[name].maxDays).toBeLessThanOrEqual(3650);
      expect(RETENTION_PERIODS[name].defaultDays).toBeLessThanOrEqual(
        RETENTION_PERIODS[name].maxDays,
      );
    }
  });

  it('parseRetentionDays: default, valor válido y fail-closed', () => {
    expect(parseRetentionDays('RETENTION_IMAGES_DAYS', undefined)).toBe(30);
    expect(parseRetentionDays('RETENTION_AUDIT_DAYS', '   ')).toBe(365);
    expect(parseRetentionDays('RETENTION_VISITS_DAYS', ' 120 ')).toBe(120);
    expect(() => parseRetentionDays('RETENTION_IMAGES_DAYS', '366')).toThrow(
      /RETENTION_IMAGES_DAYS/,
    );
    expect(() => parseRetentionDays('RETENTION_VISITS_DAYS', 'abc')).toThrow(
      /RETENTION_VISITS_DAYS/,
    );
  });

  it.each(['RETENTION_ENABLED', 'RETENTION_DRY_RUN'])(
    '%s acepta "true"/"false" y rechaza otros valores',
    (name) => {
      for (const value of ['true', 'false']) {
        expect(() => validateEnv(validEnv({ [name]: value }))).not.toThrow();
      }
      for (const value of ['yes', '1', 'TRUE!']) {
        expect(() => validateEnv(validEnv({ [name]: value }))).toThrow(name);
      }
    },
  );

  it('parseBooleanFlag: default, mayúsculas y fail-closed', () => {
    expect(parseBooleanFlag('RETENTION_ENABLED', undefined, true)).toBe(true);
    expect(parseBooleanFlag('RETENTION_DRY_RUN', ' ', false)).toBe(false);
    expect(parseBooleanFlag('RETENTION_DRY_RUN', ' TRUE ', false)).toBe(true);
    expect(parseBooleanFlag('RETENTION_ENABLED', 'false', true)).toBe(false);
    expect(() => parseBooleanFlag('RETENTION_ENABLED', 'si', true)).toThrow(
      /RETENTION_ENABLED/,
    );
  });

  it('backend/.env.example documenta todas las variables de retención', () => {
    const example = readFileSync(
      join(__dirname, '..', '..', '.env.example'),
      'utf8',
    );
    for (const name of [...NAMES, 'RETENTION_ENABLED', 'RETENTION_DRY_RUN']) {
      expect(example).toMatch(new RegExp(`^#? ?${name}=`, 'm'));
    }
  });
});

describe('LOG_LEVEL (Fase 4 · P7)', () => {
  it('valores aceptados: error|warn|log|debug|verbose (los mismos umbrales que resuelve P7.L)', () => {
    expect(LOG_LEVEL_VALUES).toEqual([
      'error',
      'warn',
      'log',
      'debug',
      'verbose',
    ]);
    expect([...LOG_LEVEL_VALUES]).toEqual([...LOG_LEVEL_THRESHOLDS]);
  });

  it('es opcional (el default por entorno lo resuelve resolveLogLevels)', () => {
    expect(() => validateEnv(validEnv())).not.toThrow();
    expect(() =>
      validateEnv(validEnv({ NODE_ENV: 'production', LOG_LEVEL: '  ' })),
    ).not.toThrow();
  });

  it.each(['error', 'warn', 'log', 'debug', 'verbose', ' LOG ', 'Warn'])(
    'acepta LOG_LEVEL=%p (también en producción)',
    (value) => {
      expect(() =>
        validateEnv(validEnv({ NODE_ENV: 'production', LOG_LEVEL: value })),
      ).not.toThrow();
    },
  );

  it.each(['info', 'trace', 'fatal', 'all', '3', 'debug,verbose'])(
    'rechaza LOG_LEVEL=%p al arrancar y nombra la variable',
    (value) => {
      expect(() => validateEnv(validEnv({ LOG_LEVEL: value }))).toThrow(
        /LOG_LEVEL: debe ser uno de: error, warn, log, debug, verbose/,
      );
    },
  );
});

describe('GATE_SAFETY_* (interlock del portón)', () => {
  it.each([
    [
      'GATE_SAFETY_STALE_MS',
      ['1000', '5000', ' 60000 ', '', '  '],
      ['999', '60001', '0', '-1', '1.5', '5s'],
    ],
    [
      'GATE_SAFETY_MAX_HOLD_MS',
      ['1000', '30000', '300000', ''],
      ['999', '300001', 'x', '30 s'],
    ],
    [
      'GATE_SAFETY_ON_NO_SIGNAL',
      ['block', 'open', ''],
      ['BLOCK', 'allow', 'true'],
    ],
  ])(
    '%s: acepta lo válido y rechaza lo demás nombrando la variable',
    (name, good, bad) => {
      for (const value of good) {
        expect(() => validateEnv(validEnv({ [name]: value }))).not.toThrow();
      }
      for (const value of bad) {
        expect(() => validateEnv(validEnv({ [name]: value }))).toThrow(
          new RegExp(name),
        );
      }
    },
  );

  it('los parsers aplican los defaults y fallan ante un valor inválido', () => {
    expect(parseGateSafetyStaleMs(undefined)).toBe(5000);
    expect(parseGateSafetyStaleMs(' 2500 ')).toBe(2500);
    expect(parseGateSafetyMaxHoldMs('')).toBe(30000);
    expect(parseGateSafetyMaxHoldMs('45000')).toBe(45000);
    expect(parseGateSafetyOnNoSignal(undefined)).toBe('block');
    expect(parseGateSafetyOnNoSignal('open')).toBe('open');
    expect(() => parseGateSafetyStaleMs('10')).toThrow(/GATE_SAFETY_STALE_MS/);
    expect(() => parseGateSafetyMaxHoldMs('999999')).toThrow(
      /GATE_SAFETY_MAX_HOLD_MS/,
    );
    expect(() => parseGateSafetyOnNoSignal('maybe')).toThrow(
      /GATE_SAFETY_ON_NO_SIGNAL/,
    );
  });
});

describe('VISIT_ACTIVE_GRACE_HOURS (Fase 4 · P7, QA A1)', () => {
  it.each(['1', '24', ' 72 ', '168', '', '   '])(
    'acepta VISIT_ACTIVE_GRACE_HOURS=%p',
    (value) => {
      expect(() =>
        validateEnv(validEnv({ VISIT_ACTIVE_GRACE_HOURS: value })),
      ).not.toThrow();
    },
  );

  it.each(['0', '169', '-1', '1.5', 'un día', '24h'])(
    'rechaza VISIT_ACTIVE_GRACE_HOURS=%p y nombra la variable',
    (value) => {
      expect(() =>
        validateEnv(validEnv({ VISIT_ACTIVE_GRACE_HOURS: value })),
      ).toThrow(
        /VISIT_ACTIVE_GRACE_HOURS: debe ser un entero de horas entre 1 y 168/,
      );
    },
  );

  it('parseVisitActiveGraceHours: default 24, valor válido y fail-closed', () => {
    expect(parseVisitActiveGraceHours(undefined)).toBe(24);
    expect(parseVisitActiveGraceHours('  ')).toBe(24);
    expect(parseVisitActiveGraceHours(' 48 ')).toBe(48);
    expect(() => parseVisitActiveGraceHours('200')).toThrow(
      /VISIT_ACTIVE_GRACE_HOURS/,
    );
  });
});

describe('OPENAI_API_BASE_URL (Fase 4 · P8)', () => {
  it.each([
    'https://api.openai.com',
    'https://api.openai.com/',
    'http://127.0.0.1:43123',
    'https://proxy.interno/openai/',
    '',
    '   ',
  ])('acepta OPENAI_API_BASE_URL=%p', (value) => {
    expect(() =>
      validateEnv(validEnv({ OPENAI_API_BASE_URL: value })),
    ).not.toThrow();
  });

  it.each([
    'api.openai.com',
    'ftp://api.openai.com',
    'https://user:pass@api.openai.com',
    'https://api.openai.com/?key=1',
    'https://api.openai.com/#frag',
    'no es una url',
  ])('rechaza OPENAI_API_BASE_URL=%p y nombra la variable', (value) => {
    expect(() => validateEnv(validEnv({ OPENAI_API_BASE_URL: value }))).toThrow(
      /OPENAI_API_BASE_URL: debe ser una URL http\(s\)/,
    );
  });

  it('en producción exige https (la request lleva OPENAI_API_KEY)', () => {
    expect(() =>
      validateEnv(
        validEnv({
          NODE_ENV: 'production',
          OPENAI_API_BASE_URL: 'http://openai-proxy.interno',
        }),
      ),
    ).toThrow(/OPENAI_API_BASE_URL: debe ser https:\/\/ en producción/);
    expect(() =>
      validateEnv(
        validEnv({
          NODE_ENV: 'production',
          OPENAI_API_BASE_URL: 'https://openai-proxy.interno',
        }),
      ),
    ).not.toThrow();
  });

  it('el mensaje de error no repite el valor', () => {
    const value = 'https://user:s3cr3t@api.openai.com';
    let message = '';
    try {
      validateEnv(validEnv({ OPENAI_API_BASE_URL: value }));
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toMatch(/OPENAI_API_BASE_URL/);
    expect(message).not.toContain('s3cr3t');
  });

  it('parseOpenAiApiBaseUrl: default oficial, sin "/" final y fail-closed', () => {
    expect(parseOpenAiApiBaseUrl(undefined)).toBe(DEFAULT_OPENAI_API_BASE_URL);
    expect(parseOpenAiApiBaseUrl('  ')).toBe('https://api.openai.com');
    expect(parseOpenAiApiBaseUrl('http://127.0.0.1:43123/')).toBe(
      'http://127.0.0.1:43123',
    );
    expect(parseOpenAiApiBaseUrl(' https://proxy.interno/openai// ')).toBe(
      'https://proxy.interno/openai',
    );
    expect(() => parseOpenAiApiBaseUrl('ftp://x')).toThrow(
      /OPENAI_API_BASE_URL/,
    );
  });
});

describe('HUB_FIRMWARE_PUBLIC_KEYS', () => {
  const KEY_A = `04${'ab'.repeat(64)}`;

  it('es opcional: ausente o en blanco no falla', () => {
    expect(() => validateEnv(validEnv())).not.toThrow();
    expect(() =>
      validateEnv(validEnv({ HUB_FIRMWARE_PUBLIC_KEYS: '   ' })),
    ).not.toThrow();
  });

  it.each([
    ['no hex', 'zz'.repeat(65)],
    ['largo incorrecto', `04${'ab'.repeat(63)}`],
    ['punto comprimido', `02${'ab'.repeat(32)}`],
    ['elemento vacío', `${KEY_A},`],
    ['una buena y una mala', `${KEY_A},1234`],
  ])('rechaza (%s) con un mensaje que nombra la variable', (_c, value) => {
    expect(() =>
      validateEnv(validEnv({ HUB_FIRMWARE_PUBLIC_KEYS: value })),
    ).toThrow(/HUB_FIRMWARE_PUBLIC_KEYS/);
  });

  it('rechaza un punto que no está en la curva sin imprimir su valor', () => {
    // `ab..ab` tiene el formato correcto pero no es un punto de P-256.
    let message = '';
    try {
      validateEnv(validEnv({ HUB_FIRMWARE_PUBLIC_KEYS: KEY_A }));
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toMatch(/HUB_FIRMWARE_PUBLIC_KEYS/);
    expect(message).not.toContain(KEY_A);
  });

  it('acepta una o varias claves P-256 reales', () => {
    const { generateKeyPairSync } =
      jest.requireActual<typeof import('node:crypto')>('node:crypto');
    const hexOf = (): string => {
      const { publicKey } = generateKeyPairSync('ec', {
        namedCurve: 'prime256v1',
      });
      const jwk = publicKey.export({ format: 'jwk' });
      return `04${Buffer.from(jwk.x ?? '', 'base64url').toString('hex')}${Buffer.from(jwk.y ?? '', 'base64url').toString('hex')}`;
    };
    const keys = [hexOf(), hexOf()];

    expect(() =>
      validateEnv(validEnv({ HUB_FIRMWARE_PUBLIC_KEYS: keys[0] })),
    ).not.toThrow();
    expect(() =>
      validateEnv(
        validEnv({ HUB_FIRMWARE_PUBLIC_KEYS: ` ${keys.join(' , ')} ` }),
      ),
    ).not.toThrow();
  });
});

describe('HUB_FIRMWARE_PUBLIC_KEYS en producción (S4)', () => {
  const prod = (overrides: Record<string, unknown> = {}) =>
    validEnv({
      NODE_ENV: 'production',
      FRONTEND_URL: 'https://app.vigilia.test',
      ...overrides,
    });

  it('producción con HUB_FIRMWARE_DIR y sin claves: falla el arranque con un mensaje claro', () => {
    expect(() =>
      validateEnv(prod({ HUB_FIRMWARE_DIR: '/var/lib/vigilia/firmware' })),
    ).toThrow(/HUB_FIRMWARE_PUBLIC_KEYS/);
  });

  it('producción sin HUB_FIRMWARE_DIR no exige claves', () => {
    expect(() => validateEnv(prod())).not.toThrow();
  });

  it('producción con ambas: pasa', () => {
    const { generateKeyPairSync } =
      jest.requireActual<typeof import('node:crypto')>('node:crypto');
    const jwk = generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
    }).publicKey.export({ format: 'jwk' });
    const hex = `04${Buffer.from(jwk.x ?? '', 'base64url').toString('hex')}${Buffer.from(jwk.y ?? '', 'base64url').toString('hex')}`;

    expect(() =>
      validateEnv(
        prod({ HUB_FIRMWARE_DIR: '/fw', HUB_FIRMWARE_PUBLIC_KEYS: hex }),
      ),
    ).not.toThrow();
  });

  it('fuera de producción, solo con HUB_FIRMWARE_DIR: no falla (solo warning en pushOta)', () => {
    expect(() =>
      validateEnv(validEnv({ HUB_FIRMWARE_DIR: '/fw' })),
    ).not.toThrow();
  });
});

describe('Cloudflare R2 (contracts/media-storage.json -> config)', () => {
  const prodWithout = (...names: string[]) => {
    const env = validEnv({ NODE_ENV: 'production' });
    names.forEach((name) => delete env[name]);
    return env;
  };

  it('en producción, sin ninguna R2_* el backend no arranca y nombra las cuatro', () => {
    expect(() => validateEnv(prodWithout(...Object.keys(R2_ENV)))).toThrow(
      /R2_ENDPOINT[\s\S]*R2_BUCKET[\s\S]*R2_ACCESS_KEY_ID[\s\S]*R2_SECRET_ACCESS_KEY/,
    );
  });

  it.each(Object.keys(R2_ENV))('todas o ninguna: falta solo %s', (name) => {
    expect(() => validateEnv(prodWithout(name))).toThrow(
      new RegExp(`${name}: es obligatoria`),
    );
    const dev = validEnv({ ...R2_ENV });
    delete dev[name];
    expect(() => validateEnv(dev)).toThrow(
      new RegExp(`${name}: es obligatoria`),
    );
  });

  const localOnly = (overrides: Record<string, unknown> = {}) => {
    const env = validEnv({
      FRONTEND_URL: 'http://localhost:5173',
      BETTER_AUTH_URL: 'http://localhost:3000',
      ...overrides,
    });
    Object.keys(R2_ENV).forEach((name) => delete env[name]);
    return env;
  };

  it('fuera de producción y con URLs http, sin ninguna R2_* es válido (almacenamiento local)', () => {
    expect(() => validateEnv(localOnly())).not.toThrow();
    expect(() =>
      validateEnv(localOnly({ NODE_ENV: 'development' })),
    ).not.toThrow();
  });

  it('sin NODE_ENV=production pero con FRONTEND_URL o BETTER_AUTH_URL https, sin R2_* no arranca (parece un servidor real)', () => {
    expect(() =>
      validateEnv(localOnly({ FRONTEND_URL: 'https://app.vigilia.test' })),
    ).toThrow(/R2_ENDPOINT: es obligatoria/);
    expect(() =>
      validateEnv(localOnly({ BETTER_AUTH_URL: 'https://api.vigilia.test' })),
    ).toThrow(/R2_BUCKET: es obligatoria/);
  });

  it('con las cuatro es válido, también en producción', () => {
    expect(() => validateEnv(validEnv({ ...R2_ENV }))).not.toThrow();
    expect(() =>
      validateEnv(validEnv({ NODE_ENV: 'production' })),
    ).not.toThrow();
  });

  it('en producción el endpoint debe ser https', () => {
    expect(() =>
      validateEnv(
        validEnv({ NODE_ENV: 'production', R2_ENDPOINT: 'http://r2.interno' }),
      ),
    ).toThrow(/R2_ENDPOINT: debe ser https:\/\/ en producción/);
  });

  it('un valor vacío cuenta como ausente y los placeholders se rechazan', () => {
    expect(() =>
      validateEnv(validEnv({ NODE_ENV: 'production', R2_BUCKET: '  ' })),
    ).toThrow(/R2_BUCKET: es obligatoria/);
    expect(() =>
      validateEnv(
        validEnv({ NODE_ENV: 'production', R2_SECRET_ACCESS_KEY: 'changeme' }),
      ),
    ).toThrow(/R2_SECRET_ACCESS_KEY/);
  });

  it('el mensaje de error no repite los secretos', () => {
    try {
      validateEnv(
        validEnv({ NODE_ENV: 'production', R2_ENDPOINT: 'http://r2.interno' }),
      );
      throw new Error('debía fallar');
    } catch (error) {
      expect(String(error)).not.toContain(R2_ENV.R2_SECRET_ACCESS_KEY);
      expect(String(error)).not.toContain(R2_ENV.R2_ACCESS_KEY_ID);
    }
  });

  it('MEDIA_BACKFILL_ENABLED acepta true/false y rechaza otro valor', () => {
    expect(() =>
      validateEnv(validEnv({ MEDIA_BACKFILL_ENABLED: 'false' })),
    ).not.toThrow();
    expect(() =>
      validateEnv(validEnv({ MEDIA_BACKFILL_ENABLED: 'quizas' })),
    ).toThrow(/MEDIA_BACKFILL_ENABLED/);
  });
});

/** Enrolamiento facial del residente: ninguna variable es obligatoria. */
describe('FACE_ENROLLMENT_ENABLED y WORKER_FACE_TIMEOUT_MS (biometría)', () => {
  it('en producción sin ninguna de las dos el backend arranca (nunca obligatorias)', () => {
    const env = validEnv({ NODE_ENV: 'production' });
    delete env.FACE_ENROLLMENT_ENABLED;
    delete env.WORKER_FACE_TIMEOUT_MS;
    expect(() => validateEnv(env)).not.toThrow();
  });

  it.each(['true', 'false'])('FACE_ENROLLMENT_ENABLED acepta %s', (value) => {
    expect(() =>
      validateEnv(validEnv({ FACE_ENROLLMENT_ENABLED: value })),
    ).not.toThrow();
  });

  it.each(['quizas', 'TRUE', '1', 'yes'])(
    'FACE_ENROLLMENT_ENABLED rechaza %s',
    (value) => {
      expect(() =>
        validateEnv(validEnv({ FACE_ENROLLMENT_ENABLED: value })),
      ).toThrow(/FACE_ENROLLMENT_ENABLED/);
    },
  );

  it.each(['1000', '20000', '120000'])(
    'WORKER_FACE_TIMEOUT_MS acepta %s',
    (value) => {
      expect(() =>
        validateEnv(validEnv({ WORKER_FACE_TIMEOUT_MS: value })),
      ).not.toThrow();
    },
  );

  it.each(['999', '120001', '0', '-5', '20s', '1.5'])(
    'WORKER_FACE_TIMEOUT_MS rechaza %s',
    (value) => {
      expect(() =>
        validateEnv(validEnv({ WORKER_FACE_TIMEOUT_MS: value })),
      ).toThrow(/WORKER_FACE_TIMEOUT_MS/);
    },
  );
});

/**
 * Rediseño de Notificaciones: claves VAPID de los avisos con la app cerrada
 * (Web Push). Las tres van juntas; sin ellas el canal queda desactivado.
 */
describe('VAPID_* (avisos con la app cerrada)', () => {
  const PUBLIC_KEY = `B${'a'.repeat(86)}`;
  const PRIVATE_KEY = 'b'.repeat(43);
  const VAPID = {
    VAPID_PUBLIC_KEY: PUBLIC_KEY,
    VAPID_PRIVATE_KEY: PRIVATE_KEY,
    VAPID_SUBJECT: 'mailto:avisos@vigilia.example.cl',
  };

  function issuesOf(env: Record<string, unknown>): string {
    try {
      validateEnv(env);
      return '';
    } catch (error) {
      return (error as Error).message;
    }
  }

  it('son opcionales: sin ninguna el arranque es válido (canal desactivado)', () => {
    expect(() => validateEnv(validEnv())).not.toThrow();
    expect(() =>
      validateEnv(
        validEnv({
          VAPID_PUBLIC_KEY: '',
          VAPID_PRIVATE_KEY: ' ',
          VAPID_SUBJECT: '',
        }),
      ),
    ).not.toThrow();
  });

  it('las tres juntas y bien formadas son válidas', () => {
    expect(() => validateEnv(validEnv(VAPID))).not.toThrow();
    expect(() =>
      validateEnv(
        validEnv({
          ...VAPID,
          VAPID_SUBJECT: 'https://vigilia.example.cl/contacto',
        }),
      ),
    ).not.toThrow();
  });

  it.each(['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT'])(
    'si falta %s pero hay otra, el arranque falla nombrando la variable que falta',
    (missing) => {
      const env = validEnv({ ...VAPID, [missing]: undefined });
      const message = issuesOf(env);
      expect(message).toContain(
        `${missing}: es obligatoria cuando se define otra variable VAPID`,
      );
    },
  );

  it('rechaza claves con formato inválido sin imprimir su valor', () => {
    const secretLooking = 'clave-privada-con-guiones_y_símbolos!';
    const message = issuesOf(
      validEnv({ ...VAPID, VAPID_PRIVATE_KEY: secretLooking }),
    );
    expect(message).toContain('VAPID_PRIVATE_KEY');
    expect(message).toContain('43 caracteres');
    expect(message).not.toContain(secretLooking);

    expect(
      issuesOf(validEnv({ ...VAPID, VAPID_PUBLIC_KEY: 'corta' })),
    ).toContain('VAPID_PUBLIC_KEY');
  });

  it.each([
    'avisos@vigilia.cl',
    'mailto:sin-arroba.cl',
    'mailto:a@b',
    'http://vigilia.example.cl',
    'https://localhost/contacto',
    'https://127.0.0.1/contacto',
    'https://user:pass@vigilia.example.cl',
    'ftp://vigilia.example.cl',
    `mailto:${'a'.repeat(300)}@x.cl`,
  ])('el contacto %s no es válido (mailto: o URL https pública)', (subject) => {
    expect(issuesOf(validEnv({ ...VAPID, VAPID_SUBJECT: subject }))).toContain(
      'VAPID_SUBJECT',
    );
  });

  it('backend/.env.example documenta las tres variables, vacías (sin claves reales)', () => {
    const example = readFileSync(
      join(__dirname, '..', '..', '.env.example'),
      'utf8',
    );
    for (const name of [
      'VAPID_PUBLIC_KEY',
      'VAPID_PRIVATE_KEY',
      'VAPID_SUBJECT',
    ]) {
      expect(example).toMatch(new RegExp(`^${name}=$`, 'm'));
    }
  });
});

describe('topes de espera de la conexión a Postgres (DB_*_TIMEOUT_MS)', () => {
  const NAMES_MS = [
    'DB_LOCK_TIMEOUT_MS',
    'DB_STATEMENT_TIMEOUT_MS',
    'DB_IDLE_IN_TRANSACTION_TIMEOUT_MS',
  ] as const;

  it('son opcionales (ausentes o vacíos)', () => {
    expect(() => validateEnv(validEnv())).not.toThrow();
    expect(() =>
      validateEnv(
        validEnv(Object.fromEntries(NAMES_MS.map((name) => [name, '  ']))),
      ),
    ).not.toThrow();
  });

  it.each(NAMES_MS)('%s acepta 0 (sin tope), un valor y el máximo', (name) => {
    for (const value of ['0', '15000', '3600000']) {
      expect(() => validateEnv(validEnv({ [name]: value }))).not.toThrow();
    }
  });

  it.each(NAMES_MS)(
    '%s rechaza negativos, decimales, texto y más del máximo',
    (name) => {
      for (const value of ['-1', '1.5', 'abc', '3600001']) {
        expect(() => validateEnv(validEnv({ [name]: value }))).toThrow(name);
      }
    },
  );
});

/**
 * Workers de visión leyendo del MediaMTX central (WORKERS_READ_FROM_MEDIAMTX):
 * el secreto del usuario `vigilia-vision` es obligatorio con el interruptor
 * encendido y distinto del del backend.
 */
describe('WORKERS_READ_FROM_MEDIAMTX / MEDIAMTX_VISION_SECRET / MEDIAMTX_RTSP_URL', () => {
  const AUTH_SECRET = 'Hq4Vt8Zm2Lc7Rx1Nw5Kp9Bd3Fs6Gy0JaTe';
  const VISION_SECRET = 'Vq8Zt3Lm6Rx1Nw5Kp9Bd2Fs7Gy4JaTeUo';
  const ON = {
    WORKERS_READ_FROM_MEDIAMTX: 'true',
    MEDIAMTX_AUTH_SECRET: AUTH_SECRET,
    CAMERAS_REGISTER_IN_MEDIAMTX: 'true',
    MEDIAMTX_VISION_ALLOWED_IPS: '172.30.0.20',
  };

  it('con el interruptor encendido MEDIAMTX_VISION_ALLOWED_IPS es obligatoria', () => {
    const env = { ...ON, MEDIAMTX_VISION_SECRET: VISION_SECRET };
    for (const value of [undefined, '', '   ']) {
      expect(() =>
        validateEnv(validEnv({ ...env, MEDIAMTX_VISION_ALLOWED_IPS: value })),
      ).toThrow(
        /MEDIAMTX_VISION_ALLOWED_IPS: es obligatoria cuando WORKERS_READ_FROM_MEDIAMTX=true/,
      );
    }
    expect(() =>
      validateEnv(
        validEnv({ ...env, MEDIAMTX_VISION_ALLOWED_IPS: 'lpr.local' }),
      ),
    ).toThrow(/MEDIAMTX_VISION_ALLOWED_IPS: debe ser una lista de IPs/);
    expect(() => validateEnv(validEnv(env))).not.toThrow();
  });

  it('apagado, MEDIAMTX_VISION_ALLOWED_IPS es opcional (pero si viene debe ser una lista de IPs)', () => {
    expect(() => validateEnv(validEnv())).not.toThrow();
    expect(() =>
      validateEnv(validEnv({ MEDIAMTX_VISION_ALLOWED_IPS: '10.0.0.5, ::1' })),
    ).not.toThrow();
    expect(() =>
      validateEnv(validEnv({ MEDIAMTX_VISION_ALLOWED_IPS: '10.0.0.0/24' })),
    ).toThrow(/MEDIAMTX_VISION_ALLOWED_IPS/);
  });

  describe('en producción', () => {
    const PROD = {
      ...ON,
      MEDIAMTX_VISION_SECRET: VISION_SECRET,
      NODE_ENV: 'production',
      MEDIAMTX_AUTH_ALLOWED_IPS: '172.30.0.10',
    };

    it('acepta la IP del contenedor lpr', () => {
      expect(() => validateEnv(validEnv(PROD))).not.toThrow();
    });

    it.each([
      '127.0.0.1',
      '::1',
      '127.0.0.5',
      '172.30.0.20, 127.0.0.1',
      '::ffff:127.0.0.1',
    ])('rechaza loopback (%s)', (value) => {
      expect(() =>
        validateEnv(validEnv({ ...PROD, MEDIAMTX_VISION_ALLOWED_IPS: value })),
      ).toThrow(/MEDIAMTX_VISION_ALLOWED_IPS: no puede incluir loopback/);
    });

    it('rechaza solaparse con MEDIAMTX_AUTH_ALLOWED_IPS (la IP de MediaMTX)', () => {
      expect(() =>
        validateEnv(
          validEnv({
            ...PROD,
            MEDIAMTX_VISION_ALLOWED_IPS: '172.30.0.20, 172.30.0.10',
          }),
        ),
      ).toThrow(
        /MEDIAMTX_VISION_ALLOWED_IPS: no puede incluir ninguna IP de MEDIAMTX_AUTH_ALLOWED_IPS/,
      );
    });

    it('sin MEDIAMTX_AUTH_ALLOWED_IPS el default es loopback: no se solapa con una IP de contenedor', () => {
      const { MEDIAMTX_AUTH_ALLOWED_IPS: _omit, ...rest } = PROD;
      void _omit;
      expect(() => validateEnv(validEnv(rest))).not.toThrow();
    });

    it('fuera de producción sí se permite loopback (desarrollo)', () => {
      expect(() =>
        validateEnv(
          validEnv({
            ...PROD,
            NODE_ENV: 'development',
            MEDIAMTX_VISION_ALLOWED_IPS: '127.0.0.1',
          }),
        ),
      ).not.toThrow();
    });
  });

  it('apagado por defecto: nada de esto es obligatorio', () => {
    expect(() => validateEnv(validEnv())).not.toThrow();
    expect(() =>
      validateEnv(
        validEnv({
          WORKERS_READ_FROM_MEDIAMTX: 'false',
          MEDIAMTX_VISION_SECRET: '  ',
          MEDIAMTX_RTSP_URL: ' ',
        }),
      ),
    ).not.toThrow();
  });

  it('encendido sin MEDIAMTX_VISION_SECRET: el arranque falla con un error claro', () => {
    expect(() => validateEnv(validEnv(ON))).toThrow(
      /MEDIAMTX_VISION_SECRET: es obligatoria cuando WORKERS_READ_FROM_MEDIAMTX=true/,
    );
    expect(() =>
      validateEnv(validEnv({ ...ON, MEDIAMTX_VISION_SECRET: '   ' })),
    ).toThrow(/MEDIAMTX_VISION_SECRET: es obligatoria/);
  });

  it('encendido con un secreto real y distinto: ok', () => {
    expect(() =>
      validateEnv(validEnv({ ...ON, MEDIAMTX_VISION_SECRET: VISION_SECRET })),
    ).not.toThrow();
  });

  it('encendido con el MISMO secreto que MEDIAMTX_AUTH_SECRET: se rechaza', () => {
    expect(() =>
      validateEnv(validEnv({ ...ON, MEDIAMTX_VISION_SECRET: AUTH_SECRET })),
    ).toThrow(
      /MEDIAMTX_VISION_SECRET: debe ser distinta de MEDIAMTX_AUTH_SECRET/,
    );
  });

  it.each([
    [
      'hex de 64 (openssl rand -hex 32)',
      'a'.repeat(32) + '0123456789abcdef'.repeat(2),
    ],
    ['base64url', 'Vq8Zt3Lm6Rx1Nw5Kp9Bd2Fs7Gy4JaTe_-Uo'],
  ])('MEDIAMTX_VISION_SECRET acepta %s', (_label, secret) => {
    expect(() =>
      validateEnv(validEnv({ ...ON, MEDIAMTX_VISION_SECRET: secret })),
    ).not.toThrow();
  });

  it.each([
    ['/', 'Vq8Zt3Lm6Rx1Nw5Kp9Bd2Fs7Gy4JaTe/Uo'],
    ['+', 'Vq8Zt3Lm6Rx1Nw5Kp9Bd2Fs7Gy4JaTe+Uo'],
    ['=', 'Vq8Zt3Lm6Rx1Nw5Kp9Bd2Fs7Gy4JaTeUo='],
    ['@', 'Vq8Zt3Lm6Rx1Nw5Kp9Bd2Fs7Gy4JaTe@Uo'],
    [':', 'Vq8Zt3Lm6Rx1Nw5Kp9Bd2Fs7Gy4JaTe:Uo'],
    ['%', 'Vq8Zt3Lm6Rx1Nw5Kp9Bd2Fs7Gy4JaTe%Uo'],
    ['espacio', 'Vq8Zt3Lm6Rx1Nw5Kp9Bd2Fs7 Gy4JaTeUo'],
  ])(
    'MEDIAMTX_VISION_SECRET rechaza el carácter %s sin imprimir el valor',
    (_c, secret) => {
      const message = captureError(() =>
        validateEnv(validEnv({ ...ON, MEDIAMTX_VISION_SECRET: secret })),
      );
      expect(message).toMatch(
        /MEDIAMTX_VISION_SECRET: .*\[A-Za-z0-9_-\]|MEDIAMTX_VISION_SECRET: solo puede tener/,
      );
      expect(message).toContain('openssl rand -hex 32');
      expect(message).not.toContain(secret);
    },
  );

  it('WORKERS_READ_FROM_MEDIAMTX=true exige CAMERAS_REGISTER_IN_MEDIAMTX=true', () => {
    const env = { ...ON, MEDIAMTX_VISION_SECRET: VISION_SECRET };
    for (const value of [undefined, 'false', '', 'no']) {
      const overrides: Record<string, unknown> = { ...env };
      if (value === undefined)
        overrides.CAMERAS_REGISTER_IN_MEDIAMTX = undefined;
      else overrides.CAMERAS_REGISTER_IN_MEDIAMTX = value;
      expect(() => validateEnv(validEnv(overrides))).toThrow(
        /CAMERAS_REGISTER_IN_MEDIAMTX: debe ser "true" cuando WORKERS_READ_FROM_MEDIAMTX=true/,
      );
    }
    expect(() =>
      validateEnv(validEnv({ ...env, CAMERAS_REGISTER_IN_MEDIAMTX: 'TRUE' })),
    ).not.toThrow();
  });

  it('con el interruptor apagado no exige el registro automático', () => {
    expect(() =>
      validateEnv(
        validEnv({
          WORKERS_READ_FROM_MEDIAMTX: 'false',
          CAMERAS_REGISTER_IN_MEDIAMTX: 'false',
        }),
      ),
    ).not.toThrow();
  });

  it('un secreto corto o de ejemplo se rechaza sin imprimirlo (aunque el interruptor esté apagado)', () => {
    const weak = 'corto-pero-real-123';
    const message = captureError(() =>
      validateEnv(validEnv({ MEDIAMTX_VISION_SECRET: weak })),
    );
    expect(message).toMatch(/MEDIAMTX_VISION_SECRET: .*32 caracteres/);
    expect(message).not.toContain(weak);
    expect(() =>
      validateEnv(
        validEnv({
          MEDIAMTX_VISION_SECRET:
            'change-me-generate-with-openssl-rand-base64-32',
        }),
      ),
    ).toThrow(/MEDIAMTX_VISION_SECRET: .*placeholder/);
  });

  it.each(['true', 'false'])(
    'CAMERAS_PREVIEW_SUB_STREAM acepta %s',
    (value) => {
      expect(() =>
        validateEnv(validEnv({ CAMERAS_PREVIEW_SUB_STREAM: value })),
      ).not.toThrow();
    },
  );

  it('CAMERAS_PREVIEW_SUB_STREAM es opcional (default true) y en blanco cuenta como ausente', () => {
    expect(() => validateEnv(validEnv({}))).not.toThrow();
    for (const value of [undefined, '', '   ']) {
      expect(() =>
        validateEnv(validEnv({ CAMERAS_PREVIEW_SUB_STREAM: value })),
      ).not.toThrow();
    }
  });

  it.each(['yes', '1', 'TRUE', 'on', 'si'])(
    'CAMERAS_PREVIEW_SUB_STREAM rechaza %p',
    (value) => {
      expect(() =>
        validateEnv(validEnv({ CAMERAS_PREVIEW_SUB_STREAM: value })),
      ).toThrow(/CAMERAS_PREVIEW_SUB_STREAM: debe ser "true" o "false"/);
    },
  );

  it('CAMERAS_PREVIEW_SUB_STREAM=true sin CAMERAS_REGISTER_IN_MEDIAMTX no hace fallar el arranque', () => {
    expect(() =>
      validateEnv(
        validEnv({
          CAMERAS_PREVIEW_SUB_STREAM: 'true',
          CAMERAS_REGISTER_IN_MEDIAMTX: undefined,
        }),
      ),
    ).not.toThrow();
  });

  it('WORKERS_READ_FROM_MEDIAMTX solo acepta true o false', () => {
    expect(() =>
      validateEnv(validEnv({ WORKERS_READ_FROM_MEDIAMTX: 'yes' })),
    ).toThrow(/WORKERS_READ_FROM_MEDIAMTX: debe ser "true" o "false"/);
  });

  it.each([
    'rtsp://mediamtx:8554',
    'rtsp://mediamtx:8554/',
    'rtsp://127.0.0.1:8554',
    'rtsp://mediamtx',
  ])('MEDIAMTX_RTSP_URL acepta %s', (value) => {
    expect(() =>
      validateEnv(validEnv({ MEDIAMTX_RTSP_URL: value })),
    ).not.toThrow();
  });

  it.each([
    'mediamtx:8554',
    'http://mediamtx:8554',
    'rtsps://mediamtx:8322',
    'rtsp://user:pass@mediamtx:8554',
    'rtsp://user@mediamtx:8554',
    'rtsp://mediamtx:8554/porton',
    'rtsp://mediamtx:8554?x=1',
    'rtsp://mediamtx:8554#frag',
    'rtsp://',
    'rtsp://media mtx:8554',
  ])('MEDIAMTX_RTSP_URL rechaza %p', (value) => {
    expect(() => validateEnv(validEnv({ MEDIAMTX_RTSP_URL: value }))).toThrow(
      /MEDIAMTX_RTSP_URL/,
    );
  });
});

describe('normalizeIp con zona IPv6', () => {
  it.each(['fe80::1%eth0', 'fe80::1%0', '::1%lo', ' FE80::1%eth0 '])(
    '%p devuelve null (no lanza)',
    (value) => {
      expect(() => normalizeIp(value)).not.toThrow();
      expect(normalizeIp(value)).toBeNull();
    },
  );

  it('no cambia el resultado de los demás casos', () => {
    expect(normalizeIp('127.0.0.1')).toBe('127.0.0.1');
    expect(normalizeIp('::ffff:127.0.0.1')).toBe('127.0.0.1');
    expect(normalizeIp('0:0:0:0:0:0:0:1')).toBe('::1');
    expect(normalizeIp('FE80:0:0:0:0:0:0:1')).toBe('fe80::1');
    expect(normalizeIp('mediamtx')).toBeNull();
    expect(normalizeIp('')).toBeNull();
  });

  it('una IP con zona en una lista de IPs es un error de validación, no una excepción', () => {
    expect(() =>
      validateEnv(validEnv({ MEDIAMTX_AUTH_ALLOWED_IPS: 'fe80::1%eth0' })),
    ).toThrow(/MEDIAMTX_AUTH_ALLOWED_IPS: debe ser una lista de IPs/);
    expect(() => parseMediamtxAuthAllowedIps('fe80::1%eth0')).toThrow(
      /lista de IPs/,
    );
  });
});

describe('OPENAI_LIVE_* (voz Live del kiosko)', () => {
  it('sin variables, los defaults son los de la brief', () => {
    expect(parseOpenAiLiveConfig({})).toEqual({
      model: 'gpt-live-1',
      voice: 'calandria',
      delegateModel: 'gpt-6-luna',
      maxCallSeconds: 360,
      hangupDelayMs: 6000,
      residentWaitSeconds: 180,
      connectDeadlineSeconds: 30,
      postOutcomeIdleSeconds: 12,
      postOutcomeMaxSeconds: 90,
      delegationStallSeconds: 6,
    });
    expect(parseOpenAiLiveConfig({ OPENAI_LIVE_MODEL: '  ' }).model).toBe(
      'gpt-live-1',
    );
  });

  it('lee los valores configurados', () => {
    expect(
      parseOpenAiLiveConfig({
        OPENAI_LIVE_MODEL: 'gpt-live-2',
        OPENAI_LIVE_VOICE: 'cedar',
        OPENAI_LIVE_DELEGATE_MODEL: 'gpt-6-sol',
        OPENAI_LIVE_MAX_CALL_SECONDS: '600',
        OPENAI_LIVE_HANGUP_DELAY_MS: '0',
        OPENAI_LIVE_RESIDENT_WAIT_SECONDS: '120',
        OPENAI_LIVE_CONNECT_DEADLINE_SECONDS: '45',
        OPENAI_LIVE_POST_OUTCOME_IDLE_SECONDS: '60',
        OPENAI_LIVE_POST_OUTCOME_MAX_SECONDS: '200',
        OPENAI_LIVE_DELEGATION_STALL_SECONDS: '10',
      }),
    ).toEqual({
      model: 'gpt-live-2',
      voice: 'cedar',
      delegateModel: 'gpt-6-sol',
      maxCallSeconds: 600,
      hangupDelayMs: 0,
      residentWaitSeconds: 120,
      connectDeadlineSeconds: 45,
      postOutcomeIdleSeconds: 60,
      postOutcomeMaxSeconds: 200,
      delegationStallSeconds: 10,
    });
  });

  it('validateEnv acepta valores válidos y vacíos', () => {
    expect(() =>
      validateEnv(
        validEnv({
          OPENAI_LIVE_MODEL: 'gpt-live-1',
          OPENAI_LIVE_VOICE: '',
          OPENAI_LIVE_MAX_CALL_SECONDS: '360',
          OPENAI_LIVE_HANGUP_DELAY_MS: '6000',
          OPENAI_LIVE_RESIDENT_WAIT_SECONDS: '180',
          OPENAI_LIVE_POST_OUTCOME_IDLE_SECONDS: '30',
          OPENAI_LIVE_POST_OUTCOME_MAX_SECONDS: '120',
          OPENAI_LIVE_DELEGATION_STALL_SECONDS: '6',
        }),
      ),
    ).not.toThrow();
  });

  it.each([
    ['OPENAI_LIVE_MODEL', 'gpt live 1'],
    ['OPENAI_LIVE_VOICE', 'marin; drop'],
    ['OPENAI_LIVE_DELEGATE_MODEL', 'x'.repeat(65)],
    ['OPENAI_LIVE_MAX_CALL_SECONDS', '10'],
    ['OPENAI_LIVE_MAX_CALL_SECONDS', '99999'],
    ['OPENAI_LIVE_MAX_CALL_SECONDS', 'abc'],
    ['OPENAI_LIVE_HANGUP_DELAY_MS', '-1'],
    ['OPENAI_LIVE_HANGUP_DELAY_MS', '60001'],
    ['OPENAI_LIVE_RESIDENT_WAIT_SECONDS', '5'],
    ['OPENAI_LIVE_RESIDENT_WAIT_SECONDS', '1801'],
    ['OPENAI_LIVE_CONNECT_DEADLINE_SECONDS', '4'],
    ['OPENAI_LIVE_CONNECT_DEADLINE_SECONDS', '301'],
    ['OPENAI_LIVE_POST_OUTCOME_IDLE_SECONDS', '4'],
    ['OPENAI_LIVE_POST_OUTCOME_IDLE_SECONDS', '121'],
    ['OPENAI_LIVE_POST_OUTCOME_IDLE_SECONDS', 'abc'],
    ['OPENAI_LIVE_POST_OUTCOME_MAX_SECONDS', '29'],
    ['OPENAI_LIVE_POST_OUTCOME_MAX_SECONDS', '301'],
    ['OPENAI_LIVE_DELEGATION_STALL_SECONDS', '2'],
    ['OPENAI_LIVE_DELEGATION_STALL_SECONDS', '21'],
    ['OPENAI_LIVE_DELEGATION_STALL_SECONDS', 'abc'],
  ])('rechaza %s=%p nombrando la variable', (name, value) => {
    expect(() => validateEnv(validEnv({ [name]: value }))).toThrow(
      new RegExp(name),
    );
  });

  describe('validación cruzada', () => {
    it.each([
      [
        'connect == max call',
        {
          OPENAI_LIVE_MAX_CALL_SECONDS: '60',
          OPENAI_LIVE_CONNECT_DEADLINE_SECONDS: '60',
        },
        /OPENAI_LIVE_CONNECT_DEADLINE_SECONDS.*OPENAI_LIVE_MAX_CALL_SECONDS/,
      ],
      [
        'connect > max call (max call mínimo contra el default de connect)',
        { OPENAI_LIVE_MAX_CALL_SECONDS: '30' },
        /OPENAI_LIVE_CONNECT_DEADLINE_SECONDS.*OPENAI_LIVE_MAX_CALL_SECONDS/,
      ],
      [
        'idle > post-outcome max',
        {
          OPENAI_LIVE_POST_OUTCOME_IDLE_SECONDS: '100',
          OPENAI_LIVE_POST_OUTCOME_MAX_SECONDS: '60',
        },
        /OPENAI_LIVE_POST_OUTCOME_IDLE_SECONDS.*OPENAI_LIVE_POST_OUTCOME_MAX_SECONDS/,
      ],
    ])('rechaza (fail-closed): %s', (_label, env, message) => {
      expect(() => parseOpenAiLiveConfig(env)).toThrow(message);
      expect(() => validateEnv(validEnv(env))).toThrow(message);
    });

    it('acepta los bordes válidos: connect = max - 1 e idle = post-outcome max', () => {
      const env = {
        OPENAI_LIVE_MAX_CALL_SECONDS: '60',
        OPENAI_LIVE_CONNECT_DEADLINE_SECONDS: '59',
        OPENAI_LIVE_POST_OUTCOME_IDLE_SECONDS: '60',
        OPENAI_LIVE_POST_OUTCOME_MAX_SECONDS: '60',
      };
      expect(parseOpenAiLiveConfig(env)).toMatchObject({
        maxCallSeconds: 60,
        connectDeadlineSeconds: 59,
        postOutcomeIdleSeconds: 60,
        postOutcomeMaxSeconds: 60,
      });
      expect(() => validateEnv(validEnv(env))).not.toThrow();
    });
  });

  it('parseOpenAiLiveConfig también lanza ante un valor inválido (fail-closed)', () => {
    expect(() =>
      parseOpenAiLiveConfig({ OPENAI_LIVE_MAX_CALL_SECONDS: '5' }),
    ).toThrow(/OPENAI_LIVE_MAX_CALL_SECONDS/);
    expect(() => parseOpenAiLiveConfig({ OPENAI_LIVE_VOICE: 'a b' })).toThrow(
      /OPENAI_LIVE_VOICE/,
    );
  });
});

describe('aprendizaje de cámara (precisión facial)', () => {
  it.each([
    ['FACE_CAMERA_LEARNING_MIN_CONSENT_VERSION', '2.0', true],
    ['FACE_CAMERA_LEARNING_MIN_CONSENT_VERSION', '2.1', true],
    ['FACE_CAMERA_LEARNING_MIN_CONSENT_VERSION', '', true],
    ['FACE_CAMERA_LEARNING_MIN_CONSENT_VERSION', 'dos', false],
    ['FACE_CAMERA_LEARNING_MIN_CONSENT_VERSION', '2.x', false],
    ['FACE_CAMERA_LEARNING_MIN_SIMILARITY', '0.30', true],
    ['FACE_CAMERA_LEARNING_MIN_SIMILARITY', '1', true],
    ['FACE_CAMERA_LEARNING_MIN_SIMILARITY', '0', true],
    ['FACE_CAMERA_LEARNING_MIN_SIMILARITY', '1.5', false],
    ['FACE_CAMERA_LEARNING_MIN_SIMILARITY', '-0.1', false],
    ['FACE_CAMERA_LEARNING_MIN_SIMILARITY', 'alta', false],
    ['FACE_CAMERA_LEARNED_TTL_DAYS', '180', true],
    ['FACE_CAMERA_LEARNED_TTL_DAYS', '0', false],
    ['FACE_CAMERA_LEARNED_TTL_DAYS', '99999', false],
    ['FACE_CAMERA_LEARNING_ENABLED', 'true', true],
    ['FACE_CAMERA_LEARNING_ENABLED', 'si', false],
  ])('%s=%j: válido=%s', (name, value, valid) => {
    const run = () => validateEnv(validEnv({ [name]: value }));
    if (valid) {
      expect(run).not.toThrow();
    } else {
      expect(run).toThrow(name);
    }
  });

  it('el TTL de los vectores de cámara tiene su plazo de retención (default 180 días)', () => {
    expect(parseRetentionDays('FACE_CAMERA_LEARNED_TTL_DAYS', undefined)).toBe(
      180,
    );
  });
});
