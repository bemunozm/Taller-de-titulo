import { SetMetadata } from '@nestjs/common';

/** Clave de metadata que lee `VisitorSessionGuard`. */
export const ALLOW_VISITOR_SESSIONS_KEY = 'concierge:allow-visitor-sessions';

/**
 * Lista blanca EXPLÍCITA de rutas HTTP que aceptan la sesión de un visitante
 * (kiosco virtual: el celular personal de quien escanea el QR impreso).
 * Hoy: `POST /concierge/qr/redeem`, `POST /concierge/voice/sessions`,
 * `POST /concierge/voice/sessions/:sessionId/end`,
 * `POST /concierge/session/:sessionId/status` y, de la llamada directa con el
 * residente, `POST /concierge/session/:sessionId/direct-call/{end,whip,whep}`
 * (tomar la llamada es solo del residente).
 *
 * Denegar por defecto: la sesión de visitante la obtiene cualquiera que vea el
 * afiche, así que `VisitorSessionGuard` responde 403 en toda ruta que no lleve
 * este decorador (a nivel de MÉTODO; no se admite en la clase). Una ruta nueva
 * del conserje queda cerrada para visitantes hasta marcarla.
 *
 * Voz: `request.visitor.visitorId` es la llave de "una llamada activa por
 * celular" y, con el `hubId`, de quién es dueño de una sesión.
 */
export const AllowVisitorSessions = (): MethodDecorator =>
  SetMetadata(ALLOW_VISITOR_SESSIONS_KEY, true);
