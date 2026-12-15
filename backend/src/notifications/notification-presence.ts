/**
 * Presencia de los sockets autenticados: ¿la app está VISIBLE en alguna
 * conexión del usuario ahora mismo? Sirve para no mandar el aviso con la app
 * cerrada (Web Push) cuando el pop-up dentro de la app ya lo cubre.
 *
 * Reglas:
 *  - el estado es POR CONEXIÓN (un usuario puede tener varias pestañas o
 *    equipos) y vive solo en la memoria de este proceso: con varias instancias
 *    del backend cada una conoce solo los sockets que tiene conectados (si el
 *    usuario está visible en otra instancia, acá se envía el aviso externo; es
 *    el lado seguro, nunca se pierde un aviso);
 *  - una conexión nueva empieza como NO visible hasta que el cliente informe;
 *  - se limpia al desconectar (`remove`), así un cliente que se cae no queda
 *    "visible" para siempre;
 *  - la identidad la pone el SERVIDOR (el socket ya está autenticado): un
 *    cliente solo puede informar la visibilidad de SU conexión, nunca la de
 *    otro usuario.
 */

/** Evento que el cliente envía por el socket autenticado: `{ visible: boolean }`. */
export const PRESENCE_VISIBLE_EVENT = 'presence:visible';

/**
 * Lee el cuerpo del evento. Solo vale `{ visible: boolean }` (cualquier otra
 * cosa, incluidas claves de más, se ignora): devuelve `null` si no es válido.
 */
export function parsePresencePayload(raw: unknown): boolean | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const keys = Object.keys(raw);
  if (keys.length !== 1 || keys[0] !== 'visible') {
    return null;
  }
  const visible = (raw as { visible: unknown }).visible;
  return typeof visible === 'boolean' ? visible : null;
}

export class PresenceRegistry {
  /** `userId` -> sockets con la app visible. */
  private readonly visibleByUser = new Map<string, Set<string>>();
  /** `socketId` -> `userId` de los que informaron visibles (para limpiar sin buscar). */
  private readonly ownerOfVisibleSocket = new Map<string, string>();

  /** Registra la visibilidad de UNA conexión (`userId` lo fija el servidor, no el cliente). */
  setVisible(userId: string, socketId: string, visible: boolean): void {
    if (!visible) {
      this.remove(socketId);
      return;
    }
    const previousOwner = this.ownerOfVisibleSocket.get(socketId);
    if (previousOwner && previousOwner !== userId) {
      this.remove(socketId);
    }
    const sockets = this.visibleByUser.get(userId) ?? new Set<string>();
    sockets.add(socketId);
    this.visibleByUser.set(userId, sockets);
    this.ownerOfVisibleSocket.set(socketId, userId);
  }

  /** La conexión se fue (o dejó de estar visible). */
  remove(socketId: string): void {
    const userId = this.ownerOfVisibleSocket.get(socketId);
    if (userId === undefined) {
      return;
    }
    this.ownerOfVisibleSocket.delete(socketId);
    const sockets = this.visibleByUser.get(userId);
    if (!sockets) {
      return;
    }
    sockets.delete(socketId);
    if (sockets.size === 0) {
      this.visibleByUser.delete(userId);
    }
  }

  /** ¿Alguna conexión de este usuario tiene la app visible ahora? */
  hasVisibleConnection(userId: string): boolean {
    return (this.visibleByUser.get(userId)?.size ?? 0) > 0;
  }
}
