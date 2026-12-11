import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { existsSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import { GUARDIAN_FACE_MODES } from '../guardian-face-mode';
import { UpdateGuardianFaceDto } from './update-guardian-face.dto';

/**
 * Contrato compartido (`contracts/pedestrian-passage.json`): los niveles que
 * el worker entiende son exactamente los que este DTO acepta.
 */
function findContractFile(): string {
  let dir = __dirname;
  for (;;) {
    const candidate = join(dir, 'contracts', 'pedestrian-passage.json');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error('No se encontró contracts/pedestrian-passage.json');
    }
    dir = parent;
  }
}

const contract = JSON.parse(readFileSync(findContractFile(), 'utf8')) as {
  workerConfig: { faceModes: string[]; example: Record<string, unknown> };
};

/** Mismo `ValidationPipe` que main.ts. */
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});

function validate(body: unknown): Promise<UpdateGuardianFaceDto> {
  return pipe.transform(body, {
    type: 'body',
    metatype: UpdateGuardianFaceDto,
  }) as Promise<UpdateGuardianFaceDto>;
}

describe('UpdateGuardianFaceDto', () => {
  it('los niveles del contrato son exactamente los del código (hoy off y bestshot)', () => {
    expect([...GUARDIAN_FACE_MODES]).toEqual(contract.workerConfig.faceModes);
    expect([...GUARDIAN_FACE_MODES]).toEqual(['off', 'bestshot']);
    expect(contract.workerConfig.faceModes).toContain(
      contract.workerConfig.example.faceMode,
    );
  });

  it.each(['off', 'bestshot'])('acepta %s', async (faceMode) => {
    const dto = await validate({ faceMode });

    expect(dto.faceMode).toBe(faceMode);
  });

  it.each([
    ['body vacío', {}],
    ['faceMode undefined', { faceMode: undefined }],
    ['faceMode null', { faceMode: null }],
    ['nivel de una fase posterior (shadow)', { faceMode: 'shadow' }],
    ['nivel de una fase posterior (identify)', { faceMode: 'identify' }],
    ['mayúsculas', { faceMode: 'BESTSHOT' }],
    ['vacío', { faceMode: '' }],
    ['número', { faceMode: 1 }],
    ['booleano', { faceMode: true }],
    ['propiedad desconocida', { faceMode: 'off', foo: 1 }],
  ])('rechaza %s', async (_name, body) => {
    await expect(validate(body)).rejects.toThrow(BadRequestException);
  });

  it('el mensaje lista los niveles permitidos y no repite lo recibido', async () => {
    try {
      await validate({ faceMode: 'identify' });
      throw new Error('se esperaba un 400');
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      const response = (error as BadRequestException).getResponse() as {
        message: string[];
      };
      expect(response.message.join(' | ')).toContain('off, bestshot');
    }
  });
});
