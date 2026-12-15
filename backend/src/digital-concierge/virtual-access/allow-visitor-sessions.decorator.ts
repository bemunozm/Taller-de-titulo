import { SetMetadata } from '@nestjs/common';

/** Clave de metadata que lee `VisitorSessionGuard`. */
export const ALLOW_VISITOR_SESSIONS_KEY = 'concierge:allow-visitor-sessions';

/**
 * Lista blanca EXPLÍCITA de rutas HTTP que aceptan la sesión de un visitante
 * (kiosco virtual: el celular personal de quien escanea el QR impreso).
 * Hoy solo `POST /concierge/qr/redeem`.
 *
 * Denegar por defecto: la sesión de visitante la obtiene cualquiera que vea el
 * afiche, así que `VisitorSessionGuard` responde 403 en toda ruta que no lleve
 * este decorador (a nivel de MÉTODO; no se admite en la clase). Una ruta nueva
 * del conserje queda cerrada para visitantes hasta marcarla.
 *
 * Fase siguiente (voz): `request.visitor.visitorId` será la llave de "una
 * llamada activa por celular"; las rutas de llamada se marcarán aquí.
 */
export const AllowVisitorSessions = (): MethodDecorator =>
  SetMetadata(ALLOW_VISITOR_SESSIONS_KEY, true);
