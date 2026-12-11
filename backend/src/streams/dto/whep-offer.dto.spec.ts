import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { WhepOfferDto } from './whep-offer.dto';

async function errorsOf(payload: Record<string, unknown>): Promise<string[]> {
  const dto = plainToInstance(WhepOfferDto, {
    cameraMount: 'porton',
    offer: 'v=0',
    ...payload,
  });
  const errors = await validate(dto);
  return errors.map((error) => error.property);
}

describe('WhepOfferDto.quality', () => {
  it.each([[undefined], [null], ['main'], ['sub']])(
    'acepta %p',
    async (quality) => {
      await expect(errorsOf({ quality })).resolves.toEqual([]);
    },
  );

  it.each([['hd'], ['SUB'], [''], [1], [true], [['sub']]])(
    'rechaza %p (400 con el ValidationPipe)',
    async (quality) => {
      await expect(errorsOf({ quality })).resolves.toEqual(['quality']);
    },
  );
});
