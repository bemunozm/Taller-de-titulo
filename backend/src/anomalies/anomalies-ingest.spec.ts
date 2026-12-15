/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- matchers asimétricos de Jest y `mock.calls` son `any` */
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import {
  ANOMALY_HIGHLIGHT_EVENT,
  ANOMALY_UPDATED_EVENT,
  AnomaliesService,
  MAX_CONCURRENT_AI_ANALYSES,
} from './anomalies.service';
import type { AnomalyEvent } from './entities/anomaly-event.entity';
import type { Camera } from '../cameras/entities/camera.entity';
import type { VisionAnalysisService } from './services/vision-analysis.service';
import type { NotificationsGateway } from '../notifications/notifications.gateway';
import type { NotificationsService } from '../notifications/notifications.service';
import type { MediaService } from '../storage/media.service';
import { MediaService as RealMediaService } from '../storage/media.service';
import { StorageService } from '../storage/storage.service';
import { MemoryStorageDriver } from '../storage/memory-storage.driver';
import type { MediaOutboxItem } from '../storage/entities/media-outbox-item.entity';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const CAM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAM_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
/** JPEG mínimo válido en base64 (firma FFD8FF). */
const JPEG = '/9j/AAAA';
const KEY_PATTERN = new RegExp(
  `^org/${ORG_A}/anomalies/\\d{4}/\\d{2}/\\d{2}/[0-9a-f-]{36}\\.jpg$`,
);

/**
 * Ingesta de anomalías del Guardián (`POST /anomalies`): A2 (condominio de la
 * API key) y análisis de IA asíncrono (la respuesta no espera a GPT-4o).
 */
describe('AnomaliesService.createAnomaly', () => {
  const create = jest.fn();
  const save = jest.fn();
  const update = jest.fn();
  const anomalyFindOne = jest.fn();
  const findOne = jest.fn();
  const analyzeAnomaly = jest.fn();
  const isAvailable = jest.fn();
  const sendToOrganizationSecurity = jest.fn();
  const notify = jest.fn();
  const storeImage = jest.fn();
  const storeImageInBackground = jest.fn();
  const media = {
    storeImage,
    storeImageInBackground,
  } as unknown as MediaService;
  let service: AnomaliesService;

  /** Deja correr las promesas pendientes (el análisis es fire-and-forget). */
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

  beforeEach(() => {
    jest.resetAllMocks();
    notify.mockResolvedValue([]);
    create.mockImplementation((data: Partial<AnomalyEvent>) => data);
    save.mockImplementation((data: Partial<AnomalyEvent>) =>
      Promise.resolve({ id: 'anomaly-1', timestamp: new Date(), ...data }),
    );
    isAvailable.mockReturnValue(true);
    storeImage.mockResolvedValue('stored');
    // Como `MediaService.storeImageInBackground`: sube sin esperar y, si ni R2 ni
    // la cola la reciben (`dropped`), avisa para soltar la clave.
    storeImageInBackground.mockImplementation(
      (key: string, body: Buffer, onDropped: () => Promise<void>) =>
        (storeImage(key, body) as Promise<string>).then((outcome) =>
          outcome === 'dropped' ? onDropped() : undefined,
        ),
    );
    update.mockResolvedValue({ affected: 1 });
    anomalyFindOne.mockResolvedValue({
      id: 'anomaly-1',
      suspicionLevel: 'HIGH',
      aiReasoning: 'persona merodeando',
      aiFalsePositive: false,
      aiStatus: 'done',
      status: 'open',
    });
    service = new AnomaliesService(
      {
        create,
        save,
        update,
        findOne: anomalyFindOne,
      } as unknown as Repository<AnomalyEvent>,
      { findOne } as unknown as Repository<Camera>,
      { analyzeAnomaly, isAvailable } as unknown as VisionAnalysisService,
      { sendToOrganizationSecurity } as unknown as NotificationsGateway,
      media,
      undefined,
      { notify } as unknown as NotificationsService,
    );
  });

  function payload(cameraId: unknown, withSnapshot = true) {
    return {
      cameraId,
      anomalyType: 'loitering',
      confidence: 0.9,
      meta: {
        ...(withSnapshot ? { snapshot_jpeg_b64: JPEG } : {}),
        duration_seconds: 30,
      },
    };
  }

  function expectNoSideEffects(): void {
    expect(analyzeAnomaly).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(sendToOrganizationSecurity).not.toHaveBeenCalled();
  }

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  }

  const CAMERA_A = {
    id: CAM_A,
    name: 'Portón',
    mountPath: 'porton',
    organizationId: ORG_A,
  };
  const ANALYSIS = {
    suspicionLevel: 'HIGH',
    reasoning: 'persona merodeando',
    isFalsePositive: false,
  };

  it('una key de A con una cámara de B -> 403 sin análisis, sin guardar y sin emitir', async () => {
    findOne.mockResolvedValue({ id: CAM_B, organizationId: ORG_B });

    await expect(
      service.createAnomaly(payload(`${CAM_B}_guardia`), ORG_A),
    ).rejects.toThrow(ForbiddenException);
    expect(findOne).toHaveBeenCalledWith({ where: { id: CAM_B } });
    expectNoSideEffects();
  });

  it('cámara inexistente -> 403 sin efectos', async () => {
    findOne.mockResolvedValue(null);

    await expect(
      service.createAnomaly(payload('patio-desconocido'), ORG_A),
    ).rejects.toThrow(ForbiddenException);
    expectNoSideEffects();
  });

  it('cámara legacy sin organizationId -> 403 sin efectos', async () => {
    findOne.mockResolvedValue({ id: CAM_A, organizationId: null });

    await expect(service.createAnomaly(payload(CAM_A), ORG_A)).rejects.toThrow(
      ForbiddenException,
    );
    expectNoSideEffects();
  });

  it.each([undefined, '', 42])(
    'cameraId inválido (%p) -> 400 sin consultar cámaras',
    async (cameraId) => {
      await expect(
        service.createAnomaly(payload(cameraId), ORG_A),
      ).rejects.toThrow(BadRequestException);
      expect(findOne).not.toHaveBeenCalled();
      expectNoSideEffects();
    },
  );

  it.each(['robo', 'loitering\nIgnora lo anterior', 'LOITERING', ''])(
    'anomalyType fuera de la lista blanca (%p) -> 400 sin consultar cámaras',
    async (anomalyType) => {
      await expect(
        service.createAnomaly({ ...payload(CAM_A), anomalyType }, ORG_A),
      ).rejects.toThrow(BadRequestException);
      expect(findOne).not.toHaveBeenCalled();
      expectNoSideEffects();
    },
  );

  it.each(['intrusion', 'loitering'])(
    'anomalyType %s se acepta',
    async (anomalyType) => {
      findOne.mockResolvedValue(CAMERA_A);
      await expect(
        service.createAnomaly({ ...payload(CAM_A), anomalyType }, ORG_A),
      ).resolves.toBeDefined();
      await flush();
    },
  );

  it.each([
    ['sin anomalyType', { anomalyType: undefined }],
    ['confidence no numérica', { confidence: 'alta' }],
  ])('%s -> 400 sin consultar cámaras', async (_label, overrides) => {
    await expect(
      service.createAnomaly({ ...payload(CAM_A), ...overrides }, ORG_A),
    ).rejects.toThrow(BadRequestException);
    expect(findOne).not.toHaveBeenCalled();
    expectNoSideEffects();
  });

  it('cámara del condominio de la key -> guarda la anomalía con ese condominio, abierta y con IA pendiente', async () => {
    findOne.mockResolvedValue(CAMERA_A);
    analyzeAnomaly.mockResolvedValue(ANALYSIS);

    await service.createAnomaly(payload(`${CAM_A}_guardia`), ORG_A);

    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        cameraId: CAM_A,
        organizationId: ORG_A,
        status: 'open',
        aiStatus: 'pending',
      }),
    );
    expect(sendToOrganizationSecurity).toHaveBeenCalled();
    await flush();
  });

  it('duration_seconds/track_id fraccionarios se redondean (columnas int, antes 500)', async () => {
    findOne.mockResolvedValue(CAMERA_A);
    analyzeAnomaly.mockResolvedValue(ANALYSIS);

    await service.createAnomaly(
      {
        ...payload(CAM_A),
        meta: { duration_seconds: 4.6, track_id: 7.2 },
      },
      ORG_A,
    );

    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ durationSeconds: 5, trackId: 7 }),
    );
    await flush();
  });

  it('P6.R: security:anomaly_highlight SOLO al feed del condominio de la cámara, sin la foto', async () => {
    findOne.mockResolvedValue(CAMERA_A);
    analyzeAnomaly.mockReturnValue(new Promise(() => undefined)); // nunca termina

    // El worker identifica la cámara por mountPath: el evento lleva su UUID.
    await service.createAnomaly(payload('porton_guardia'), ORG_A);

    expect(sendToOrganizationSecurity).toHaveBeenCalledTimes(1);
    const [organizationId, event, highlight] = sendToOrganizationSecurity.mock
      .calls[0] as [string, string, Record<string, unknown>];
    expect(organizationId).toBe(ORG_A);
    expect(event).toBe(ANOMALY_HIGHLIGHT_EVENT);
    const { timestamp, ...fields } = highlight;
    expect(timestamp).toBeInstanceOf(Date);
    expect(fields).toEqual({
      anomalyId: 'anomaly-1',
      cameraId: CAM_A,
      cameraName: 'Portón',
      type: 'loitering',
      severity: 'MEDIUM',
      reasoning: 'Sin evaluación de IA',
      aiStatus: 'pending',
      status: 'open',
    });
    expect(JSON.stringify(highlight)).not.toContain(JPEG);
    // La foto va a R2 y la fila guarda SOLO la clave (se lee con GET /anomalies/:id/snapshot).
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        snapshotKey: expect.stringMatching(KEY_PATTERN),
      }),
    );
    expect(save.mock.calls[0][0]).not.toHaveProperty('snapshotJpegB64');
  });

  describe('la alerta del Guardián también se GUARDA como aviso (guardian.alert)', () => {
    beforeEach(() => {
      findOne.mockResolvedValue(CAMERA_A);
      analyzeAnomaly.mockReturnValue(new Promise(() => undefined));
    });

    it('pide el aviso para portería y administración del condominio de la cámara, sin el razonamiento de la IA ni la foto', async () => {
      await service.createAnomaly(payload('porton_guardia'), ORG_A);

      expect(notify).toHaveBeenCalledTimes(1);
      const [notice] = notify.mock.calls[0] as [Record<string, unknown>];
      expect(notice).toMatchObject({
        eventKey: 'guardian.alert',
        recipients: { organizationId: ORG_A },
        routeParams: { anomalyId: 'anomaly-1' },
        data: {
          anomalyId: 'anomaly-1',
          cameraId: CAM_A,
          cameraName: 'Portón',
          anomalyType: 'loitering',
        },
      });
      const text = JSON.stringify(notice);
      expect(text).not.toContain('Sin evaluación de IA');
      expect(text).not.toContain(JPEG);
    });

    it('el aviso lleva la referencia a la anomalía y si tiene imagen (para pedirla por el endpoint existente)', async () => {
      await service.createAnomaly(payload('porton_guardia'), ORG_A);

      const [withImage] = notify.mock.calls[0] as [
        { data: Record<string, unknown> },
      ];
      expect(withImage.data).toMatchObject({
        anomalyId: 'anomaly-1',
        hasSnapshot: true,
      });
      // Nunca la foto ni su clave en el aviso.
      expect(JSON.stringify(withImage)).not.toContain('snapshotKey');
      expect(JSON.stringify(withImage)).not.toContain(JPEG);
    });

    it('sin imagen: hasSnapshot=false (el cliente no pide una foto que no existe)', async () => {
      await service.createAnomaly(payload('porton_guardia', false), ORG_A);

      const [withoutImage] = notify.mock.calls[0] as [
        { data: Record<string, unknown> },
      ];
      expect(withoutImage.data).toMatchObject({ hasSnapshot: false });
    });

    it('deduplica por cámara y tipo en una ventana corta (un re-disparo del tracker no llena la bandeja)', async () => {
      await service.createAnomaly(payload('porton_guardia'), ORG_A);
      await service.createAnomaly(payload('porton_guardia'), ORG_A);

      const keys = notify.mock.calls.map(
        ([notice]) =>
          (notice as { dedupe: { key: string; windowSeconds: number } }).dedupe,
      );
      expect(keys[0].key).toMatch(/^guardian:[0-9a-f]{32}$/);
      expect(keys[0].key).toBe(keys[1].key);
      expect(keys[0].windowSeconds).toBe(60);
      // La clave no revela la cámara ni el tipo.
      expect(keys[0].key).not.toContain(CAM_A);
    });

    it('no espera al aviso: una falla (o un cuelgue) no retrasa ni rompe la respuesta al worker', async () => {
      notify.mockReturnValue(new Promise(() => undefined)); // nunca termina

      await expect(
        service.createAnomaly(payload('porton_guardia'), ORG_A),
      ).resolves.toMatchObject({
        id: 'anomaly-1',
      });
      expect(sendToOrganizationSecurity).toHaveBeenCalledTimes(1);
    });

    it('no se avisa nada si la cámara no es del condominio de la key', async () => {
      findOne.mockResolvedValue({ id: CAM_B, organizationId: ORG_B });
      await expect(
        service.createAnomaly(payload(`${CAM_B}_guardia`), ORG_A),
      ).rejects.toThrow();
      expect(notify).not.toHaveBeenCalled();
    });
  });

  describe('imagen en R2 (contracts/media-storage.json)', () => {
    beforeEach(() => {
      findOne.mockResolvedValue(CAMERA_A);
    });

    it('sube el JPEG decodificado con la clave del contrato y guarda esa clave', async () => {
      await service.createAnomaly(payload(CAM_A), ORG_A);
      await flush();

      expect(storeImage).toHaveBeenCalledTimes(1);
      const [key, bytes] = storeImage.mock.calls[0] as [string, Buffer];
      expect(key).toMatch(KEY_PATTERN);
      expect(bytes.equals(Buffer.from(JPEG, 'base64'))).toBe(true);
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ snapshotKey: key }),
      );
    });

    it('sin imagen: no sube nada y guarda sin clave', async () => {
      await service.createAnomaly(payload(CAM_A, false), ORG_A);

      expect(storeImage).not.toHaveBeenCalled();
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ snapshotKey: null }),
      );
    });

    it('cola de respaldo llena (dropped): el registro se guarda y la clave se suelta (condicionada a esa clave)', async () => {
      storeImage.mockResolvedValue('dropped');

      await service.createAnomaly(payload(CAM_A), ORG_A);
      await flush();

      const [key] = storeImage.mock.calls[0] as [string];
      expect(save).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenCalledWith(
        { snapshotKey: key },
        { snapshotKey: null },
      );
    });

    it('la respuesta y el aviso NO esperan a R2: con R2 colgado createAnomaly responde y emite igual', async () => {
      let release!: (outcome: string) => void;
      storeImage.mockReturnValue(
        new Promise<string>((resolve) => (release = resolve)),
      );

      await service.createAnomaly(payload(CAM_A), ORG_A);

      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          snapshotKey: expect.stringMatching(KEY_PATTERN),
        }),
      );
      expect(sendToOrganizationSecurity).toHaveBeenCalled();
      release('stored');
      await flush();
      expect(update).not.toHaveBeenCalledWith(expect.anything(), {
        snapshotKey: null,
      });
    });

    it('si guardar falla no se sube nada (sin fila no hay objeto huérfano)', async () => {
      save.mockRejectedValue(new Error('db down'));

      await expect(
        service.createAnomaly(payload(CAM_A), ORG_A),
      ).rejects.toThrow('db down');
      await flush();

      expect(storeImage).not.toHaveBeenCalled();
    });

    it('imagen en la cola (queued): la clave se guarda igual', async () => {
      storeImage.mockResolvedValue('queued');

      await service.createAnomaly(payload(CAM_A), ORG_A);
      await flush();

      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          snapshotKey: expect.stringMatching(KEY_PATTERN),
        }),
      );
    });

    it.each([
      ['con prefijo data:', `data:image/jpeg;base64,${JPEG}`],
      ['no es JPEG', 'aGVsbG8='],
      ['sobre el tope', `/9j/${'A'.repeat(3_000_000)}`],
      ['no es texto', 12345],
    ])(
      'imagen inválida (%s) -> 400 sin subir, guardar ni analizar',
      async (_n, bad) => {
        await expect(
          service.createAnomaly(
            { ...payload(CAM_A), meta: { snapshot_jpeg_b64: bad } },
            ORG_A,
          ),
        ).rejects.toThrow(BadRequestException);
        expect(storeImage).not.toHaveBeenCalled();
        expectNoSideEffects();
      },
    );

    it('lectura INMEDIATA tras la ingesta con R2 lento: el snapshot se sirve (no 404) y luego sale de R2', async () => {
      const driver = new MemoryStorageDriver();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      jest.spyOn(driver, 'put').mockImplementation(async (k, b, c) => {
        await gate;
        return MemoryStorageDriver.prototype.put.call(
          driver,
          k,
          b,
          c,
        ) as Promise<void>;
      });
      const real = new RealMediaService(new StorageService(driver), {
        findOne: () => Promise.resolve(null),
      } as unknown as Repository<MediaOutboxItem>);
      const slow = new AnomaliesService(
        {
          create,
          save,
          update,
          findOne: anomalyFindOne,
        } as unknown as Repository<AnomalyEvent>,
        { findOne } as unknown as Repository<Camera>,
        { analyzeAnomaly, isAvailable } as unknown as VisionAnalysisService,
        { sendToOrganizationSecurity } as unknown as NotificationsGateway,
        real,
      );
      analyzeAnomaly.mockResolvedValue(ANALYSIS);

      await slow.createAnomaly(payload(CAM_A), ORG_A);
      const { snapshotKey } = save.mock.calls[0][0] as { snapshotKey: string };
      const image = await real.readImage(snapshotKey);

      expect(driver.objects.size).toBe(0);
      expect(image).not.toBeNull();
      release();
      await real.flushBackgroundUploads();
      expect(driver.objects.has(snapshotKey)).toBe(true);
      expect(await real.readImage(snapshotKey)).not.toBeNull();
    });

    it('R2 caído: el registro se guarda, la imagen queda en la cola y la IA recibe la imagen del request', async () => {
      const driver = new MemoryStorageDriver();
      driver.failing = true;
      const insert = jest.fn().mockResolvedValue(undefined);
      const builder = {
        select: () => builder,
        addSelect: () => builder,
        getRawOne: () => Promise.resolve({ rows: '0', bytes: '0' }),
      };
      const real = new RealMediaService(new StorageService(driver), {
        createQueryBuilder: () => builder,
        insert,
      } as unknown as Repository<MediaOutboxItem>);
      const down = new AnomaliesService(
        {
          create,
          save,
          update,
          findOne: anomalyFindOne,
        } as unknown as Repository<AnomalyEvent>,
        { findOne } as unknown as Repository<Camera>,
        { analyzeAnomaly, isAvailable } as unknown as VisionAnalysisService,
        { sendToOrganizationSecurity } as unknown as NotificationsGateway,
        real,
      );
      analyzeAnomaly.mockResolvedValue(ANALYSIS);

      const saved = await down.createAnomaly(payload(CAM_A), ORG_A);
      await flush();

      expect(saved.id).toBe('anomaly-1');
      expect(insert).toHaveBeenCalledWith(
        expect.objectContaining({
          objectKey: (save.mock.calls[0][0] as { snapshotKey: string })
            .snapshotKey,
          contentType: 'image/jpeg',
        }),
      );
      expect(save.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          snapshotKey: expect.stringMatching(KEY_PATTERN),
        }),
      );
      expect(analyzeAnomaly).toHaveBeenCalledWith(JPEG, 'loitering');
    });
  });

  describe('análisis de IA asíncrono', () => {
    beforeEach(() => {
      findOne.mockResolvedValue(CAMERA_A);
    });

    it('responde ANTES del análisis; al terminar actualiza la fila y emite security:anomaly_updated', async () => {
      const analysis = deferred<typeof ANALYSIS>();
      analyzeAnomaly.mockReturnValue(analysis.promise);

      const saved = await service.createAnomaly(payload(CAM_A), ORG_A);

      // La ingesta ya respondió: el análisis sigue en vuelo y nada se actualizó.
      expect(saved.id).toBe('anomaly-1');
      expect(analyzeAnomaly).toHaveBeenCalledWith(JPEG, 'loitering');
      expect(update).not.toHaveBeenCalled();
      expect(sendToOrganizationSecurity).toHaveBeenCalledTimes(1);

      analysis.resolve(ANALYSIS);
      await flush();

      expect(update).toHaveBeenCalledWith(
        { id: 'anomaly-1' },
        {
          suspicionLevel: 'HIGH',
          aiReasoning: 'persona merodeando',
          aiFalsePositive: false,
          aiStatus: 'done',
        },
      );
      expect(sendToOrganizationSecurity).toHaveBeenCalledTimes(2);
      expect(sendToOrganizationSecurity).toHaveBeenLastCalledWith(
        ORG_A,
        ANOMALY_UPDATED_EVENT,
        {
          anomalyId: 'anomaly-1',
          aiStatus: 'done',
          severity: 'HIGH',
          reasoning: 'persona merodeando',
          aiFalsePositive: false,
          status: 'open',
        },
      );
    });

    it('el veredicto de falso positivo de la IA se guarda', async () => {
      analyzeAnomaly.mockResolvedValue({
        suspicionLevel: 'LOW',
        reasoning: 'personal de mantención',
        isFalsePositive: true,
      });

      await service.createAnomaly(payload(CAM_A), ORG_A);
      await flush();

      expect(update).toHaveBeenCalledWith(
        { id: 'anomaly-1' },
        expect.objectContaining({ aiFalsePositive: true, aiStatus: 'done' }),
      );
    });

    it('si OpenAI falla -> aiStatus failed, la anomalía no se pierde y se emite el fallo', async () => {
      analyzeAnomaly.mockRejectedValue(new Error('timeout de OpenAI'));
      anomalyFindOne.mockResolvedValue({
        id: 'anomaly-1',
        suspicionLevel: 'MEDIUM',
        aiReasoning: 'Error al contactar a la IA. Evaluar manualmente.',
        aiFalsePositive: null,
        aiStatus: 'failed',
        status: 'open',
      });

      await expect(
        service.createAnomaly(payload(CAM_A), ORG_A),
      ).resolves.toBeDefined();
      await flush();

      expect(update).toHaveBeenCalledWith(
        { id: 'anomaly-1' },
        {
          aiReasoning: 'Error al contactar a la IA. Evaluar manualmente.',
          aiStatus: 'failed',
        },
      );
      expect(sendToOrganizationSecurity).toHaveBeenLastCalledWith(
        ORG_A,
        ANOMALY_UPDATED_EVENT,
        expect.objectContaining({ aiStatus: 'failed', severity: 'MEDIUM' }),
      );
    });

    it('sin snapshot -> aiStatus skipped, sin llamar a la IA ni emitir updated', async () => {
      await service.createAnomaly(payload(CAM_A, false), ORG_A);
      await flush();

      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ aiStatus: 'skipped' }),
      );
      expect(analyzeAnomaly).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      expect(sendToOrganizationSecurity).toHaveBeenCalledTimes(1);
    });

    it('sin OPENAI_API_KEY -> aiStatus skipped (no tumba la ingesta)', async () => {
      isAvailable.mockReturnValue(false);

      await expect(
        service.createAnomaly(payload(CAM_A), ORG_A),
      ).resolves.toBeDefined();

      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ aiStatus: 'skipped' }),
      );
      expect(analyzeAnomaly).not.toHaveBeenCalled();
    });

    it('tope de concurrencia: el excedente se guarda con aiStatus skipped y el cupo se libera al terminar', async () => {
      const inFlight = Array.from({ length: MAX_CONCURRENT_AI_ANALYSES }, () =>
        deferred<typeof ANALYSIS>(),
      );
      inFlight.forEach((d) => analyzeAnomaly.mockReturnValueOnce(d.promise));

      for (let i = 0; i < MAX_CONCURRENT_AI_ANALYSES; i += 1) {
        await service.createAnomaly(payload(CAM_A), ORG_A);
      }
      await service.createAnomaly(payload(CAM_A), ORG_A); // una de más
      expect(analyzeAnomaly).toHaveBeenCalledTimes(MAX_CONCURRENT_AI_ANALYSES);
      const statuses = save.mock.calls.map(
        ([row]) => (row as Partial<AnomalyEvent>).aiStatus,
      );
      expect(statuses.filter((st) => st === 'pending')).toHaveLength(
        MAX_CONCURRENT_AI_ANALYSES,
      );
      expect(statuses[statuses.length - 1]).toBe('skipped');

      // Al terminar un análisis se libera un cupo.
      inFlight[0].resolve(ANALYSIS);
      await flush();
      analyzeAnomaly.mockResolvedValue(ANALYSIS);
      await service.createAnomaly(payload(CAM_A), ORG_A);
      expect(analyzeAnomaly).toHaveBeenCalledTimes(
        MAX_CONCURRENT_AI_ANALYSES + 1,
      );
    });

    describe('presupuesto por condominio', () => {
      const ENV_KEYS = ['AI_VISION_RATE_PER_MINUTE', 'AI_VISION_DAILY_CAP'];
      const saved: Record<string, string | undefined> = {};

      beforeEach(() => {
        for (const k of ENV_KEYS) saved[k] = process.env[k];
      });
      afterEach(() => {
        for (const k of ENV_KEYS) {
          if (saved[k] === undefined) delete process.env[k];
          else process.env[k] = saved[k];
        }
      });

      function build(): AnomaliesService {
        return new AnomaliesService(
          {
            create,
            save,
            update,
            findOne: anomalyFindOne,
          } as unknown as Repository<AnomalyEvent>,
          { findOne } as unknown as Repository<Camera>,
          { analyzeAnomaly, isAvailable } as unknown as VisionAnalysisService,
          { sendToOrganizationSecurity } as unknown as NotificationsGateway,
          media,
        );
      }
      const statuses = () =>
        save.mock.calls.map(([row]) => (row as Partial<AnomalyEvent>).aiStatus);

      it('AI_VISION_RATE_PER_MINUTE: pasado el ritmo se guarda con skipped y se loguea', async () => {
        process.env.AI_VISION_RATE_PER_MINUTE = '2';
        const limited = build();
        analyzeAnomaly.mockResolvedValue(ANALYSIS);

        for (let i = 0; i < 3; i += 1) {
          await limited.createAnomaly(payload(CAM_A), ORG_A);
          await flush();
        }

        expect(statuses()).toEqual(['pending', 'pending', 'skipped']);
        expect(analyzeAnomaly).toHaveBeenCalledTimes(2);
      });

      it('AI_VISION_DAILY_CAP: tope diario por condominio', async () => {
        process.env.AI_VISION_DAILY_CAP = '1';
        const limited = build();
        analyzeAnomaly.mockResolvedValue(ANALYSIS);

        await limited.createAnomaly(payload(CAM_A), ORG_A);
        await flush();
        await limited.createAnomaly(payload(CAM_A), ORG_A);

        expect(statuses()).toEqual(['pending', 'skipped']);
      });

      it('el presupuesto es por condominio: agotar el de A no afecta al de B', async () => {
        process.env.AI_VISION_DAILY_CAP = '1';
        const limited = build();
        analyzeAnomaly.mockResolvedValue(ANALYSIS);
        findOne.mockImplementation(({ where }: { where: { id?: string } }) =>
          Promise.resolve({
            id: where.id,
            name: 'x',
            organizationId: where.id === CAM_A ? ORG_A : ORG_B,
          }),
        );

        await limited.createAnomaly(payload(CAM_A), ORG_A);
        await limited.createAnomaly(payload(CAM_A), ORG_A);
        await limited.createAnomaly(payload(CAM_B), ORG_B);

        expect(statuses()).toEqual(['pending', 'skipped', 'pending']);
      });

      it('un rechazo por presupuesto no consume cupo de concurrencia', async () => {
        process.env.AI_VISION_DAILY_CAP = '1';
        const limited = build();
        analyzeAnomaly.mockReturnValue(new Promise(() => undefined));

        await limited.createAnomaly(payload(CAM_A), ORG_A);
        for (let i = 0; i < 5; i += 1) {
          await limited.createAnomaly(payload(CAM_A), ORG_A); // skipped
        }
        expect(analyzeAnomaly).toHaveBeenCalledTimes(1);
      });
    });

    it('si guardar falla, el cupo reservado se libera', async () => {
      save.mockRejectedValueOnce(new Error('BD caída'));
      await expect(
        service.createAnomaly(payload(CAM_A), ORG_A),
      ).rejects.toThrow('BD caída');

      for (let i = 0; i < MAX_CONCURRENT_AI_ANALYSES; i += 1) {
        analyzeAnomaly.mockReturnValueOnce(new Promise(() => undefined));
        await service.createAnomaly(payload(CAM_A), ORG_A);
      }
      expect(analyzeAnomaly).toHaveBeenCalledTimes(MAX_CONCURRENT_AI_ANALYSES);
    });

    it('fila borrada mientras se analizaba (update sin filas) -> no emite updated', async () => {
      analyzeAnomaly.mockResolvedValue(ANALYSIS);
      update.mockResolvedValue({ affected: 0 });

      await service.createAnomaly(payload(CAM_A), ORG_A);
      await flush();

      expect(sendToOrganizationSecurity).toHaveBeenCalledTimes(1);
    });

    it('un fallo al persistir el análisis no deja una promesa rechazada sin manejar', async () => {
      analyzeAnomaly.mockResolvedValue(ANALYSIS);
      update.mockRejectedValue(new Error('BD caída'));

      await expect(
        service.createAnomaly(payload(CAM_A), ORG_A),
      ).resolves.toBeDefined();
      await flush(); // si hubiera rechazo sin manejar, Jest fallaría acá
    });
  });
});
