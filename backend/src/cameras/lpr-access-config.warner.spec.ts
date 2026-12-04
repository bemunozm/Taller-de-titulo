/* eslint-disable @typescript-eslint/no-unsafe-member-access -- inspección de mock.calls en tests */
import { Logger } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { LprAccessConfigWarner } from './lpr-access-config.warner';
import type { Camera } from './entities/camera.entity';

describe('LprAccessConfigWarner (C5)', () => {
  let find: jest.Mock;
  let warner: LprAccessConfigWarner;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    find = jest.fn();
    warner = new LprAccessConfigWarner({
      find,
    } as unknown as Repository<Camera>);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    warn.mockRestore();
  });

  const camera = (id: string, lprSettings: unknown): Camera =>
    ({ id, name: `Cam ${id}`, lprSettings }) as unknown as Camera;

  it('avisa UNA vez con el conteo y los nombres de las cámaras que solo registran', async () => {
    find.mockResolvedValue([
      camera('1', null),
      camera('2', { action: 'access' }),
      camera('3', {}),
      camera('4', { action: 'register' }),
    ]);

    await expect(warner.warnAboutRegisterOnlyCameras()).resolves.toBe(3);

    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0][0]);
    expect(message).toContain('3 cámara(s)');
    expect(message).toContain('Cam 1');
    expect(message).toContain('Cam 3');
    expect(message).not.toContain('Cam 2');
  });

  it('solo consulta cámaras con LPR habilitado', async () => {
    find.mockResolvedValue([]);

    await warner.warnAboutRegisterOnlyCameras();

    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({ where: { enableLpr: true } }),
    );
  });

  it('lista hasta 20 y resume el resto', async () => {
    find.mockResolvedValue(
      Array.from({ length: 25 }, (_, i) => camera(String(i), null)),
    );

    await warner.warnAboutRegisterOnlyCameras();

    const message = String(warn.mock.calls[0][0]);
    expect(message).toContain('25 cámara(s)');
    expect(message).toContain('y 5 más');
    expect(message).not.toContain('Cam 24');
  });

  it('sin cámaras que solo registren: no avisa; si la consulta falla, no lanza', async () => {
    find.mockResolvedValue([camera('1', { action: 'access' })]);
    await expect(warner.warnAboutRegisterOnlyCameras()).resolves.toBe(0);
    expect(warn).not.toHaveBeenCalled();

    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    find.mockRejectedValue(new Error('BD'));
    await expect(warner.onApplicationBootstrap()).resolves.toBeUndefined();
    error.mockRestore();
  });
});
