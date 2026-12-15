import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { existsSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import { toStoredDirectionLine } from './lpr-settings.dto';
import { UpdateGuardianPassageLineDto } from './update-guardian-passage-line.dto';

/**
 * Contrato compartido de la bitácora peatonal
 * (`contracts/pedestrian-passage.json`): el `example` de `passageLine` debe
 * aceptarse. La línea reutiliza la validación de `lprSettings.directionLine`.
 */
interface Contract {
  passageLine: { example: unknown };
}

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

const contract = JSON.parse(
  readFileSync(findContractFile(), 'utf8'),
) as Contract;

/** Mismo `ValidationPipe` que main.ts. */
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});

function validate(body: unknown): Promise<UpdateGuardianPassageLineDto> {
  return pipe.transform(body, {
    type: 'body',
    metatype: UpdateGuardianPassageLineDto,
  }) as Promise<UpdateGuardianPassageLineDto>;
}

async function messagesFor(body: unknown): Promise<string> {
  try {
    await validate(body);
  } catch (error) {
    if (error instanceof BadRequestException) {
      const response = error.getResponse() as { message: string[] };
      return response.message.join(' | ');
    }
    throw error;
  }
  throw new Error('se esperaba un 400');
}

const LINE = {
  from: { x: 0.3, y: 0.6 },
  to: { x: 0.7, y: 0.6 },
  exitSide: 'left',
} as const;

describe('UpdateGuardianPassageLineDto', () => {
  it('el example del contrato se acepta y se persiste sin cambios', async () => {
    const dto = await validate({ passageLine: contract.passageLine.example });

    expect(dto.passageLine).not.toBeNull();
    expect(
      dto.passageLine ? toStoredDirectionLine(dto.passageLine) : null,
    ).toEqual(contract.passageLine.example);
  });

  it('null quita la línea (la cámara deja de llevar bitácora)', async () => {
    const dto = await validate({ passageLine: null });

    expect(dto.passageLine).toBeNull();
  });

  it('acepta coordenadas en los bordes exactos y una línea de exactamente 0.05', async () => {
    await expect(
      validate({
        passageLine: {
          from: { x: 0, y: 0 },
          to: { x: 1, y: 1 },
          exitSide: 'right',
        },
      }),
    ).resolves.toBeDefined();
    await expect(
      validate({
        passageLine: {
          from: { x: 0.5, y: 0.5 },
          to: { x: 0.55, y: 0.5 },
          exitSide: 'left',
        },
      }),
    ).resolves.toBeDefined();
  });

  it.each([
    ['body vacío', {}],
    ['passageLine undefined', { passageLine: undefined }],
    ['propiedad desconocida en el body', { passageLine: LINE, foo: 1 }],
    ['passageLine no es un objeto', { passageLine: 'x' }],
    ['passageLine es un arreglo', { passageLine: [LINE] }],
    ['línea sin to', { passageLine: { from: LINE.from, exitSide: 'left' } }],
    ['línea sin from', { passageLine: { to: LINE.to, exitSide: 'left' } }],
    ['línea sin exitSide', { passageLine: { from: LINE.from, to: LINE.to } }],
    ['exitSide desconocido', { passageLine: { ...LINE, exitSide: 'up' } }],
    ['propiedad extra en la línea', { passageLine: { ...LINE, foo: 1 } }],
    [
      'propiedad extra en un punto',
      { passageLine: { ...LINE, from: { x: 0.1, y: 0.1, z: 1 } } },
    ],
    [
      'coordenada fuera de 0..1 (NO se recorta)',
      { passageLine: { ...LINE, from: { x: 1.05, y: 0.5 } } },
    ],
    [
      'coordenada negativa',
      { passageLine: { ...LINE, to: { x: 0.5, y: -0.1 } } },
    ],
    [
      'coordenada no numérica',
      { passageLine: { ...LINE, to: { x: '0.5', y: 0.6 } } },
    ],
  ])('rechaza %s', async (_name, body) => {
    await expect(validate(body)).rejects.toThrow(BadRequestException);
  });

  it('rechaza una línea más corta que 0.05 con el mismo mensaje que directionLine', async () => {
    const message = await messagesFor({
      passageLine: {
        from: { x: 0.5, y: 0.5 },
        to: { x: 0.52, y: 0.51 },
        exitSide: 'left',
      },
    });

    expect(message).toMatch(/al menos 0\.05/);
  });

  it('un passageLine ausente explica que va una línea o null', async () => {
    expect(await messagesFor({})).toMatch(/passageLine es obligatorio/);
  });
});
