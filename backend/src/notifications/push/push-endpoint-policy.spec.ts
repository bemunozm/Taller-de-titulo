import { BadRequestException } from '@nestjs/common';
import {
  AUTH_SECRET_PATTERN,
  P256DH_PATTERN,
  isAllowedPushHost,
  normalizePushEndpoint,
} from './push-endpoint-policy';

describe('política de endpoints de Web Push (anti SSRF)', () => {
  describe('acepta los servicios de push de los navegadores conocidos', () => {
    it.each([
      'https://fcm.googleapis.com/fcm/send/abc:APA91bExample-_token',
      'https://fcm.googleapis.com/wp/abcdef',
      'https://updates.push.services.mozilla.com/wpush/v2/gAAAAAB-token',
      'https://web.push.apple.com/QGaaaaaaaaaaaa',
      'https://api.push.apple.com/3/device/abc',
      'https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB',
    ])('%s', (endpoint) => {
      expect(normalizePushEndpoint(endpoint)).toBe(new URL(endpoint).href);
    });
  });

  describe('rechaza destinos que no son un servicio de push conocido', () => {
    it.each([
      ['http plano', 'http://fcm.googleapis.com/fcm/send/abc'],
      ['otro host', 'https://example.com/push/abc'],
      ['loopback', 'https://localhost/push'],
      ['IP de loopback', 'https://127.0.0.1/push'],
      ['IP interna', 'https://10.0.0.5/push'],
      ['metadatos de la nube', 'https://169.254.169.254/latest/meta-data'],
      ['IPv6', 'https://[::1]/push'],
      [
        'subdominio engañoso (sufijo)',
        'https://fcm.googleapis.com.evil.com/fcm/send/abc',
      ],
      [
        'dominio con el nombre dentro',
        'https://evil-fcm.googleapis.com.attacker.io/x',
      ],
      ['solo el sufijo sin subdominio', 'https://push.apple.com/x'],
      [
        'credenciales en la URL',
        'https://user:pass@fcm.googleapis.com/fcm/send/abc',
      ],
      ['usuario sin clave', 'https://user@fcm.googleapis.com/fcm/send/abc'],
      ['puerto distinto', 'https://fcm.googleapis.com:8443/fcm/send/abc'],
      ['fragmento', 'https://fcm.googleapis.com/fcm/send/abc#x'],
      ['esquema file', 'file:///etc/passwd'],
      ['esquema javascript', 'javascript:alert(1)'],
      ['no es una URL', 'no-es-una-url'],
      ['vacío', ''],
    ])('%s', (_label, endpoint) => {
      expect(() => normalizePushEndpoint(endpoint)).toThrow(
        BadRequestException,
      );
    });

    it('barra invertida, espacios y caracteres de control (los parsers discrepan)', () => {
      for (const endpoint of [
        'https://evil.com\\@fcm.googleapis.com/fcm/send/abc',
        'https://fcm.googleapis.com/fcm/send/a b',
        'https://fcm.googleapis.com/fcm/send/abc\n',
        'https://fcm.googleapis.com/\u0000',
      ]) {
        expect(() => normalizePushEndpoint(endpoint)).toThrow(
          BadRequestException,
        );
      }
    });

    it('endpoint demasiado largo', () => {
      const long = `https://fcm.googleapis.com/fcm/send/${'a'.repeat(1100)}`;
      expect(() => normalizePushEndpoint(long)).toThrow(BadRequestException);
    });

    it('no es una cadena', () => {
      expect(() =>
        normalizePushEndpoint(undefined as unknown as string),
      ).toThrow(BadRequestException);
    });
  });

  it('el host se compara en minúsculas y el resultado queda normalizado', () => {
    expect(
      normalizePushEndpoint('https://FCM.GoogleAPIs.com/fcm/send/AbC'),
    ).toBe('https://fcm.googleapis.com/fcm/send/AbC');
  });

  it('isAllowedPushHost', () => {
    expect(isAllowedPushHost('fcm.googleapis.com')).toBe(true);
    expect(isAllowedPushHost('x.push.apple.com')).toBe(true);
    expect(isAllowedPushHost('push.apple.com')).toBe(false);
    expect(isAllowedPushHost('notify.windows.com')).toBe(false);
    expect(isAllowedPushHost('evilfcm.googleapis.com')).toBe(false);
  });

  it('formato de las claves de la suscripción (base64url)', () => {
    expect(P256DH_PATTERN.test('B'.repeat(87))).toBe(true);
    expect(P256DH_PATTERN.test('B'.repeat(40))).toBe(false);
    expect(P256DH_PATTERN.test(`${'B'.repeat(86)}+`)).toBe(false);
    expect(AUTH_SECRET_PATTERN.test('a'.repeat(22))).toBe(true);
    expect(AUTH_SECRET_PATTERN.test('a'.repeat(10))).toBe(false);
  });
});
