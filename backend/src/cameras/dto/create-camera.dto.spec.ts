import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateCameraDto } from './create-camera.dto';
import { UpdateCameraDto } from './update-camera.dto';

const ROLE = '3f2b8d1e-9c4a-4e6b-8a57-1d2c3b4a5f60';
const BASE = {
  name: 'Portón',
  sourceUrl: 'rtsp://admin:clave@10.0.0.9:554/stream',
};

async function messagesOf(
  type: new () => object,
  plain: Record<string, unknown>,
): Promise<string[]> {
  const errors = await validate(plainToInstance(type, plain));
  return errors.flatMap((error) => Object.values(error.constraints ?? {}));
}

describe('CreateCameraDto.roleIds: al menos un rol', () => {
  it('con roles UUID válidos pasa', async () => {
    await expect(
      messagesOf(CreateCameraDto, { ...BASE, roleIds: [ROLE] }),
    ).resolves.toEqual([]);
  });

  it('ausente o vacío -> error en el campo con mensaje en español', async () => {
    const missing = await messagesOf(CreateCameraDto, BASE);
    const empty = await messagesOf(CreateCameraDto, { ...BASE, roleIds: [] });

    expect(missing.join(' ')).toContain('rol');
    expect(empty).toContain('La cámara debe tener al menos un rol asignado');
  });

  it('un id que no es UUID se rechaza (antes llegaba a Postgres y respondía 500)', async () => {
    const messages = await messagesOf(CreateCameraDto, {
      ...BASE,
      roleIds: ['no-es-uuid'],
    });

    expect(messages).toContain('Cada ID de rol debe ser un UUID');
  });
});

describe('UpdateCameraDto.roleIds: opcional, pero no vacío', () => {
  it('sin roleIds pasa (no se tocan los roles)', async () => {
    await expect(
      messagesOf(UpdateCameraDto, { location: 'Otra' }),
    ).resolves.toEqual([]);
  });

  it('roleIds vacío se rechaza', async () => {
    await expect(
      messagesOf(UpdateCameraDto, { roleIds: [] }),
    ).resolves.toContain('La cámara debe tener al menos un rol asignado');
  });

  it('roleIds con roles válidos pasa', async () => {
    await expect(
      messagesOf(UpdateCameraDto, { roleIds: [ROLE] }),
    ).resolves.toEqual([]);
  });
});
