/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call -- los dobles de jest.fn() devuelven any en mock.calls */
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { TenantActor } from '../common/tenant/tenant-actor';
import {
  FaceReviewService,
  NOT_REGISTERED_MESSAGE,
  REVIEW_NEEDS_IMAGES_MESSAGE,
  REASON_NEEDS_REVIEWED_MESSAGE,
} from './face-review.service';
import type { MediaService } from '../storage/media.service';
import type { FaceCameraLearningService } from './face-camera-learning.service';
import type { FaceReviewRepository, ReviewRow } from './face-review.repository';

const ORG_A = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const ORG_B = '9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';
const PASSAGE = '7d2f1c3a-5b6e-4f70-8a91-b2c3d4e5f607';
const PERSON = '3c1f7a0e-8f0e-4f3b-9a6e-1d2c3b4a5f60';

const admin = (overrides: Partial<TenantActor> = {}): TenantActor => ({
  userId: 'admin-1',
  organizationId: ORG_A,
  isSuperAdmin: false,
  permissionNames: new Set([
    'biometrics.review',
    'detections.read',
    'condominium.view-all',
  ]),
  familyId: null,
  ...overrides,
});

const row: ReviewRow = {
  passageId: PASSAGE,
  cameraId: 'cam',
  cameraName: 'Acceso',
  direction: 'entry',
  crossedAt: new Date('2026-12-10T12:00:00Z'),
  hasFace: true,
  hasSnapshot: false,
  shots: [],
  matched: { id: PERSON, name: 'Ana' },
  score: 0.6,
  margin: 0.2,
  votes: 5,
  frames: 7,
  reason: 'identified',
  model: 'm',
  threshold: 0.4,
  minMargin: 0.05,
  createdAt: new Date('2026-12-10T12:00:01Z'),
  reviewOutcome: null,
  confirmed: null,
  reviewedBy: null,
  reviewedAt: null,
  // Visto: la mayoría de las pruebas miran la forma completa; las de ciegas lo cambian.
  proposalSeenAt: new Date('2026-12-10T12:05:00Z'),
  proposalSeen: null,
};

const hiddenRow: ReviewRow = { ...row, proposalSeenAt: null };

describe('FaceReviewService', () => {
  let repo: Record<keyof FaceReviewRepository, jest.Mock>;
  let service: FaceReviewService;
  const media = { readImage: jest.fn() };
  const learning = {
    onReviewSaved: jest.fn(),
    listCameraVectors: jest.fn(),
    retractCameraVectors: jest.fn(),
  };

  beforeEach(() => {
    repo = {
      listReviewRows: jest.fn().mockResolvedValue({ rows: [row], total: 1 }),
      isRegisteredForPassage: jest.fn().mockResolvedValue(true),
      saveReview: jest.fn().mockResolvedValue({
        previous: { reviewOutcome: null, confirmedUserId: null },
        changed: true,
      }),
      loadMetricsInput: jest.fn().mockResolvedValue({
        rows: [],
        totals: { identifications: 10, reviewed: 4, blindReviewed: 3 },
        truncated: false,
      }),
      findLatestConfig: jest.fn().mockResolvedValue({
        threshold: 0.45,
        minMargin: 0.06,
        model: 'm',
        usedAt: new Date('2026-12-12T10:00:00Z'),
      }),
      loadFrontVectors: jest.fn().mockResolvedValue([]),
      countPending: jest.fn().mockResolvedValue(7),
      readProposal: jest.fn().mockResolvedValue({
        passageId: PASSAGE,
        matched: { id: PERSON, name: 'Ana' },
        score: 0.6,
        margin: 0.2,
        votes: 5,
        frames: 7,
        reason: 'identified',
        aggregation: null,
        crops: null,
        proposalSeenAt: new Date('2026-12-10T12:05:00Z'),
      }),
      searchConfirmablePeople: jest.fn().mockResolvedValue([]),
      findShotKey: jest.fn().mockResolvedValue(null),
    };
    service = new FaceReviewService(
      repo as unknown as FaceReviewRepository,
      media as unknown as MediaService,
      learning as unknown as FaceCameraLearningService,
    );
  });

  describe('alcance por condominio', () => {
    it('el administrador usa SIEMPRE el de su sesión (el organizationId del cliente se ignora)', async () => {
      await service.listPassages(admin(), { organizationId: ORG_B });

      expect(repo.listReviewRows.mock.calls[0][0]).toBe(ORG_A);
    });

    it('el super-administrador debe indicar organizationId (400) y entonces lo usa', async () => {
      const superAdmin = admin({ organizationId: null, isSuperAdmin: true });

      await expect(service.metrics(superAdmin, {})).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await service.metrics(superAdmin, { organizationId: ORG_B });

      expect(repo.loadMetricsInput.mock.calls[0][0]).toBe(ORG_B);
    });

    it('sin condominio ni ser super-administrador: 403', async () => {
      await expect(
        service.duplicates(admin({ organizationId: null }), {}),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('revisar exige poder ver las fotos de los pasos', () => {
    const withoutImages = [
      ['sin detections.read', ['biometrics.review', 'condominium.view-all']],
      ['sin condominium.view-all', ['biometrics.review', 'detections.read']],
      ['sin ninguno de los dos', ['biometrics.review']],
    ] as const;

    it.each(withoutImages)(
      'PUT %s: 403 con el mensaje claro y no toca nada',
      async (_label, names) => {
        const actor = admin({ permissionNames: new Set(names) });

        const error = await service
          .reviewPassage(actor, PASSAGE, { outcome: 'unknown' })
          .catch((e: unknown) => e);

        expect(error).toBeInstanceOf(ForbiddenException);
        expect((error as ForbiddenException).message).toBe(
          REVIEW_NEEDS_IMAGES_MESSAGE,
        );
        expect(repo.isRegisteredForPassage).not.toHaveBeenCalled();
        expect(repo.saveReview).not.toHaveBeenCalled();
      },
    );

    it.each(withoutImages)(
      'GET proposal %s: 403 y NO marca la propuesta como vista',
      async (_label, names) => {
        const actor = admin({ permissionNames: new Set(names) });

        await expect(service.proposal(actor, PASSAGE)).rejects.toThrow(
          REVIEW_NEEDS_IMAGES_MESSAGE,
        );

        expect(repo.readProposal).not.toHaveBeenCalled();
      },
    );

    it('el administrador con ambos permisos revisa y ve la propuesta; el super-administrador también', async () => {
      await expect(
        service.reviewPassage(admin(), PASSAGE, { outcome: 'unknown' }),
      ).resolves.toBeDefined();
      await expect(service.proposal(admin(), PASSAGE)).resolves.toBeDefined();
      const superAdmin = admin({
        organizationId: null,
        isSuperAdmin: true,
        permissionNames: new Set(),
      });
      await expect(
        service.proposal(superAdmin, PASSAGE, ORG_B),
      ).resolves.toBeDefined();
    });

    it('las lecturas (listado, métricas, personas, duplicados) NO lo exigen', async () => {
      const actor = admin({ permissionNames: new Set(['biometrics.review']) });
      await expect(service.listPassages(actor, {})).resolves.toBeDefined();
      await expect(service.metrics(actor, {})).resolves.toBeDefined();
      await expect(service.duplicates(actor, {})).resolves.toBeDefined();
    });
  });

  describe('listPassages', () => {
    it('devuelve la forma del contrato, con fechas ISO y SIN vectores ni claves', async () => {
      const page = await service.listPassages(admin(), { page: 2, limit: 10 });

      expect(page).toMatchObject({ total: 1, page: 2, limit: 10 });
      expect(page.items[0]).toEqual({
        passageId: PASSAGE,
        cameraId: 'cam',
        cameraName: 'Acceso',
        direction: 'entry',
        crossedAt: '2026-12-10T12:00:00.000Z',
        hasFace: true,
        hasSnapshot: false,
        faceShots: [],
        identification: {
          matched: { id: PERSON, name: 'Ana' },
          score: 0.6,
          margin: 0.2,
          votes: 5,
          frames: 7,
          reason: 'identified',
          proposalHidden: false,
          model: 'm',
          threshold: 0.4,
          minMargin: 0.05,
          createdAt: '2026-12-10T12:00:01.000Z',
        },
        review: null,
      });
      expect(page.pendingCount).toBe(7);
      expect(page.items[0].identification).not.toHaveProperty('candidate');
      expect(repo.listReviewRows).toHaveBeenCalledTimes(1);
      expect(repo.listReviewRows.mock.calls[0].slice(2)).toEqual([10, 10]);
    });

    it('pendingCount sale del condominio del actor, no de los filtros ni de la página', async () => {
      await service.listPassages(admin(), {
        page: 3,
        limit: 5,
        reviewed: true,
        from: '2026-12-01T00:00:00.000Z',
      });

      expect(repo.countPending).toHaveBeenCalledTimes(1);
      expect(repo.countPending).toHaveBeenCalledWith(ORG_A);
    });

    it('pasa cameraId al repositorio', async () => {
      const cameraId = '11111111-2222-4333-8444-555555555555';
      await service.listPassages(admin(), { cameraId });

      expect(repo.listReviewRows.mock.calls[0][1]).toMatchObject({ cameraId });
    });

    describe('revisión a ciegas', () => {
      it('un paso PENDIENTE con la propuesta sin ver la oculta (nada de la propuesta viaja) y deja model/threshold/minMargin/createdAt', async () => {
        repo.listReviewRows.mockResolvedValue({ rows: [hiddenRow], total: 1 });

        const { items } = await service.listPassages(admin(), {});

        expect(items[0].identification).toEqual({
          matched: null,
          score: null,
          margin: null,
          votes: null,
          frames: null,
          reason: null,
          proposalHidden: true,
          model: 'm',
          threshold: 0.4,
          minMargin: 0.05,
          createdAt: '2026-12-10T12:00:01.000Z',
        });
        expect(JSON.stringify(items[0])).not.toContain('Ana');
      });

      it('un paso pendiente cuya propuesta ya se vio viaja completo', async () => {
        const { items } = await service.listPassages(admin(), {});

        expect(items[0].identification).toMatchObject({
          matched: { id: PERSON, name: 'Ana' },
          score: 0.6,
          proposalHidden: false,
        });
      });

      it('review.confirmed trae la casa y la familia de la persona confirmada (listado)', async () => {
        repo.listReviewRows.mockResolvedValue({
          rows: [
            {
              ...row,
              reviewOutcome: 'confirmed',
              confirmed: {
                id: PERSON,
                name: 'Ana',
                unit: { id: 'u1', identifier: 'A-101' },
                family: { id: 'f1', name: 'Familia Pérez' },
              },
              reviewedBy: { id: 'admin-1', name: 'Admin' },
              reviewedAt: new Date('2026-12-10T13:00:00Z'),
              proposalSeen: true,
            },
          ],
          total: 1,
        });

        const page = await service.listPassages(admin(), {});

        expect(page.items[0].review?.confirmed).toEqual({
          id: PERSON,
          name: 'Ana',
          unit: { id: 'u1', identifier: 'A-101' },
          family: { id: 'f1', name: 'Familia Pérez' },
        });
      });

      it('review.confirmed sin casa ni familia las trae en null (no las omite)', async () => {
        repo.listReviewRows.mockResolvedValue({
          rows: [
            {
              ...row,
              reviewOutcome: 'confirmed',
              confirmed: { id: PERSON, name: 'Ana', unit: null, family: null },
              reviewedAt: new Date('2026-12-10T13:00:00Z'),
              proposalSeen: true,
            },
          ],
          total: 1,
        });

        const page = await service.listPassages(admin(), {});

        expect(page.items[0].review?.confirmed).toEqual({
          id: PERSON,
          name: 'Ana',
          unit: null,
          family: null,
        });
      });

      it('un paso ya revisado viaja completo aunque proposalSeenAt sea NULL (revisado antes de la migración), con proposalSeen true', async () => {
        repo.listReviewRows.mockResolvedValue({
          rows: [
            {
              ...hiddenRow,
              reviewOutcome: 'unknown',
              reviewedAt: new Date('2026-12-10T13:00:00Z'),
              proposalSeen: null,
            },
          ],
          total: 1,
        });

        const { items } = await service.listPassages(admin(), {
          reviewed: true,
        });

        expect(items[0].identification.proposalHidden).toBe(false);
        expect(items[0].identification.matched).toEqual({
          id: PERSON,
          name: 'Ana',
        });
        expect(items[0].review?.proposalSeen).toBe(true);
      });

      it('una revisión a ciegas se devuelve con proposalSeen false', async () => {
        repo.listReviewRows.mockResolvedValue({
          rows: [
            {
              ...hiddenRow,
              reviewOutcome: 'unknown',
              reviewedAt: new Date('2026-12-10T13:00:00Z'),
              proposalSeen: false,
            },
          ],
          total: 1,
        });

        const { items } = await service.listPassages(admin(), {
          reviewed: true,
        });

        expect(items[0].review?.proposalSeen).toBe(false);
      });

      it.each([
        ['sin reviewed', {}],
        ['con reviewed=false', { reviewed: false }],
      ])('el filtro reason %s: 400 (revelaría la propuesta)', async (_n, q) => {
        await expect(
          service.listPassages(admin(), { ...q, reason: 'identified' }),
        ).rejects.toThrow(REASON_NEEDS_REVIEWED_MESSAGE);
        expect(repo.listReviewRows).not.toHaveBeenCalled();
      });

      it('el filtro reason con reviewed=true se admite', async () => {
        await service.listPassages(admin(), {
          reviewed: true,
          reason: 'low_score',
        });

        expect(repo.listReviewRows.mock.calls[0][1]).toMatchObject({
          reviewed: true,
          reason: 'low_score',
        });
      });
    });

    it('from posterior a to: 400', async () => {
      await expect(
        service.listPassages(admin(), {
          from: '2026-12-10T12:00:00.000Z',
          to: '2026-12-09T12:00:00.000Z',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('reviewPassage', () => {
    it('confirmed exige userId, de una persona REGISTRADA (rostro registrado con el modelo de la identificación)', async () => {
      await expect(
        service.reviewPassage(admin(), PASSAGE, { outcome: 'confirmed' }),
      ).rejects.toBeInstanceOf(BadRequestException);

      repo.isRegisteredForPassage.mockResolvedValue(false);
      await expect(
        service.reviewPassage(admin(), PASSAGE, {
          outcome: 'confirmed',
          userId: PERSON,
        }),
      ).rejects.toThrow(NOT_REGISTERED_MESSAGE);
      expect(repo.isRegisteredForPassage).toHaveBeenCalledWith(
        ORG_A,
        PASSAGE,
        PERSON,
      );
      expect(repo.saveReview).not.toHaveBeenCalled();
    });

    it('confirmed a un residente sin registro: 400 con el mensaje en español y sin guardar', async () => {
      repo.isRegisteredForPassage.mockResolvedValue(false);

      const attempt = service.reviewPassage(admin(), PASSAGE, {
        outcome: 'confirmed',
        userId: PERSON,
      });

      await expect(attempt).rejects.toBeInstanceOf(BadRequestException);
      await expect(attempt).rejects.toThrow(
        'Esa persona no tiene su rostro registrado; marca el paso como "no es nadie registrado".',
      );
      expect(repo.saveReview).not.toHaveBeenCalled();
    });

    it('confirmed sobre un paso sin identificación: 404 (antes que la regla de registrado)', async () => {
      repo.isRegisteredForPassage.mockResolvedValue(null);

      await expect(
        service.reviewPassage(admin(), PASSAGE, {
          outcome: 'confirmed',
          userId: PERSON,
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(repo.saveReview).not.toHaveBeenCalled();
    });

    it('unknown ("no es nadie registrado") no exige ninguna comprobación de registro', async () => {
      await service.reviewPassage(admin(), PASSAGE, { outcome: 'unknown' });

      expect(repo.isRegisteredForPassage).not.toHaveBeenCalled();
    });

    it.each(['unknown', 'unusable'] as const)(
      '%s prohíbe userId',
      async (outcome) => {
        await expect(
          service.reviewPassage(admin(), PASSAGE, { outcome, userId: PERSON }),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(repo.saveReview).not.toHaveBeenCalled();
      },
    );

    it('guarda con el revisor de la sesión, devuelve el paso y el dato de auditoría sin imágenes', async () => {
      const result = await service.reviewPassage(admin(), PASSAGE, {
        outcome: 'confirmed',
        userId: PERSON,
      });

      expect(repo.saveReview).toHaveBeenCalledWith(
        ORG_A,
        PASSAGE,
        'confirmed',
        PERSON,
        'admin-1',
      );
      expect(result.item.passageId).toBe(PASSAGE);
      expect(result.audit).toEqual({
        organizationId: ORG_A,
        identificationPassageId: PASSAGE,
        previousOutcome: null,
        outcome: 'confirmed',
      });
      expect(result.audit).not.toHaveProperty('confirmedUserId');
    });

    it('un paso sin identificación en el condominio: 404', async () => {
      repo.saveReview.mockResolvedValue(null);

      await expect(
        service.reviewPassage(admin(), PASSAGE, { outcome: 'unknown' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('la respuesta del PUT trae el paso COMPLETO con la propuesta revelada y proposalSeen', async () => {
      repo.listReviewRows.mockResolvedValue({
        rows: [
          {
            ...hiddenRow,
            reviewOutcome: 'unknown',
            reviewedAt: new Date('2026-12-10T13:00:00Z'),
            proposalSeen: false,
          },
        ],
        total: 1,
      });

      const { item } = await service.reviewPassage(admin(), PASSAGE, {
        outcome: 'unknown',
      });

      expect(item.identification).toMatchObject({
        matched: { id: PERSON, name: 'Ana' },
        score: 0.6,
        margin: 0.2,
        votes: 5,
        frames: 7,
        reason: 'identified',
        proposalHidden: false,
      });
      expect(item.review?.proposalSeen).toBe(false);
    });

    it('la respuesta del PUT también trae la casa y familia de la persona confirmada', async () => {
      repo.listReviewRows.mockResolvedValue({
        rows: [
          {
            ...row,
            reviewOutcome: 'confirmed',
            confirmed: {
              id: PERSON,
              name: 'Ana',
              unit: { id: 'u1', identifier: 'A-101' },
              family: null,
            },
            reviewedAt: new Date('2026-12-10T13:00:00Z'),
            proposalSeen: false,
          },
        ],
        total: 1,
      });

      const { item } = await service.reviewPassage(admin(), PASSAGE, {
        outcome: 'confirmed',
        userId: PERSON,
      });

      expect(item.review?.confirmed).toEqual({
        id: PERSON,
        name: 'Ana',
        unit: { id: 'u1', identifier: 'A-101' },
        family: null,
      });
    });

    it('corregir: pasa de confirmed a unknown y suelta a la persona', async () => {
      await service.reviewPassage(admin(), PASSAGE, { outcome: 'unknown' });

      expect(repo.saveReview).toHaveBeenCalledWith(
        ORG_A,
        PASSAGE,
        'unknown',
        null,
        'admin-1',
      );
    });
  });

  describe('proposal', () => {
    it('devuelve la propuesta con la fecha ISO y el condominio para la auditoría', async () => {
      const result = await service.proposal(admin(), PASSAGE);

      expect(repo.readProposal).toHaveBeenCalledWith(ORG_A, PASSAGE);
      expect(result.organizationId).toBe(ORG_A);
      expect(result.proposal).toEqual({
        passageId: PASSAGE,
        matched: { id: PERSON, name: 'Ana' },
        score: 0.6,
        margin: 0.2,
        votes: 5,
        frames: 7,
        reason: 'identified',
        aggregation: null,
        crops: null,
        proposalSeenAt: '2026-12-10T12:05:00.000Z',
      });
    });

    it('es idempotente: leerla dos veces devuelve lo mismo y no escribe nada más (una sola operación del repositorio por lectura)', async () => {
      const first = await service.proposal(admin(), PASSAGE);
      const second = await service.proposal(admin(), PASSAGE);

      expect(second).toEqual(first);
      expect(repo.readProposal).toHaveBeenCalledTimes(2);
      expect(repo.saveReview).not.toHaveBeenCalled();
    });

    it('sin identificación en el condominio: 404', async () => {
      repo.readProposal.mockResolvedValue(null);

      await expect(service.proposal(admin(), PASSAGE)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('el super-administrador debe indicar organizationId; el administrador usa el suyo', async () => {
      const superAdmin = admin({ organizationId: null, isSuperAdmin: true });

      await expect(
        service.proposal(superAdmin, PASSAGE),
      ).rejects.toBeInstanceOf(BadRequestException);
      await service.proposal(superAdmin, PASSAGE, ORG_B);
      await service.proposal(admin(), PASSAGE, ORG_B);

      expect(repo.readProposal.mock.calls.map((c: unknown[]) => c[0])).toEqual([
        ORG_B,
        ORG_A,
      ]);
    });
  });

  describe('people', () => {
    it.each([undefined, '', ' ', 'a', '  a  '])(
      'con %j (menos de 2 caracteres tras recortar): items [] sin consultar',
      async (search) => {
        await expect(service.people(admin(), { search })).resolves.toEqual({
          items: [],
        });
        expect(repo.searchConfirmablePeople).not.toHaveBeenCalled();
      },
    );

    it('busca con el término recortado, el condominio de la sesión y limit 10 por defecto', async () => {
      const person = {
        userId: PERSON,
        name: 'Ana',
        unit: { id: 'u', identifier: 'Casa 1' },
        family: null,
      };
      repo.searchConfirmablePeople.mockResolvedValue([person]);

      const result = await service.people(admin(), {
        search: '  an  ',
        organizationId: ORG_B,
      });

      expect(result).toEqual({ items: [person] });
      expect(repo.searchConfirmablePeople).toHaveBeenCalledWith(
        ORG_A,
        'an',
        10,
      );
    });

    it('respeta limit y el super-administrador sin organizationId: 400 (aun con búsqueda corta)', async () => {
      const superAdmin = admin({ organizationId: null, isSuperAdmin: true });

      await expect(
        service.people(superAdmin, { search: 'ana' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await service.people(superAdmin, {
        search: 'ana',
        limit: 20,
        organizationId: ORG_B,
      });

      expect(repo.searchConfirmablePeople).toHaveBeenCalledWith(
        ORG_B,
        'ana',
        20,
      );
    });
  });

  describe('metrics y duplicates', () => {
    it('metrics suma pendientes y avisa el límite del barrido', async () => {
      const result = await service.metrics(admin(), {});

      expect(result.totals).toEqual({
        identifications: 10,
        reviewed: 4,
        pending: 6,
        blindReviewed: 3,
      });
      expect(result.sweepNote).toContain('SUBIR el umbral');
      expect(result.results).not.toHaveProperty('thresholdSweep');
      expect(result.thresholdSweep).toHaveLength(10);
    });

    it('metrics sin blind: cuenta todo y avisa blind false con blindReviewed aparte', async () => {
      const result = await service.metrics(admin(), {});

      expect(repo.loadMetricsInput.mock.calls[0][3]).toBe(false);
      expect(result.blind).toBe(false);
      expect(result.totals.blindReviewed).toBe(3);
    });

    it('metrics con blind=true lo pasa al repositorio y lo repite en la respuesta (pending sigue siendo identificaciones - revisadas)', async () => {
      const result = await service.metrics(admin(), { blind: true });

      expect(repo.loadMetricsInput.mock.calls[0][3]).toBe(true);
      expect(result.blind).toBe(true);
      expect(result.totals).toEqual({
        identifications: 10,
        reviewed: 4,
        pending: 6,
        blindReviewed: 3,
      });
    });

    it('metrics trae latestConfig con la fecha ISO, del condominio de la sesión', async () => {
      const result = await service.metrics(admin(), {});

      expect(result.latestConfig).toEqual({
        threshold: 0.45,
        minMargin: 0.06,
        model: 'm',
        usedAt: '2026-12-12T10:00:00.000Z',
      });
      expect(repo.findLatestConfig).toHaveBeenCalledTimes(1);
      expect(repo.findLatestConfig).toHaveBeenCalledWith(ORG_A);
    });

    it('latestConfig no depende de from/to ni de blind (la consulta solo recibe el condominio)', async () => {
      await service.metrics(admin(), {
        from: '2026-12-01T00:00:00Z',
        to: '2026-12-02T00:00:00Z',
        blind: true,
      });

      expect(repo.findLatestConfig.mock.calls).toEqual([[ORG_A]]);
    });

    it('latestConfig es null si el condominio no tiene identificaciones', async () => {
      repo.findLatestConfig.mockResolvedValue(null);

      const result = await service.metrics(admin(), {});

      expect(result.latestConfig).toBeNull();
    });

    it('el super-administrador consulta latestConfig del condominio indicado', async () => {
      await service.metrics(
        admin({ organizationId: null, isSuperAdmin: true }),
        {
          organizationId: ORG_B,
        },
      );

      expect(repo.findLatestConfig).toHaveBeenCalledWith(ORG_B);
    });

    it('duplicates usa 0,55 por defecto', async () => {
      const result = await service.duplicates(admin(), {});

      expect(result.minSimilarity).toBe(0.55);
    });
  });

  describe('recortes de auditoría y aprendizaje desde confirmaciones', () => {
    beforeEach(() => {
      media.readImage.mockReset();
      learning.onReviewSaved.mockReset();
    });

    it('el listado trae los metadatos de los recortes (sin imagen, sin clave y SIN puntajes contra la galería)', async () => {
      repo.listReviewRows.mockResolvedValue({
        rows: [
          {
            ...row,
            shots: [
              {
                position: 0,
                quality: 0.8,
                detScore: 0.9,
                norm: 21.5,
                dt: -0.4,
              },
            ],
          },
        ],
        total: 1,
      });

      const page = await service.listPassages(admin(), {});

      expect(page.items[0].faceShots).toEqual([
        { position: 0, quality: 0.8, detScore: 0.9, norm: 21.5, dt: -0.4 },
      ]);
      expect(JSON.stringify(page)).not.toMatch(/key|crops|top1/i);
    });

    it('la propuesta trae agregación y puntajes por recorte (solo ahí: el listado los oculta a ciegas)', async () => {
      repo.readProposal.mockResolvedValue({
        passageId: PASSAGE,
        aggregation: 'vote',
        crops: [
          {
            position: 0,
            top1User: { id: PERSON, name: 'Ana' },
            top1: 0.18,
            top2: 0.1,
          },
        ],
        matched: null,
        score: 0.18,
        margin: 0.08,
        votes: 0,
        frames: 3,
        reason: 'low_score',
        proposalSeenAt: new Date('2026-12-10T12:05:00Z'),
      });

      const result = await service.proposal(admin(), PASSAGE);

      expect(result.proposal.aggregation).toBe('vote');
      expect(result.proposal.crops).toEqual([
        {
          position: 0,
          top1User: { id: PERSON, name: 'Ana' },
          top1: 0.18,
          top2: 0.1,
        },
      ]);
    });

    describe('shotImage', () => {
      it('exige poder ver las fotos del paso (403 sin detections.read o condominium.view-all) y no consulta nada', async () => {
        const reviewerOnly = admin({
          permissionNames: new Set(['biometrics.review']),
        });

        await expect(
          service.shotImage(reviewerOnly, PASSAGE, 0),
        ).rejects.toThrow(REVIEW_NEEDS_IMAGES_MESSAGE);
        expect(repo.findShotKey).not.toHaveBeenCalled();
        expect(media.readImage).not.toHaveBeenCalled();
      });

      it('lee la clave ACOTADA al condominio de la sesión (el organizationId del cliente se ignora) y sirve los bytes', async () => {
        const image = {
          stream: null,
          contentType: 'image/jpeg',
          contentLength: 3,
        };
        repo.findShotKey.mockResolvedValue(
          'org/x/pedestrian-passages/k-shot.jpg',
        );
        media.readImage.mockResolvedValue(image);

        const result = await service.shotImage(admin(), PASSAGE, 2, ORG_B);

        expect(repo.findShotKey).toHaveBeenCalledWith(ORG_A, PASSAGE, 2);
        expect(media.readImage).toHaveBeenCalledWith(
          'org/x/pedestrian-passages/k-shot.jpg',
        );
        expect(result).toEqual({ organizationId: ORG_A, image });
      });

      it('sin recorte (no existe, venció, ajeno o sin identificación) la imagen es null y no se toca R2', async () => {
        repo.findShotKey.mockResolvedValue(null);

        const result = await service.shotImage(admin(), PASSAGE, 0);

        expect(result.image).toBeNull();
        expect(media.readImage).not.toHaveBeenCalled();
      });

      it('el super-administrador debe indicar organizationId (400)', async () => {
        await expect(
          service.shotImage(
            admin({ organizationId: null, isSuperAdmin: true }),
            PASSAGE,
            0,
          ),
        ).rejects.toBeInstanceOf(BadRequestException);
      });
    });

    describe('disparo del aprendizaje', () => {
      it('al CONFIRMAR avisa al aprendizaje (después de guardar), con lo anterior y lo nuevo', async () => {
        repo.saveReview.mockResolvedValue({
          previous: { reviewOutcome: 'unknown', confirmedUserId: null },
          changed: true,
        });

        await service.reviewPassage(admin(), PASSAGE, {
          outcome: 'confirmed',
          userId: PERSON,
        });

        expect(learning.onReviewSaved).toHaveBeenCalledWith({
          organizationId: ORG_A,
          passageId: PASSAGE,
          reviewerId: 'admin-1',
          previous: { outcome: 'unknown', confirmedUserId: null },
          outcome: 'confirmed',
          confirmedUserId: PERSON,
        });
        expect(repo.saveReview.mock.invocationCallOrder[0]).toBeLessThan(
          learning.onReviewSaved.mock.invocationCallOrder[0],
        );
      });

      it('corregir una confirmación a "no es nadie" también avisa (para retirar lo aprendido)', async () => {
        repo.saveReview.mockResolvedValue({
          previous: { reviewOutcome: 'confirmed', confirmedUserId: PERSON },
          changed: true,
        });

        await service.reviewPassage(admin(), PASSAGE, { outcome: 'unknown' });

        expect(learning.onReviewSaved).toHaveBeenCalledWith(
          expect.objectContaining({
            outcome: 'unknown',
            confirmedUserId: null,
            previous: { outcome: 'confirmed', confirmedUserId: PERSON },
          }),
        );
      });

      it('repetir la misma confirmación (changed false) vuelve a avisar: reintenta un aprendizaje pendiente', async () => {
        repo.saveReview.mockResolvedValue({
          previous: { reviewOutcome: 'confirmed', confirmedUserId: PERSON },
          changed: false,
        });

        await service.reviewPassage(admin(), PASSAGE, {
          outcome: 'confirmed',
          userId: PERSON,
        });

        expect(learning.onReviewSaved).toHaveBeenCalledTimes(1);
      });

      it('una decisión sin cambios que no es confirmación no avisa', async () => {
        repo.saveReview.mockResolvedValue({
          previous: { reviewOutcome: 'unknown', confirmedUserId: null },
          changed: false,
        });

        await service.reviewPassage(admin(), PASSAGE, { outcome: 'unknown' });

        expect(learning.onReviewSaved).not.toHaveBeenCalled();
      });

      it('si no se guardó la decisión (paso sin identificación) no se aprende nada', async () => {
        repo.saveReview.mockResolvedValue(null);

        await expect(
          service.reviewPassage(admin(), PASSAGE, {
            outcome: 'confirmed',
            userId: PERSON,
          }),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(learning.onReviewSaved).not.toHaveBeenCalled();
      });
    });
  });

  describe('vectores de cámara (retiro administrativo)', () => {
    beforeEach(() => {
      learning.listCameraVectors.mockReset().mockResolvedValue([{ id: 'v1' }]);
      learning.retractCameraVectors.mockReset().mockResolvedValue(2);
    });

    it('lista y retira SIEMPRE en el condominio de la sesión (el del cliente se ignora)', async () => {
      const list = await service.listCameraVectors(admin(), PERSON, ORG_B);
      const removed = await service.retractCameraVectors(
        admin(),
        PERSON,
        null,
        ORG_B,
      );

      expect(list).toEqual({ organizationId: ORG_A, items: [{ id: 'v1' }] });
      expect(removed).toEqual({ organizationId: ORG_A, removed: 2 });
      expect(learning.listCameraVectors).toHaveBeenCalledWith(ORG_A, PERSON);
      expect(learning.retractCameraVectors).toHaveBeenCalledWith(
        ORG_A,
        PERSON,
        null,
      );
    });

    it('el super-administrador debe indicar el condominio (400)', async () => {
      const superAdmin = admin({ organizationId: null, isSuperAdmin: true });

      await expect(
        service.retractCameraVectors(superAdmin, PERSON, null),
      ).rejects.toBeInstanceOf(BadRequestException);
      await service.retractCameraVectors(superAdmin, PERSON, null, ORG_B);
      expect(learning.retractCameraVectors).toHaveBeenCalledWith(
        ORG_B,
        PERSON,
        null,
      );
    });

    it('retirar UNO que no existe (o ya está de baja) responde 404; retirar todos sin nada es idempotente', async () => {
      learning.retractCameraVectors.mockResolvedValue(0);

      await expect(
        service.retractCameraVectors(admin(), PERSON, 'v-ajeno'),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.retractCameraVectors(admin(), PERSON, null),
      ).resolves.toEqual({ organizationId: ORG_A, removed: 0 });
    });
  });
});
