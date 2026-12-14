import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailService } from '../../mail/mail.service';
import { maskPhone, scrubPiiInText } from '../privacy/pii-mask';
import { errorMessage } from '../utils/error-message.util';
import {
  parseBooleanFlag,
  parseRetentionDays,
} from '../../config/env.validation';

/**
 * Dominio al que se manda el "SMS": Mailtrap convierte `sms+<número>@...` en
 * un SMS de prueba. Es un sandbox, no un proveedor de SMS real.
 */
export const SMS_GATEWAY_DOMAIN = 'sandbox.mailtrap.io';

/** Dominios de sandbox (el mensaje no llega a un teléfono real). */
const SANDBOX_SMS_DOMAINS: ReadonlySet<string> = new Set([
  'sandbox.mailtrap.io',
]);

/** ¿El destino del "SMS" es un sandbox de pruebas? */
export function isSandboxSmsDomain(domain: string): boolean {
  return SANDBOX_SMS_DOMAINS.has(domain.toLowerCase());
}

/**
 * Servicio para enviar SMS usando Mailtrap
 * Mailtrap soporta SMS testing en sandbox
 *
 * Corrección P7 (cyber B6, decisión de Nova): detrás de
 * `VISITOR_QR_SMS_ENABLED` (default `false`, validado en
 * config/env.validation.ts). El "SMS" es un email al sandbox de Mailtrap que
 * lleva el teléfono del visitante y el QR (una credencial de acceso).
 * Apagado: no se envía nada ni se registra el teléfono (ni enmascarado).
 * Encendido: el comportamiento de siempre, con logs enmascarados y un `warn`
 * en cada envío a un sandbox.
 */
@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);
  private readonly enabled: boolean;

  constructor(
    private readonly mailService: MailService,
    private readonly configService: ConfigService,
  ) {
    this.enabled = parseBooleanFlag(
      'VISITOR_QR_SMS_ENABLED',
      this.configService.get<string>('VISITOR_QR_SMS_ENABLED'),
      false,
    );
  }

  /** ¿Está habilitado el envío del QR por "SMS" (`VISITOR_QR_SMS_ENABLED`)? */
  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Envía un SMS con un QR code adjunto (simulado como imagen)
   * @param phone Número de teléfono del destinatario (formato: +56912345678)
   * @param visitorName Nombre del visitante
   * @param qrDataUrl QR code en formato data URL (base64)
   * @param visitId ID de la visita
   * @returns `true` si se envió; `false` si el envío está desactivado.
   */
  async sendQRCodeSMS(params: {
    phone: string;
    visitorName: string;
    qrDataUrl: string;
    visitId: string;
    /** Código corto escrito (respaldo del QR); opcional. */
    shortCode?: string | null;
    /** Nombre real del condominio de la visita (`null` si no se pudo leer). */
    condominiumName?: string | null;
  }): Promise<boolean> {
    const {
      phone,
      visitorName,
      qrDataUrl,
      visitId,
      shortCode,
      condominiumName,
    } = params;

    if (!this.enabled) {
      this.logger.debug(
        `Envío del QR por SMS desactivado (VISITOR_QR_SMS_ENABLED): visita ${visitId}`,
      );
      return false;
    }

    try {
      // Fase 4 · P7.L: sin el nombre del visitante y con el teléfono
      // enmascarado (docs/modulos/privacidad-ley-21719.md §3).
      this.logger.log(
        `📱 Enviando QR por SMS a ${maskPhone(phone)} (visita ${visitId})`,
      );
      this.warnIfSandbox(`el QR de la visita ${visitId}`);

      // Normalizar número de teléfono (remover espacios y caracteres especiales)
      const normalizedPhone = this.normalizePhoneNumber(phone);

      // Simular SMS mediante correo a Mailtrap (formato `sms+<número>@...`).
      // En producción esto se reemplazaría con una API de SMS real. El correo
      // sale por `MailService` con la plantilla común de Vigilia.
      await this.mailService.sendVisitorQr(
        `sms+${normalizedPhone}@${SMS_GATEWAY_DOMAIN}`,
        {
          visitorName,
          condominiumName: condominiumName ?? null,
          visitId,
          qrBase64: qrDataUrl.split('base64,')[1] ?? '',
          shortCode: shortCode ?? null,
          // El plazo EFECTIVO (RETENTION_VISITS_DAYS), el mismo que aplica el
          // barrido de retención: el correo no puede prometer otro.
          retentionDays: parseRetentionDays(
            'RETENTION_VISITS_DAYS',
            this.configService.get<string>('RETENTION_VISITS_DAYS'),
          ),
        },
      );

      this.logger.log(
        `✅ SMS/QR enviado exitosamente a ${maskPhone(normalizedPhone)} (visita ${visitId})`,
      );
      return true;
    } catch (error) {
      // Solo el mensaje (enmascarado): el error del transporte de correo
      // puede repetir el destinatario (`sms+<teléfono>@...`).
      this.logger.error(
        `❌ Error al enviar SMS a ${maskPhone(phone)} (visita ${visitId}): ${scrubPiiInText(errorMessage(error))}`,
      );
      throw error;
    }
  }

  /**
   * Normaliza el número de teléfono
   * Elimina espacios, guiones y caracteres especiales
   * Agrega +56 si es un número chileno sin código de país
   */
  private warnIfSandbox(what: string): void {
    if (isSandboxSmsDomain(SMS_GATEWAY_DOMAIN)) {
      this.logger.warn(
        `El "SMS" con ${what} va a un sandbox (${SMS_GATEWAY_DOMAIN}), no a un teléfono real`,
      );
    }
  }

  private normalizePhoneNumber(phone: string): string {
    // Remover espacios, guiones, paréntesis
    let normalized = phone.replace(/[\s\-()]/g, '');

    // Si empieza con 9 y tiene 9 dígitos, es un celular chileno sin código
    if (/^9\d{8}$/.test(normalized)) {
      normalized = `+56${normalized}`;
    }

    // Si no tiene +, agregarlo
    if (!normalized.startsWith('+')) {
      normalized = `+${normalized}`;
    }

    return normalized;
  }
}
