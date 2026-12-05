import { NotFoundException, StreamableFile } from '@nestjs/common';
import { EventEmitter } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import { imageResponse } from './send-image';

describe('imageResponse', () => {
  it('fija Cache-Control privado, nosniff y el content-type', () => {
    const set = jest.fn();
    const once = jest.fn();
    const file = imageResponse(
      { set, once } as never,
      {
        stream: Readable.from([Buffer.from('x')]),
        contentType: 'image/jpeg',
        contentLength: 1,
      },
      'no',
    );

    expect(file).toBeInstanceOf(StreamableFile);
    expect(file.getHeaders()).toMatchObject({
      type: 'image/jpeg',
      length: 1,
    });
    expect(set).toHaveBeenCalledWith({
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
  });

  it('si el cliente corta la descarga (close), el stream de origen se destruye', () => {
    const emitter = new EventEmitter();
    const stream = new PassThrough();
    imageResponse(
      {
        set: jest.fn(),
        once: (event: string, listener: () => void) =>
          emitter.once(event, listener),
      } as never,
      { stream, contentType: 'image/jpeg', contentLength: null },
      'no',
    );

    emitter.emit('close');

    expect(stream.destroyed).toBe(true);
  });

  it('sin imagen: 404 con el mensaje dado (mismo que un recurso ajeno)', () => {
    expect(() =>
      imageResponse(
        { set: jest.fn(), once: jest.fn() } as never,
        null,
        'Imagen no encontrada',
      ),
    ).toThrow(new NotFoundException('Imagen no encontrada'));
  });
});
