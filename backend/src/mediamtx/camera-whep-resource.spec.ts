import {
  cameraWhepResource,
  isCameraWhepResource,
} from './camera-whep-resource';

const SECRET = '11111111-2222-4333-8444-555555555555';

describe('camera-whep-resource', () => {
  it('acepta solo /<path de la cámara>/whep/<uuid>', () => {
    expect(
      cameraWhepResource(`/acceso__sub/whep/${SECRET}`, 'acceso__sub'),
    ).toBe(`/acceso__sub/whep/${SECRET}`);
    expect(cameraWhepResource(`/live/cam1/whep/${SECRET}`, '/live/cam1')).toBe(
      `/live/cam1/whep/${SECRET}`,
    );
  });

  it.each([
    ['otro path', `/exterior/whep/${SECRET}`, 'acceso'],
    ['otro host', `http://otro/acceso/whep/${SECRET}`, 'acceso'],
    ['secreto raro', '/acceso/whep/../../v3', 'acceso'],
    ['WHIP', `/acceso/whip/${SECRET}`, 'acceso'],
    ['ruta de llamada', `/call/x/visitor/whep/${SECRET}`, 'call/x/visitor'],
    ['no string', 42, 'acceso'],
  ])('rechaza %s', (_label, location, path) => {
    expect(cameraWhepResource(location, path)).toBeNull();
  });

  it('isCameraWhepResource: nada de call/, .. ni segmentos vacíos', () => {
    expect(isCameraWhepResource(`/acceso/whep/${SECRET}`)).toBe(true);
    expect(isCameraWhepResource(`/call/x/visitor/whep/${SECRET}`)).toBe(false);
    expect(isCameraWhepResource(`/../v3/whep/${SECRET}`)).toBe(false);
    expect(isCameraWhepResource(`//acceso/whep/${SECRET}`)).toBe(false);
    expect(isCameraWhepResource('/acceso/whep/x')).toBe(false);
  });
});
