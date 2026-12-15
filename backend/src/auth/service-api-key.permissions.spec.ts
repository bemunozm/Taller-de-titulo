import {
  buildServiceKeyPermissions,
  extractServiceKeyOrganizationId,
  requiredServiceKeyPermissions,
  serviceKeyCanReadFaceGallery,
} from './service-api-key.permissions';

const ORG = '11111111-1111-4111-8111-111111111111';

describe('permisos de las API keys de servicio', () => {
  it('por defecto solo service:lpr y el condominio (sin galería de rostros)', () => {
    expect(buildServiceKeyPermissions(ORG)).toEqual({
      service: ['lpr'],
      org: [ORG],
    });
    expect(buildServiceKeyPermissions(ORG, { faceGallery: false })).toEqual({
      service: ['lpr'],
      org: [ORG],
    });
  });

  it('con faceGallery agrega face:[gallery] y el condominio se sigue leyendo', () => {
    const permissions = buildServiceKeyPermissions(ORG, { faceGallery: true });

    expect(permissions).toEqual({
      service: ['lpr'],
      org: [ORG],
      face: ['gallery'],
    });
    expect(extractServiceKeyOrganizationId(permissions)).toBe(ORG);
    expect(serviceKeyCanReadFaceGallery(permissions)).toBe(true);
  });

  it('la verificación del guard sigue exigiendo SOLO service:lpr (la galería se exige aparte)', () => {
    expect(requiredServiceKeyPermissions()).toEqual({ service: ['lpr'] });
  });

  it.each([
    ['null', null],
    ['texto', 'face:gallery'],
    ['sin face', { service: ['lpr'] }],
    ['face con otra acción', { face: ['other'] }],
    ['face como texto', { face: 'gallery' }],
  ])('serviceKeyCanReadFaceGallery rechaza %s', (_n, permissions) => {
    expect(serviceKeyCanReadFaceGallery(permissions)).toBe(false);
  });
});
