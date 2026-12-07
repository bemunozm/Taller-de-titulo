import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateAccessAttemptDto } from './create-access-attempt.dto';
import { RespondPendingDetectionDto } from './respond-pending-detection.dto';

const DETECTION_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

async function errorsOf<T extends object>(
  type: new () => T,
  value: Record<string, unknown>,
): Promise<string[]> {
  const errors = await validate(plainToInstance(type, value));
  return errors.map((error) => error.property);
}

describe('RespondPendingDetectionDto', () => {
  it('accepts a comment of up to 200 characters', async () => {
    expect(
      await errorsOf(RespondPendingDetectionDto, {
        decision: 'approved',
        response: 'x'.repeat(200),
      }),
    ).toEqual([]);
  });

  it.each([true, false])('accepts openGate %p', async (openGate) => {
    expect(
      await errorsOf(RespondPendingDetectionDto, {
        decision: 'approved',
        openGate,
      }),
    ).toEqual([]);
  });

  it('openGate is optional', async () => {
    expect(
      await errorsOf(RespondPendingDetectionDto, { decision: 'approved' }),
    ).toEqual([]);
  });

  it.each(['false', 0, 'no'])(
    'rejects a non-boolean openGate %p',
    async (openGate) => {
      expect(
        await errorsOf(RespondPendingDetectionDto, {
          decision: 'approved',
          openGate,
        }),
      ).toEqual(['openGate']);
    },
  );

  it('rejects a comment longer than 200 characters', async () => {
    expect(
      await errorsOf(RespondPendingDetectionDto, {
        decision: 'approved',
        response: 'x'.repeat(201),
      }),
    ).toEqual(['response']);
  });
});

describe('CreateAccessAttemptDto (legacy POST /detections/plates/attempts)', () => {
  it.each(['Permitido', 'Denegado', 'Duplicado'])(
    'accepts the final decision %s',
    async (decision) => {
      expect(
        await errorsOf(CreateAccessAttemptDto, {
          detectionId: DETECTION_ID,
          decision,
        }),
      ).toEqual([]);
    },
  );

  it.each(['Pendiente', 'Registrado', 'Expirado', 'allow', ''])(
    'rejects %p (it could create an undated pending attempt that approving would turn into a gate opening)',
    async (decision) => {
      expect(
        await errorsOf(CreateAccessAttemptDto, {
          detectionId: DETECTION_ID,
          decision,
        }),
      ).toEqual(['decision']);
    },
  );
});
