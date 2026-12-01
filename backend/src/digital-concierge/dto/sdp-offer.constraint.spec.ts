import { SdpOfferConstraint } from './sdp-offer.constraint';

const LIMIT = 32 * 1024;
const HEAD = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=x:';

/** SDP de exactamente `bytes` bytes UTF-8: relleno ASCII y, si hace falta, '€' (3 bytes). */
function sdpOfBytes(bytes: number, multibyteChars: number): string {
  const euro = '€'.repeat(multibyteChars);
  const ascii = 'a'.repeat(
    bytes - Buffer.byteLength(HEAD, 'utf8') - multibyteChars * 3,
  );
  return HEAD + euro + ascii;
}

describe('SdpOfferConstraint (borde de 32 KB en bytes UTF-8)', () => {
  const constraint = new SdpOfferConstraint();

  it('exactamente 32 KB en ASCII: válido; un byte más: inválido', () => {
    expect(constraint.validate(sdpOfBytes(LIMIT, 0))).toBe(true);
    expect(constraint.validate(sdpOfBytes(LIMIT + 1, 0))).toBe(false);
  });

  it('exactamente 32 KB con caracteres multibyte: válido', () => {
    const sdp = sdpOfBytes(LIMIT, 100);
    expect(Buffer.byteLength(sdp, 'utf8')).toBe(LIMIT);
    expect(sdp.length).toBeLessThan(LIMIT);
    expect(constraint.validate(sdp)).toBe(true);
  });

  it('un carácter de 3 bytes que cruza el borde (32 KB - 1 + "€"): inválido', () => {
    const sdp = sdpOfBytes(LIMIT - 1, 0) + '€';
    expect(Buffer.byteLength(sdp, 'utf8')).toBe(LIMIT + 2);
    expect(constraint.validate(sdp)).toBe(false);
  });

  it('menos de 32768 caracteres pero más de 32768 bytes: inválido', () => {
    const sdp = HEAD + '€'.repeat(11_000);
    expect(sdp.length).toBeLessThan(LIMIT);
    expect(Buffer.byteLength(sdp, 'utf8')).toBeGreaterThan(LIMIT);
    expect(constraint.validate(sdp)).toBe(false);
  });

  it('emoji (4 bytes, 2 unidades UTF-16) en el borde: cuenta bytes, no unidades', () => {
    const sdp = sdpOfBytes(LIMIT - 4, 0) + '😀';
    expect(Buffer.byteLength(sdp, 'utf8')).toBe(LIMIT);
    expect(constraint.validate(sdp)).toBe(true);
    expect(constraint.validate(sdp + 'a')).toBe(false);
  });

  it('sin m=audio o vacío: inválido aunque quepa', () => {
    expect(constraint.validate('v=0\r\nm=video 9 RTP/AVP 96\r\n')).toBe(false);
    expect(constraint.validate('')).toBe(false);
    expect(constraint.validate(123)).toBe(false);
  });
});
