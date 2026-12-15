import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SessionStatus } from '../entities/concierge-session.entity';
import { EndSessionDto } from './end-session.dto';

async function errorsFor(body: object): Promise<number> {
  const errors = await validate(plainToInstance(EndSessionDto, body));
  return errors.length;
}

describe('EndSessionDto', () => {
  it('admite el body vacío (el servicio cierra como completed)', async () => {
    expect(await errorsFor({})).toBe(0);
  });

  it.each([
    SessionStatus.COMPLETED,
    SessionStatus.CANCELLED,
    SessionStatus.TIMEOUT,
  ])('admite el estado terminal %s (hub y kiosko)', async (finalStatus) => {
    expect(await errorsFor({ finalStatus })).toBe(0);
  });

  it('rechaza "active": cerrar una sesión no puede dejarla activa', async () => {
    expect(await errorsFor({ finalStatus: SessionStatus.ACTIVE })).toBe(1);
  });

  it.each(['', 'ACTIVE', 'bogus', 1])(
    'rechaza el valor fuera del enum %p',
    async (finalStatus) => {
      expect(await errorsFor({ finalStatus })).toBeGreaterThan(0);
    },
  );
});
