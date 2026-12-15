import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { RequestEmailChangeDto } from './request-email-change.dto';

async function errorsFor(newEmail: string): Promise<string[]> {
  const dto = plainToInstance(RequestEmailChangeDto, {
    newEmail,
    currentPassword: 'clave-actual',
  });
  const errors = await validate(dto);
  return errors.flatMap((error) => Object.values(error.constraints ?? {}));
}

describe('RequestEmailChangeDto.newEmail', () => {
  it.each([
    'nuevo@example.com',
    'Nuevo.Correo+tag@Example.COM',
    'a_b-c@sub.dominio.cl',
  ])('acepta %s', async (email) => {
    await expect(errorsFor(email)).resolves.toEqual([]);
  });

  it.each([
    'josé@example.com',
    'ñandú@example.cl',
    'İstanbul@example.com',
    'user@ejemplo.ñ',
    'user@bücher.de',
    'user@exámple.com',
  ])('rechaza la dirección con caracteres no ASCII: %s', async (email) => {
    const errors = await errorsFor(email);
    expect(errors.length).toBeGreaterThan(0);
  });

  it.each(['', 'sin-arroba', 'a b@example.com', ' a@example.com'])(
    'rechaza lo que no es un correo: "%s"',
    async (email) => {
      expect((await errorsFor(email)).length).toBeGreaterThan(0);
    },
  );
});
