import WebSocket from 'ws';

/**
 * Conexión del sideband de una sesión Live. Abstracción mínima sobre el
 * WebSocket para poder probar `LiveSidebandService` sin red.
 */
export interface SidebandConnection {
  readonly isOpen: boolean;
  send(data: string): void;
  close(): void;
  onOpen(listener: () => void): void;
  onMessage(listener: (raw: string) => void): void;
  onClose(listener: () => void): void;
  /** Solo el mensaje del error (nunca headers ni la URL con credenciales). */
  onError(listener: (message: string) => void): void;
}

export type SidebandConnectionFactory = (
  url: string,
  apiKey: string,
) => SidebandConnection;

/** Token de inyección de la fábrica (en pruebas se reemplaza por una falsa). */
export const SIDEBAND_CONNECTION_FACTORY = Symbol(
  'SIDEBAND_CONNECTION_FACTORY',
);

/** Tope de un mensaje del sideband (los `response.*` completos pesan unos KB). */
const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;
const HANDSHAKE_TIMEOUT_MS = 10_000;

function rawDataToString(data: WebSocket.RawData): string {
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString('utf8');
  }
  return Buffer.isBuffer(data)
    ? data.toString('utf8')
    : Buffer.from(data).toString('utf8');
}

/** Fábrica real: `ws` con `Authorization: Bearer <key>`. */
export const createWsSidebandConnection: SidebandConnectionFactory = (
  url,
  apiKey,
) => {
  const socket = new WebSocket(url, {
    headers: { Authorization: `Bearer ${apiKey}` },
    maxPayload: MAX_PAYLOAD_BYTES,
    handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
  });
  return {
    get isOpen() {
      return socket.readyState === WebSocket.OPEN;
    },
    send: (data) => socket.send(data),
    close: () => socket.close(),
    onOpen: (listener) => {
      socket.on('open', listener);
    },
    onMessage: (listener) => {
      socket.on('message', (data) => {
        listener(rawDataToString(data));
      });
    },
    onClose: (listener) => {
      socket.on('close', listener);
    },
    onError: (listener) => {
      socket.on('error', (error: Error) => {
        listener(error.message);
      });
    },
  };
};
