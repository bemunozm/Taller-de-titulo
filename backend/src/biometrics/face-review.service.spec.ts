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
} from './face-review.service';
import type { FaceReviewRepository, ReviewRow } from './face-review.repository';

const ORG_A = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const ORG_B = '9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';
const PASSAGE = '7d2f1c3a-5b6e-4f70-8a91-b2c3d4e5f607';
const PERSON = '3c1f7a0e-8f0e-4f3b-9a6e-1d2c3b4a5f60';

const admin = (overrides: Partial<TenantActor> = {}): TenantActor => ({
  userId: 'admin-1',
  organizationId: ORG_A,
  isSuperAdmin: false,
  permissionNames: new Set(['biometrics.review']),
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
};

describe('FaceReviewService', () => {
  let repo: Record<keyof FaceReviewRepository, jest.Mock>;
  let service: FaceReviewService;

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
        totals: { identifications: 10, reviewed: 4 },
        truncated: false,
      }),
      loadFrontVectors: jest.fn().mockResolvedValue([]),
    };
    service = new FaceReviewService(repo as unknown as FaceReviewRepository);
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
        identification: {
          matched: { id: PERSON, name: 'Ana' },
          score: 0.6,
          margin: 0.2,
          votes: 5,
          frames: 7,
          reason: 'identified',
          model: 'm',
          threshold: 0.4,
          minMargin: 0.05,
          createdAt: '2026-12-10T12:00:01.000Z',
        },
        review: null,
      });
      expect(page.items[0].identification).not.toHaveProperty('candidate');
      expect(repo.listReviewRows).toHaveBeenCalledTimes(1);
      expect(repo.listReviewRows.mock.calls[0].slice(2)).toEqual([10, 10]);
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

  describe('metrics y duplicates', () => {
    it('metrics suma pendientes y avisa el límite del barrido', async () => {
      const result = await service.metrics(admin(), {});

      expect(result.totals).toEqual({
        identifications: 10,
        reviewed: 4,
        pending: 6,
      });
      expect(result.sweepNote).toContain('SUBIR el umbral');
      expect(result.results).not.toHaveProperty('thresholdSweep');
      expect(result.thresholdSweep).toHaveLength(10);
    });

    it('duplicates usa 0,55 por defecto', async () => {
      const result = await service.duplicates(admin(), {});

      expect(result.minSimilarity).toBe(0.55);
    });
  });
});
