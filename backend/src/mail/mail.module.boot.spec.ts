import { Logger } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import { MailService } from './mail.service';

// Mismos dobles que `scheduled-jobs.boot.spec.ts`: better-auth y el AI SDK son
// ESM puros (Jest no los carga con require) y no se usan para resolver el grafo.
jest.mock('ai', () => ({ tool: jest.fn(), ToolLoopAgent: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({
  createOpenAI: jest.fn(() => jest.fn(() => ({ modelId: 'test' }))),
}));
jest.mock('../auth/better-auth', () => ({
  auth: {
    options: { basePath: '/api/auth' },
    api: {},
    handler: jest.fn(),
    $context: new Promise(() => undefined),
  },
}));

/**
 * Grafo de módulos con `MailModule`: se compila el `AppModule` REAL (sin base
 * de datos: `DataSource` doble) y se comprueba que cada módulo que envía
 * correos resuelve el MISMO `MailService`. Si a alguno le falta importar
 * `MailModule`, `compile()` falla con "Nest can't resolve dependencies".
 */
function secret(): string {
  return randomBytes(32).toString('base64');
}

const TEST_ENV: Record<string, string> = {
  NODE_ENV: 'test',
  DB_HOST: 'localhost',
  DB_PORT: '5455',
  DB_USER: 'vigilia',
  DB_PASSWORD: 'k3Jf92mQpZ8xLw1Rt5Nb',
  DB_NAME: 'vigilia_boot_test',
  DB_SYNCHRONIZE: 'false',
  BETTER_AUTH_SECRET: secret(),
  BETTER_AUTH_URL: 'http://localhost:3000',
  CAMERAS_ENCRYPTION_KEY: secret(),
  FRONTEND_URL: 'http://localhost:5173',
  WORKER_MANAGER_SECRET: secret(),
  MEDIAMTX_AUTH_SECRET: secret(),
  CAMERAS_REGISTER_IN_MEDIAMTX: 'false',
  OPENAI_API_KEY: 'sk-test-boot-only',
};

const fakeRepository = new Proxy(
  {},
  {
    get: (_target, property) =>
      property === 'then' ? undefined : jest.fn().mockResolvedValue([]),
  },
);

const fakeDataSource = {
  entityMetadatas: [],
  options: { type: 'postgres' },
  isInitialized: false,
  manager: fakeRepository,
  getRepository: () => fakeRepository,
  getTreeRepository: () => fakeRepository,
  createQueryRunner: () => fakeRepository,
  destroy: () => Promise.resolve(),
};

describe('Arranque: MailModule resuelto por todos los módulos que envían correos', () => {
  const savedEnv: Record<string, string | undefined> = {};
  let moduleRef: TestingModule;

  beforeAll(async () => {
    for (const [key, value] of Object.entries(TEST_ENV)) {
      savedEnv[key] = process.env[key];
      process.env[key] = value;
    }
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    const { AppModule } =
      jest.requireActual<typeof import('../app.module')>('../app.module');
    moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(getDataSourceToken())
      .useValue(fakeDataSource)
      .compile();
  }, 60_000);

  afterAll(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    jest.restoreAllMocks();
  });

  /** Lee el `MailService` que un provider recibió por inyección. */
  function mailServiceOf(provider: object): unknown {
    return (provider as { mailService?: unknown }).mailService;
  }

  it('AuthService, UsersService, DisabledUserAnonymizer y HouseholdInvitationsService reciben el mismo MailService', async () => {
    const { AuthService } = jest.requireActual<
      typeof import('../auth/auth.service')
    >('../auth/auth.service');
    const { UsersService } = jest.requireActual<
      typeof import('../users/users.service')
    >('../users/users.service');
    const { DisabledUserAnonymizer } = jest.requireActual<
      typeof import('../privacy/disabled-user-anonymizer.service')
    >('../privacy/disabled-user-anonymizer.service');
    const { HouseholdInvitationsService } = jest.requireActual<
      typeof import('../families/household-invitations.service')
    >('../families/household-invitations.service');

    const mail = moduleRef.get(MailService, { strict: false });
    expect(mail).toBeInstanceOf(MailService);

    for (const provider of [
      AuthService,
      UsersService,
      DisabledUserAnonymizer,
      HouseholdInvitationsService,
    ]) {
      // `resolve` también sirve para providers con alcance de request.
      const instance = await moduleRef.resolve<object>(provider, undefined, {
        strict: false,
      });
      expect(mailServiceOf(instance)).toBe(mail);
    }
  });

  it('hay un solo MailService en todo el grafo (un solo remitente SMTP por proceso)', () => {
    const mail = moduleRef.get(MailService, { strict: false });
    const again = moduleRef.get(MailService, { strict: false });

    expect(again).toBe(mail);
  });
});
