import { Test, type TestingModule } from '@nestjs/testing';
import { HttpService } from '@nestjs/axios';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  BadGatewayException,
  ForbiddenException,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DataSource, FindOperator } from 'typeorm';
import { of, throwError } from 'rxjs';
import { StreamsService } from './streams.service';
import { StreamsController } from './streams.controller';
import { CamerasService } from '../cameras/cameras.service';
import { Camera } from '../cameras/entities/camera.entity';
import { Role } from '../roles/entities/role.entity';
import { LogsService } from '../logs/logs.service';
import { MediamtxService } from '../mediamtx/mediamtx.service';
import { WorkerNotifierService } from '../workers/worker-notifier.service';
import { TenantContextService } from '../common/tenant/tenant-context.service';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { createMockRepository } from '../test-utils/mock-repository';
import { classMetadata } from '../test-utils/handler-metadata';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const CAM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAM_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MEDIAMTX_SECRET = 'Hq4Vt8Zm2Lc7Rx1Nw5Kp9Bd3Fs6Gy0JaTe';
const PREVIOUS_MEDIAMTX_SECRET = process.env.MEDIAMTX_AUTH_SECRET;

/** Restaura `MEDIAMTX_AUTH_SECRET` como estaba antes del spec. */
function restoreMediamtxSecret(): void {
  if (PREVIOUS_MEDIAMTX_SECRET === undefined) {
    delete process.env.MEDIAMTX_AUTH_SECRET;
  } else {
    process.env.MEDIAMTX_AUTH_SECRET = PREVIOUS_MEDIAMTX_SECRET;
  }
}

type Where = Record<string, unknown>;

/**
 * Fase 4 · P5.B: `StreamsService` inyectaba `CamerasService` con el token
 * string 'CamerasService', que ningún módulo provee (`@Optional` →
 * `undefined`): el path de MediaMTX salía siempre del string crudo del
 * cliente. Ahora inyecta la clase real y resuelve el path desde la cámara
 * del condominio del actor.
 */
describe('StreamsService — usa el CamerasService real (P5.B)', () => {
  const rows = [
    { id: CAM_A, organizationId: ORG_A, mountPath: 'porton-a' },
    { id: CAM_B, organizationId: ORG_B, mountPath: 'porton-b' },
  ] as Camera[];
  let post: jest.Mock;
  let ctx: TenantContext;
  let service: StreamsService;
  let moduleRef: TestingModule;

  afterEach(() => {
    restoreMediamtxSecret();
  });

  beforeEach(async () => {
    process.env.MEDIAMTX_AUTH_SECRET = MEDIAMTX_SECRET;
    ctx = { organizationId: ORG_A, isSuperAdmin: false };
    post = jest.fn(() => of({ status: 201, data: 'v=0 answer' }));
    const cameraRepository = createMockRepository<Camera>();
    cameraRepository.findOne.mockImplementation((options: { where: Where }) =>
      Promise.resolve(
        rows.find((row) =>
          Object.entries(options.where).every(([key, expected]) =>
            expected instanceof FindOperator
              ? false
              : (row as unknown as Where)[key] === expected,
          ),
        ) ?? null,
      ),
    );

    moduleRef = await Test.createTestingModule({
      providers: [
        StreamsService,
        CamerasService,
        { provide: getRepositoryToken(Camera), useValue: cameraRepository },
        {
          provide: getRepositoryToken(Role),
          useValue: createMockRepository<Role>(),
        },
        {
          provide: TenantContextService,
          useValue: { getContext: () => Promise.resolve(ctx) },
        },
        { provide: HttpService, useValue: { post } },
        {
          provide: LogsService,
          useValue: { log: jest.fn().mockResolvedValue(undefined) },
        },
        { provide: MediamtxService, useValue: {} },
        { provide: DataSource, useValue: {} },
        { provide: WorkerNotifierService, useValue: {} },
      ],
    }).compile();

    service = await moduleRef.resolve(StreamsService);
  });

  it('declara la CLASE CamerasService como dependencia (no un token string)', () => {
    const paramTypes = classMetadata(
      StreamsService,
      'design:paramtypes',
    ) as unknown[];
    expect(paramTypes).toContain(CamerasService);
    const customTokens = classMetadata(StreamsService, 'self:paramtypes') as
      | Array<{ param: unknown }>
      | undefined;
    expect(customTokens ?? []).not.toContainEqual(
      expect.objectContaining({ param: 'CamerasService' }),
    );
  });

  it('cámara pedida por id: negocia con el mountPath de ESA cámara', async () => {
    await expect(
      service.forwardOfferToMediaMtx('v=0 offer', CAM_A),
    ).resolves.toEqual({
      answer: 'v=0 answer',
      quality: 'main',
      resource: null,
    });

    expect(post).toHaveBeenCalledWith(
      expect.stringMatching(/\/porton-a\/whep$/),
      'v=0 offer',
      expect.any(Object),
    );
  });

  it('cámara de otro condominio -> 404 sin contactar a MediaMTX', async () => {
    await expect(
      service.forwardOfferToMediaMtx('v=0 offer', CAM_B),
    ).rejects.toThrow(NotFoundException);
    expect(post).not.toHaveBeenCalled();
  });

  it('un path que no es una cámara -> 404 (antes se reenviaba tal cual a MediaMTX)', async () => {
    await expect(
      service.forwardOfferToMediaMtx('v=0 offer', 'porton-b'),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.forwardOfferToMediaMtx('v=0 offer', 'cualquier/path'),
    ).rejects.toThrow(NotFoundException);
    expect(post).not.toHaveBeenCalled();
  });

  /**
   * Fase 4 · P6.M (D14): MediaMTX corre con `authMethod: http`; el forward se
   * identifica con Basic `vigilia-backend:<MEDIAMTX_AUTH_SECRET>`.
   */
  it('manda Authorization: Basic vigilia-backend:<MEDIAMTX_AUTH_SECRET> y Content-Type SDP', async () => {
    await service.forwardOfferToMediaMtx('v=0 offer', CAM_A);

    const [, , config] = post.mock.calls[0] as [
      string,
      string,
      { headers: Record<string, string> },
    ];
    expect(config.headers['Content-Type']).toBe('application/sdp');
    const authorization = config.headers.Authorization;
    expect(authorization).toMatch(/^Basic /);
    expect(
      Buffer.from(authorization.slice('Basic '.length), 'base64').toString(
        'utf8',
      ),
    ).toBe(`vigilia-backend:${MEDIAMTX_SECRET}`);
  });

  it('sin MEDIAMTX_AUTH_SECRET -> 503 sin contactar a MediaMTX (fail-closed)', async () => {
    delete process.env.MEDIAMTX_AUTH_SECRET;
    // El secreto se lee al construir el servicio: instancia nueva, mismas
    // dependencias.
    const fresh = new StreamsService(
      moduleRef.get(HttpService),
      moduleRef.get(LogsService),
      await moduleRef.resolve(CamerasService),
      moduleRef.get(MediamtxService),
    );

    await expect(
      fresh.forwardOfferToMediaMtx('v=0 offer', CAM_A),
    ).rejects.toThrow(ServiceUnavailableException);
    expect(post).not.toHaveBeenCalled();
  });
});

/** Error de axios con la respuesta de MediaMTX (forma que mira `isAxiosError`). */
function axiosError(status: number, data: unknown): Error {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status, data },
  });
}

/**
 * Fase 4 · P6.M (corrección QA): tras reiniciar MediaMTX los paths se
 * pierden. Si WHEP responde "is not configured", se re-registra la cámara
 * (acotada al condominio) y se reintenta UNA vez; el motivo de MediaMTX
 * (redactado) va al log.
 */
describe('StreamsService — recuperación tras reiniciar MediaMTX', () => {
  const previousEnv = { ...process.env };
  let post: jest.Mock;
  let camerasService: {
    getWhepPaths: jest.Mock;
    reregisterInMediamtx: jest.Mock;
  };
  let mediamtxService: { waitForPathReady: jest.Mock };
  let logLines: string[];
  let service: StreamsService;

  const NOT_CONFIGURED = axiosError(
    400,
    JSON.stringify({ error: "path 'porton-a' is not configured" }),
  );

  beforeEach(() => {
    process.env.MEDIAMTX_AUTH_SECRET = MEDIAMTX_SECRET;
    process.env.CAMERAS_REGISTER_IN_MEDIAMTX = 'true';
    post = jest.fn();
    camerasService = {
      getWhepPaths: jest
        .fn()
        .mockResolvedValue({ mountPath: 'porton-a', subMountPath: null }),
      reregisterInMediamtx: jest.fn().mockResolvedValue(true),
    };
    mediamtxService = { waitForPathReady: jest.fn().mockResolvedValue(true) };
    logLines = [];
    for (const level of ['log', 'warn', 'error'] as const) {
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((message: unknown) => {
          logLines.push(String(message));
        });
    }
    service = new StreamsService(
      { post } as unknown as HttpService,
      { log: jest.fn().mockResolvedValue(undefined) } as unknown as LogsService,
      camerasService as unknown as CamerasService,
      mediamtxService as unknown as MediamtxService,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...previousEnv };
  });

  it('"is not configured" -> re-registra la cámara, espera el stream y reintenta una vez', async () => {
    post
      .mockReturnValueOnce(throwError(() => NOT_CONFIGURED))
      .mockReturnValueOnce(of({ status: 201, data: 'v=0 answer' }));

    await expect(
      service.forwardOfferToMediaMtx('v=0 offer', CAM_A),
    ).resolves.toEqual({
      answer: 'v=0 answer',
      quality: 'main',
      resource: null,
    });

    expect(camerasService.reregisterInMediamtx).toHaveBeenCalledWith(CAM_A);
    expect(mediamtxService.waitForPathReady).toHaveBeenCalledWith('porton-a');
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('si el reintento también falla -> 500, sin un tercer intento', async () => {
    post.mockReturnValue(throwError(() => NOT_CONFIGURED));

    await expect(
      service.forwardOfferToMediaMtx('v=0 offer', CAM_A),
    ).rejects.toThrow(InternalServerErrorException);
    expect(post).toHaveBeenCalledTimes(2);
    expect(logLines.join('\n')).toContain('is not configured');
  });

  it('no se pudo re-registrar -> 500 sin reintentar', async () => {
    camerasService.reregisterInMediamtx.mockResolvedValue(false);
    post.mockReturnValue(throwError(() => NOT_CONFIGURED));

    await expect(
      service.forwardOfferToMediaMtx('v=0 offer', CAM_A),
    ).rejects.toThrow(InternalServerErrorException);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('con el registro de cámaras desactivado no re-registra', async () => {
    process.env.CAMERAS_REGISTER_IN_MEDIAMTX = 'false';
    post.mockReturnValue(throwError(() => NOT_CONFIGURED));

    await expect(
      service.forwardOfferToMediaMtx('v=0 offer', CAM_A),
    ).rejects.toThrow(InternalServerErrorException);
    expect(camerasService.reregisterInMediamtx).not.toHaveBeenCalled();
  });

  it('otro error (p. ej. sin stream) no re-registra; responde 503 y loguea el motivo', async () => {
    post.mockReturnValue(
      throwError(() =>
        axiosError(
          404,
          JSON.stringify({
            error: "no stream is available on path 'porton-a'",
          }),
        ),
      ),
    );

    await expect(
      service.forwardOfferToMediaMtx('v=0 offer', CAM_A),
    ).rejects.toThrow(ServiceUnavailableException);
    expect(camerasService.reregisterInMediamtx).not.toHaveBeenCalled();
    expect(logLines.join('\n')).toMatch(
      /status=404 error="no stream is available on path 'porton-a'"/,
    );
  });

  it('el motivo logueado no lleva la fuente ni credenciales', async () => {
    post.mockReturnValue(
      throwError(() =>
        axiosError(
          400,
          JSON.stringify({
            error: "invalid source: 'rtsp://admin:Sup3rSecreta@10.0.0.5/s'",
          }),
        ),
      ),
    );

    await expect(
      service.forwardOfferToMediaMtx('v=0 offer', CAM_A),
    ).rejects.toThrow(InternalServerErrorException);
    expect(logLines.join('\n')).not.toMatch(/Sup3rSecreta|admin:/);
    expect(logLines.join('\n')).toContain("invalid source: '[redacted]'");
  });
});

describe('StreamsController.whep — usa la cámara autorizada por CameraViewGuard', () => {
  it('negocia con la cámara del guard, no con el string crudo del body', async () => {
    const forwardOfferToMediaMtx = jest
      .fn()
      .mockResolvedValue({ answer: 'v=0 answer', quality: 'main' });
    const controller = new StreamsController({
      forwardOfferToMediaMtx,
    } as unknown as StreamsService);

    await expect(
      controller.whep(
        { offer: 'v=0 offer', cameraMount: 'string-del-cliente' },
        { authorizedCamera: { id: CAM_A, mountPath: 'porton-a' } },
      ),
    ).resolves.toEqual({ answer: 'v=0 answer', quality: 'main' });
    expect(forwardOfferToMediaMtx).toHaveBeenCalledWith(
      'v=0 offer',
      CAM_A,
      'main',
    );
  });

  it('pasa la calidad pedida y responde la calidad servida (puede ser main aunque se pida sub)', async () => {
    const forwardOfferToMediaMtx = jest
      .fn()
      .mockResolvedValue({ answer: 'v=0 answer', quality: 'main' });
    const controller = new StreamsController({
      forwardOfferToMediaMtx,
    } as unknown as StreamsService);

    await expect(
      controller.whep(
        { offer: 'v=0 offer', cameraMount: 'x', quality: 'sub' },
        { authorizedCamera: { id: CAM_A, mountPath: 'porton-a' } },
      ),
    ).resolves.toEqual({ answer: 'v=0 answer', quality: 'main' });
    expect(forwardOfferToMediaMtx).toHaveBeenCalledWith(
      'v=0 offer',
      CAM_A,
      'sub',
    );
  });

  it('sin cámara autorizada (sin guard) -> 403, fail-closed', async () => {
    const forwardOfferToMediaMtx = jest.fn();
    const controller = new StreamsController({
      forwardOfferToMediaMtx,
    } as unknown as StreamsService);

    await expect(
      controller.whep({ offer: 'v=0', cameraMount: CAM_A }, {}),
    ).rejects.toThrow(ForbiddenException);
    expect(forwardOfferToMediaMtx).not.toHaveBeenCalled();
  });
});

/**
 * Vista previa en sub-stream: `quality: 'sub'` negocia con `<mount>__sub` si la
 * cámara lo tiene; si no, o si el sub falla, se sirve el principal sin error.
 */
describe('StreamsService — calidad sub (vista previa)', () => {
  const previousEnv = { ...process.env };
  let post: jest.Mock;
  let camerasService: {
    getWhepPaths: jest.Mock;
    reregisterInMediamtx: jest.Mock;
  };
  let mediamtxService: { waitForPathReady: jest.Mock };
  let service: StreamsService;

  const urlOf = (call: unknown[]): string => String(call[0]);
  const NOT_CONFIGURED = axiosError(
    400,
    JSON.stringify({ error: "path 'porton-a__sub' is not configured" }),
  );
  const NO_STREAM = axiosError(
    404,
    JSON.stringify({ error: "no stream is available on path 'porton-a__sub'" }),
  );

  beforeEach(() => {
    process.env.MEDIAMTX_AUTH_SECRET = MEDIAMTX_SECRET;
    process.env.CAMERAS_REGISTER_IN_MEDIAMTX = 'true';
    post = jest.fn(() => of({ status: 201, data: 'v=0 answer' }));
    camerasService = {
      getWhepPaths: jest.fn().mockResolvedValue({
        cameraId: CAM_A,
        mountPath: 'porton-a',
        subMountPath: 'porton-a__sub',
      }),
      reregisterInMediamtx: jest.fn().mockResolvedValue(true),
    };
    mediamtxService = { waitForPathReady: jest.fn().mockResolvedValue(true) };
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    service = new StreamsService(
      { post } as unknown as HttpService,
      { log: jest.fn().mockResolvedValue(undefined) } as unknown as LogsService,
      camerasService as unknown as CamerasService,
      mediamtxService as unknown as MediamtxService,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...previousEnv };
  });

  it('quality ausente -> main', async () => {
    await expect(
      service.forwardOfferToMediaMtx('v=0 offer', CAM_A),
    ).resolves.toEqual({
      answer: 'v=0 answer',
      quality: 'main',
      resource: null,
    });
    expect(urlOf(post.mock.calls[0])).toMatch(/\/porton-a\/whep$/);
  });

  it("'main' explícito -> main aunque la cámara tenga compañero", async () => {
    await expect(
      service.forwardOfferToMediaMtx('v=0 offer', CAM_A, 'main'),
    ).resolves.toEqual({
      answer: 'v=0 answer',
      quality: 'main',
      resource: null,
    });
    expect(urlOf(post.mock.calls[0])).toMatch(/\/porton-a\/whep$/);
  });

  it("'sub' con compañero -> negocia con <mount>__sub y responde quality sub", async () => {
    await expect(
      service.forwardOfferToMediaMtx('v=0 offer', CAM_A, 'sub'),
    ).resolves.toEqual({
      answer: 'v=0 answer',
      quality: 'sub',
      resource: null,
    });
    expect(post).toHaveBeenCalledTimes(1);
    expect(urlOf(post.mock.calls[0])).toMatch(/\/porton-a__sub\/whep$/);
  });

  it('devuelve el Location de la sesión servida (solo si es /<path>/whep/<uuid>)', async () => {
    post.mockReturnValueOnce(
      of({
        status: 201,
        data: 'v=0 answer',
        headers: {
          location: '/porton-a__sub/whep/11111111-2222-4333-8444-555555555555',
        },
      }),
    );
    await expect(
      service.forwardOfferToMediaMtx('v=0 offer', CAM_A, 'sub'),
    ).resolves.toEqual({
      answer: 'v=0 answer',
      quality: 'sub',
      resource: '/porton-a__sub/whep/11111111-2222-4333-8444-555555555555',
    });
    post.mockReturnValueOnce(
      of({
        status: 201,
        data: 'v=0 answer',
        headers: { location: 'http://otro/x' },
      }),
    );
    await expect(
      service.forwardOfferToMediaMtx('v=0 offer', CAM_A, 'sub'),
    ).resolves.toMatchObject({ resource: null });
  });

  it('requireSessionResource: sin Location válido -> 502 sin SDP, warn sin el Location', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');
    const leaked = '/otro-path/whep/11111111-2222-4333-8444-555555555555';
    for (const headers of [
      undefined,
      { location: leaked },
      { location: 'http://otro/x' },
    ]) {
      post.mockReturnValueOnce(
        of({ status: 201, data: 'v=0 answer', headers }),
      );
      await expect(
        service.forwardOfferToMediaMtx('v=0 offer', CAM_A, 'sub', {
          requireSessionResource: true,
        }),
      ).rejects.toBeInstanceOf(BadGatewayException);
    }
    const warned = warn.mock.calls.map((call) => String(call[0])).join('\n');
    expect(warned).toMatch(/no devolvió una sesión WHEP válida/);
    expect(warned).not.toContain('11111111-2222');
    expect(warned).not.toContain('http://otro');
  });

  it('requireSessionResource: con Location válido responde igual (también cayendo a main sin sub-stream)', async () => {
    camerasService.getWhepPaths.mockResolvedValue({
      cameraId: CAM_A,
      mountPath: 'porton-a',
      subMountPath: null,
    });
    const location = '/porton-a/whep/11111111-2222-4333-8444-555555555555';
    post.mockReturnValueOnce(
      of({ status: 201, data: 'v=0 answer', headers: { location } }),
    );
    await expect(
      service.forwardOfferToMediaMtx('v=0 offer', CAM_A, 'sub', {
        requireSessionResource: true,
      }),
    ).resolves.toEqual({
      answer: 'v=0 answer',
      quality: 'main',
      resource: location,
    });
  });

  it('sin requireSessionResource (mosaico) un Location ausente no es error', async () => {
    await expect(
      service.forwardOfferToMediaMtx('v=0 offer', CAM_A, 'sub'),
    ).resolves.toMatchObject({ resource: null });
  });

  it("'sub' sin compañero -> principal y quality main, sin error", async () => {
    camerasService.getWhepPaths.mockResolvedValue({
      mountPath: 'porton-a',
      subMountPath: null,
    });

    await expect(
      service.forwardOfferToMediaMtx('v=0 offer', CAM_A, 'sub'),
    ).resolves.toEqual({
      answer: 'v=0 answer',
      quality: 'main',
      resource: null,
    });
    expect(post).toHaveBeenCalledTimes(1);
    expect(urlOf(post.mock.calls[0])).toMatch(/\/porton-a\/whep$/);
  });

  it('path compañero no configurado -> cae a main SIN recuperar el sub (warn con el id de la cámara)', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');
    post
      .mockReturnValueOnce(throwError(() => NOT_CONFIGURED))
      .mockReturnValueOnce(of({ status: 201, data: 'v=0 answer' }));

    await expect(
      service.forwardOfferToMediaMtx('v=0 offer', CAM_A, 'sub'),
    ).resolves.toEqual({
      answer: 'v=0 answer',
      quality: 'main',
      resource: null,
    });
    expect(camerasService.reregisterInMediamtx).not.toHaveBeenCalled();
    expect(mediamtxService.waitForPathReady).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledTimes(2);
    expect(urlOf(post.mock.calls[1])).toMatch(/\/porton-a\/whep$/);
    const warned = warn.mock.calls.map((call) => String(call[0])).join('\n');
    expect(warned).toMatch(/porton-a__sub no está configurado/);
    expect(warned).toContain(CAM_A);
    expect(warned).not.toMatch(/admin:|Sup3r/);
  });

  it('peor caso: sub falla -> principal no configurado -> recupera el principal -> principal = 3 POST y 1 recuperación', async () => {
    post
      .mockReturnValueOnce(throwError(() => NOT_CONFIGURED))
      .mockReturnValueOnce(
        throwError(() =>
          axiosError(
            400,
            JSON.stringify({ error: "path 'porton-a' is not configured" }),
          ),
        ),
      )
      .mockReturnValueOnce(of({ status: 201, data: 'v=0 answer' }));

    await expect(
      service.forwardOfferToMediaMtx('v=0 offer', CAM_A, 'sub'),
    ).resolves.toEqual({
      answer: 'v=0 answer',
      quality: 'main',
      resource: null,
    });
    expect(post).toHaveBeenCalledTimes(3);
    expect(camerasService.reregisterInMediamtx).toHaveBeenCalledTimes(1);
    expect(mediamtxService.waitForPathReady).toHaveBeenCalledTimes(1);
    expect(mediamtxService.waitForPathReady).toHaveBeenCalledWith('porton-a');
  });

  it('el sub no tiene stream -> UN reintento con el principal y quality main', async () => {
    post
      .mockReturnValueOnce(throwError(() => NO_STREAM))
      .mockReturnValueOnce(of({ status: 201, data: 'v=0 answer' }));

    await expect(
      service.forwardOfferToMediaMtx('v=0 offer', CAM_A, 'sub'),
    ).resolves.toEqual({
      answer: 'v=0 answer',
      quality: 'main',
      resource: null,
    });
    expect(post).toHaveBeenCalledTimes(2);
    expect(urlOf(post.mock.calls[0])).toMatch(/\/porton-a__sub\/whep$/);
    expect(urlOf(post.mock.calls[1])).toMatch(/\/porton-a\/whep$/);
    expect(camerasService.reregisterInMediamtx).not.toHaveBeenCalled();
  });

  it('el sub y el principal fallan -> error del principal (503 sin stream), sin más intentos', async () => {
    post.mockReturnValue(
      throwError(() =>
        axiosError(
          404,
          JSON.stringify({
            error: "no stream is available on path 'porton-a'",
          }),
        ),
      ),
    );

    await expect(
      service.forwardOfferToMediaMtx('v=0 offer', CAM_A, 'sub'),
    ).rejects.toThrow(ServiceUnavailableException);
    expect(post).toHaveBeenCalledTimes(2);
  });
});
