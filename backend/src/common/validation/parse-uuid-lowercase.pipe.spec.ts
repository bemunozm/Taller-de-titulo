import { BadRequestException } from '@nestjs/common';
import { ParseUuidLowercasePipe } from './parse-uuid-lowercase.pipe';

const PARAM = { type: 'param', data: 'id' } as const;

describe('ParseUuidLowercasePipe', () => {
  const pipe = new ParseUuidLowercasePipe();
  const UUID = 'abcdef12-3456-4789-abcd-ef0123456789';

  it('devuelve el UUID en minúsculas aunque llegue en mayúsculas o mezclado', async () => {
    await expect(pipe.transform(UUID.toUpperCase(), PARAM)).resolves.toBe(UUID);
    await expect(
      pipe.transform('ABCDEF12-3456-4789-abcd-EF0123456789', PARAM),
    ).resolves.toBe(UUID);
  });

  it('un UUID ya en minúsculas pasa igual', async () => {
    await expect(pipe.transform(UUID, PARAM)).resolves.toBe(UUID);
  });

  it('lo que no es UUID sigue siendo 400, como ParseUUIDPipe', async () => {
    for (const bad of ['', 'no-es-uuid', `${UUID}x`, "1' OR '1'='1"]) {
      await expect(pipe.transform(bad, PARAM)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    }
  });
});
