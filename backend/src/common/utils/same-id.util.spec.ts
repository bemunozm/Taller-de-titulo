import { isSameId } from './same-id.util';

describe('isSameId', () => {
  const UUID = 'abcdef12-3456-4789-abcd-ef0123456789';

  it('compara sin distinguir mayúsculas', () => {
    expect(isSameId(UUID, UUID.toUpperCase())).toBe(true);
    expect(isSameId(UUID, UUID)).toBe(true);
  });

  it('ids distintos, nulos o indefinidos no son el mismo', () => {
    expect(isSameId(UUID, 'abcdef12-3456-4789-abcd-ef0123456780')).toBe(false);
    expect(isSameId(UUID, null)).toBe(false);
    expect(isSameId(undefined, undefined)).toBe(false);
    expect(isSameId(null, null)).toBe(false);
  });
});
