import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import * as webpush from 'web-push';
import {
  PushConfigService,
  VAPID_ENV,
  readVapidCredentials,
} from './push-config.service';

const keys = webpush.generateVAPIDKeys();
const env: Record<string, string> = {
  [VAPID_ENV.publicKey]: keys.publicKey,
  [VAPID_ENV.privateKey]: keys.privateKey,
  [VAPID_ENV.subject]: 'mailto:avisos@vigilia.example.cl',
};

const serviceWith = (values: Record<string, string | undefined>) =>
  new PushConfigService({
    get: (name: string) => values[name],
  } as unknown as ConfigService);

describe('PushConfigService (VAPID)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('con las tres variables el canal está activado y expone solo la clave pública', () => {
    const service = serviceWith(env);

    expect(service.enabled).toBe(true);
    expect(service.publicKey).toBe(keys.publicKey);
    expect(service.vapid?.privateKey).toBe(keys.privateKey);
  });

  it.each([
    ['sin ninguna', {}],
    ['falta la clave privada', { ...env, [VAPID_ENV.privateKey]: undefined }],
    ['falta la pública', { ...env, [VAPID_ENV.publicKey]: undefined }],
    ['falta el contacto', { ...env, [VAPID_ENV.subject]: undefined }],
    ['valores en blanco', { ...env, [VAPID_ENV.subject]: '   ' }],
  ])('%s: el canal queda DESACTIVADO (sin romper nada)', (_label, values) => {
    const service = serviceWith(values);

    expect(service.enabled).toBe(false);
    expect(service.publicKey).toBeNull();
    expect(service.vapid).toBeNull();
  });

  it('el arranque avisa con claridad cuando está desactivado, sin imprimir claves', () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);

    serviceWith({}).onModuleInit();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('DESACTIVADOS'));
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('VAPID_PUBLIC_KEY'),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('npm run vapid:generate'),
    );

    serviceWith(env).onModuleInit();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('ACTIVADOS'));
    const everything = [...warn.mock.calls, ...log.mock.calls]
      .flat()
      .join('\n');
    expect(everything).not.toContain(keys.privateKey);
    expect(everything).not.toContain(keys.publicKey);
  });

  it('readVapidCredentials recorta los espacios', () => {
    expect(readVapidCredentials((name) => ` ${env[name]} `)).toEqual({
      publicKey: keys.publicKey,
      privateKey: keys.privateKey,
      subject: 'mailto:avisos@vigilia.example.cl',
    });
  });
});
