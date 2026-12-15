/* eslint-disable @typescript-eslint/no-unsafe-member-access -- los dobles de jest.fn() devuelven any en mock.calls */
import type { DataSource } from 'typeorm';
import { BIOMETRIC_CONSENT_TEXT_VERSION } from './biometric-consent-version';
import { MIN_POSES } from './biometrics.constants';
import { FaceReviewRepository, likePattern } from './face-review.repository';

const ORG = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const PASSAGE = '7d2f1c3a-5b6e-4f70-8a91-b2c3d4e5f607';

describe('likePattern', () => {
  it.each([
    ['Ana', '%ana%'],
    ['  ', '%  %'],
    ['MARÍA Núñez', '%maria nunez%'],
    ['Ç', '%c%'],
    ['100%', '%100\\%%'],
    ['a_b', '%a\\_b%'],
    ['a\\b', '%a\\\\b%'],
    ['%_\\', '%\\%\\_\\\\%'],
  ])('%j -> %j', (term, expected) => {
    expect(likePattern(term)).toBe(expected);
  });
});

describe('FaceReviewRepository (forma del SQL)', () => {
  let query: jest.Mock;
  let repo: FaceReviewRepository;

  beforeEach(() => {
    query = jest.fn().mockResolvedValue([]);
    const manager = { query };
    const dataSource = {
      query,
      transaction: (work: (m: typeof manager) => Promise<unknown>) =>
        work(manager),
    } as unknown as DataSource;
    repo = new FaceReviewRepository(dataSource);
  });

  describe('searchConfirmablePeople', () => {
    it('acota por condominio, usa la regla de registrada (versión vigente del texto, MIN_POSES) y el término escapado como parámetro, nunca en el texto SQL', async () => {
      await repo.searchConfirmablePeople(ORG, "50%_\\'; DROP", 7);

      const [sql, params] = query.mock.calls[0] as [string, unknown[]];
      expect(params).toEqual([
        ORG,
        BIOMETRIC_CONSENT_TEXT_VERSION,
        MIN_POSES,
        "%50\\%\\_\\\\'; drop%",
        7,
      ]);
      expect(sql).not.toContain('DROP');
      expect(sql).toContain(`ESCAPE '\\'`);
      expect(sql).toContain(`"revokedAt" IS NULL AND c."textVersion" = $2`);
      expect(sql).toContain(`bool_or(e."pose" = 'front')`);
      expect(sql).toContain(`e."organizationId" = $1`);
      expect(sql).toContain(`ORDER BY u."name", u."id"`);
    });
  });

  describe('readProposal', () => {
    it('hace el UPDATE (solo pendiente y aún sin ver) ANTES de leer, ambos acotados al condominio', async () => {
      query.mockResolvedValueOnce([]).mockResolvedValueOnce([
        {
          passageId: PASSAGE,
          matchedUserId: null,
          matchedName: null,
          score: null,
          margin: null,
          votes: 0,
          frames: 0,
          reason: 'no_frames',
          proposalSeenAt: null,
        },
      ]);

      const result = await repo.readProposal(ORG, PASSAGE);

      const [update, select] = query.mock.calls as Array<[string, unknown[]]>;
      expect(update[0]).toContain(`UPDATE "face_identifications"`);
      expect(update[0]).toContain(`"reviewOutcome" IS NULL`);
      expect(update[0]).toContain(`"proposalSeenAt" IS NULL`);
      expect(update[0]).toContain(`"organizationId" = $2`);
      expect(update[1]).toEqual([PASSAGE, ORG]);
      expect(select[0]).toContain(`f."organizationId" = $2`);
      expect(result).toMatchObject({ matched: null, proposalSeenAt: null });
    });

    it('sin fila en el condominio: null', async () => {
      await expect(repo.readProposal(ORG, PASSAGE)).resolves.toBeNull();
    });
  });

  describe('saveReview', () => {
    it('deriva proposalSeen en SQL: primera revisión = proposalSeenAt no nulo; corrección = true', async () => {
      query
        .mockResolvedValueOnce([
          { reviewOutcome: null, confirmedUserId: null, reviewedById: null },
        ])
        .mockResolvedValueOnce([]);

      await repo.saveReview(ORG, PASSAGE, 'unknown', null, 'rev');

      const update = query.mock.calls[1][0] as string;
      expect(update).toContain(
        `"proposalSeen" = CASE WHEN "reviewOutcome" IS NULL`,
      );
      expect(update).toContain(`THEN ("proposalSeenAt" IS NOT NULL)`);
      expect(update).toContain(`ELSE true END`);
    });

    it('repetir la misma decisión del mismo revisor no ejecuta ningún UPDATE', async () => {
      query.mockResolvedValueOnce([
        {
          reviewOutcome: 'unknown',
          confirmedUserId: null,
          reviewedById: 'rev',
        },
      ]);

      const saved = await repo.saveReview(ORG, PASSAGE, 'unknown', null, 'rev');

      expect(saved?.changed).toBe(false);
      expect(query).toHaveBeenCalledTimes(1);
    });
  });

  describe('loadMetricsInput', () => {
    it('con blind filtra las filas por proposalSeen = false; sin él no', async () => {
      query.mockResolvedValue([]);

      await repo.loadMetricsInput(ORG, undefined, undefined);
      await repo.loadMetricsInput(ORG, undefined, undefined, true);

      const rowsSql = [
        query.mock.calls[1][0],
        query.mock.calls[3][0],
      ] as string[];
      expect(rowsSql[0]).not.toContain(`"proposalSeen" = false`);
      expect(rowsSql[1]).toContain(`"proposalSeen" = false`);
      expect(query.mock.calls[0][0]).toContain(`AS "blindReviewed"`);
    });
  });
});
