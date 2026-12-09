import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { GetLogsQueryDto } from './get-logs-query.dto';
import { LogLevel } from '../entities/system-log.entity';

/** El mismo `ValidationPipe` que `main.ts`. */
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});

const run = (value: unknown): Promise<GetLogsQueryDto> =>
  pipe.transform(value, {
    type: 'query',
    metatype: GetLogsQueryDto,
  }) as Promise<GetLogsQueryDto>;

describe('GetLogsQueryDto: level', () => {
  it('un solo valor sigue funcionando', async () => {
    const query = await run({ level: 'ERROR' });

    expect(query.level).toEqual([LogLevel.ERROR]);
  });

  it('acepta una lista separada por comas (ERROR,FATAL)', async () => {
    const query = await run({ level: 'ERROR,FATAL' });

    expect(query.level).toEqual([LogLevel.ERROR, LogLevel.FATAL]);
  });

  it('tolera espacios alrededor de cada valor', async () => {
    const query = await run({ level: ' WARN , ERROR ' });

    expect(query.level).toEqual([LogLevel.WARN, LogLevel.ERROR]);
  });

  it('también acepta el parámetro repetido (level=ERROR&level=FATAL)', async () => {
    const query = await run({ level: ['ERROR', 'FATAL'] });

    expect(query.level).toEqual([LogLevel.ERROR, LogLevel.FATAL]);
  });

  it('sin level no filtra (undefined)', async () => {
    const query = await run({});

    expect(query.level).toBeUndefined();
  });

  it.each(['ERROR,NOPE', 'NOPE', 'error', 'ERROR,,FATAL', ''])(
    'rechaza %j con 400',
    async (bad) => {
      const error: unknown = await run({ level: bad }).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(BadRequestException);
    },
  );

  it('rechaza valores repetidos (ERROR,ERROR)', async () => {
    await expect(run({ level: 'ERROR,ERROR' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('GetLogsQueryDto: mensajes del level (en español)', () => {
  const messageOf = async (level: unknown): Promise<string[]> => {
    const error: unknown = await run({ level }).catch((e: unknown) => e);
    const body = (error as BadRequestException).getResponse() as {
      message: string[];
    };
    return body.message;
  };

  it('valor fuera del enum', async () => {
    expect(await messageOf('ERROR,NOPE')).toEqual([
      'level debe ser uno o varios (separados por coma) de: DEBUG, INFO, WARN, ERROR, FATAL',
    ]);
  });

  it('valores repetidos', async () => {
    expect(await messageOf('ERROR,ERROR')).toEqual([
      'level no admite valores repetidos',
    ]);
  });
});
