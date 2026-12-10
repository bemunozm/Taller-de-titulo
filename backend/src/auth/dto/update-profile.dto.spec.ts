import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { USER_AGE_MAX, USER_AGE_MIN } from '../../users/dto/create-user.dto';
import { UpdateProfileDto } from './update-profile.dto';

async function failingProperties(input: Record<string, unknown>) {
  const errors = await validate(plainToInstance(UpdateProfileDto, input));
  return errors.map((error) => error.property);
}

describe('UpdateProfileDto (límites como en los demás DTO)', () => {
  it('acepta un perfil normal y un perfil vacío (todo es opcional)', async () => {
    await expect(
      failingProperties({ name: 'Ana Pérez', email: 'ana@correo.cl', age: 30 }),
    ).resolves.toEqual([]);
    await expect(failingProperties({})).resolves.toEqual([]);
  });

  it('el correo no puede exceder 254 caracteres', async () => {
    const long = `${'a'.repeat(250)}@x.cl`;
    expect(long.length).toBeGreaterThan(254);
    await expect(failingProperties({ email: long })).resolves.toContain(
      'email',
    );
    const edge = `${'a'.repeat(64)}@${'b'.repeat(63)}.cl`;
    await expect(failingProperties({ email: edge })).resolves.toEqual([]);
  });

  it('la edad va de 16 a 100 (igual que el alta por un administrador)', async () => {
    expect([USER_AGE_MIN, USER_AGE_MAX]).toEqual([16, 100]);
    for (const age of [15, 101, 150, 0]) {
      await expect(failingProperties({ age })).resolves.toContain('age');
    }
    for (const age of [16, 50, 100]) {
      await expect(failingProperties({ age })).resolves.toEqual([]);
    }
  });

  it('el nombre no puede exceder 100 caracteres', async () => {
    await expect(
      failingProperties({ name: 'a'.repeat(101) }),
    ).resolves.toContain('name');
  });
});
