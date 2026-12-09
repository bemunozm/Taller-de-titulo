import { MAX_USER_AGENT_LENGTH, describeUserAgent } from './user-agent-label';

describe('etiqueta legible del equipo (parser acotado)', () => {
  it.each([
    [
      'Chrome en Windows',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    ],
    [
      'Edge en Windows',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0',
    ],
    [
      'Firefox en Linux',
      'Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0',
    ],
    [
      'Safari en Mac',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
    ],
    [
      'Safari en iPhone',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    ],
    [
      'Chrome en Android',
      'Mozilla/5.0 (Linux; Android 14; SM-A515F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
    ],
    [
      'Samsung Internet en Android',
      'Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36',
    ],
    [
      'Chrome en iPad',
      'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.153 Mobile/15E148 Safari/604.1',
    ],
  ])('%s', (label, userAgent) => {
    expect(describeUserAgent(userAgent)).toBe(label);
  });

  it('lo que no reconoce no falla', () => {
    expect(describeUserAgent(undefined)).toBe('Navegador desconocido');
    expect(describeUserAgent('')).toBe('Navegador desconocido');
    expect(describeUserAgent('curl/8.0')).toBe('Navegador desconocido');
    expect(describeUserAgent('Mozilla/5.0 (Windows NT 10.0)')).toBe(
      'Equipo Windows',
    );
  });

  it('solo examina el principio de un user agent gigante (sin costo desmedido)', () => {
    const huge = `${'a'.repeat(MAX_USER_AGENT_LENGTH)} Firefox/1 Windows`;
    const startedAt = Date.now();
    expect(describeUserAgent(huge)).toBe('Navegador desconocido');
    expect(describeUserAgent('x'.repeat(5_000_000))).toBe(
      'Navegador desconocido',
    );
    expect(Date.now() - startedAt).toBeLessThan(200);
  });

  it('la etiqueta nunca incluye el user agent crudo (versiones, modelo del equipo)', () => {
    const label = describeUserAgent(
      'Mozilla/5.0 (Linux; Android 14; SM-A515F) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36',
    );
    expect(label).not.toMatch(/SM-A515F|126|537/);
  });
});
