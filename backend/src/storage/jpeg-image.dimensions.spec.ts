import { headerJpeg } from '../test-utils/face-fixtures';
import { readJpegDimensions } from './jpeg-image';

describe('readJpegDimensions', () => {
  it('lee ancho y alto del marcador SOF', () => {
    expect(readJpegDimensions(headerJpeg(112, 112))).toEqual({
      width: 112,
      height: 112,
    });
    expect(readJpegDimensions(headerJpeg(640, 480))).toEqual({
      width: 640,
      height: 480,
    });
  });

  it('rechaza lo que no es un JPEG bien formado', () => {
    const ok = headerJpeg();
    expect(readJpegDimensions(Buffer.alloc(0))).toBeNull();
    expect(readJpegDimensions(Buffer.from('no soy un jpeg'))).toBeNull();
    // Sin marcador final EOI.
    expect(readJpegDimensions(ok.subarray(0, ok.length - 2))).toBeNull();
    // Segmento que se sale del archivo.
    const broken = Buffer.from(ok);
    broken.writeUInt16BE(0x7fff, 4);
    expect(readJpegDimensions(broken)).toBeNull();
    // Datos (SOS) antes de un cuadro (SOF).
    expect(
      readJpegDimensions(
        Buffer.from([
          0xff, 0xd8, 0xff, 0xda, 0x00, 0x04, 0x00, 0x00, 0xff, 0xd9,
        ]),
      ),
    ).toBeNull();
    // Dimensión cero.
    expect(readJpegDimensions(headerJpeg(0, 112))).toBeNull();
  });

  it('un relleno de basura nunca cuelga el recorrido', () => {
    const junk = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
      Buffer.alloc(5000, 0xff),
      Buffer.from([0xff, 0xd9]),
    ]);
    expect(readJpegDimensions(junk)).toBeNull();
  });
});
