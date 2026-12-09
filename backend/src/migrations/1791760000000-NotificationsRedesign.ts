import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Rediseño de Notificaciones (modelo de avisos, preferencias y avisos con la
 * app cerrada).
 *
 *  - `notifications`: columnas `eventKey` (clave estable del catálogo),
 *    `needsResponse`/`resolvedAt`/`resolvedById`/`resolution` (UNA sola fuente
 *    de verdad de los avisos que piden respuesta, que reemplaza a
 *    `requiresAction`/`actionTaken`/`actionData` y a `data.requiresAction`/
 *    `data.expiresAt`), `responseRefType`/`responseRefId` (qué se responde),
 *    `targetPath`, `dedupeKey` y `groupId`.
 *  - Tablas nuevas: `notification_preferences`, `notification_settings` y
 *    `push_devices`.
 *  - DATOS EXISTENTES (se migran aquí, no se descartan):
 *      * `eventKey` sale del tipo legado (y del título en los `SYSTEM_ALERT`).
 *      * `needsResponse`: los `VISITOR_ARRIVAL` y los `UNKNOWN_VEHICLE` que
 *        llevaban `data.requiresAction`. El vencimiento de estos sale de
 *        `data.expiresAt` y el vínculo (`responseRef*`) de `data.visitId` /
 *        `data.attemptId`.
 *      * Resueltos: los `VISITOR_ARRIVAL` con `actionTaken` (aprobada, rechazada
 *        o vencida por fin de sesión) y los de vehículo cuya detección ya no
 *        está pendiente (se lee la decisión y quién respondió de
 *        `access_attempts`). El resto queda "pendiente" o "vencido" según su
 *        `expiresAt`, que se deriva al leer.
 *      * Minimización (irreversible: `down` no puede restaurarla): se quitan el
 *        RUT, el teléfono y el motivo del visitante (`data.visitor`) y el
 *        `data.reason`; la patente se enmascara con el mismo criterio del
 *        proyecto (`AB**12`, ver `maskPlate`) en `data.plate`,
 *        `data.visitor.plate` y en el `title`/`message` de los avisos antiguos.
 *        Es idempotente y acotada: no toca lo que ya está enmascarado (lleva
 *        `*`) y en los textos solo enmascara el valor guardado en `data` o
 *        una patente de 6 caracteres en mayúsculas (`AB1234`, `ABCD12`).
 *      * Un `data.expiresAt` ilegible (fecha imposible) se trata como nulo y no
 *        aborta la migración; el aviso que pide respuesta y queda sin
 *        vencimiento se deja ya vencido (si no, quedaría "pendiente" para
 *        siempre).
 *  - Las filas que el cron de vencimiento había borrado (soft delete) siguen
 *    borradas.
 *
 * `down`: devuelve `requiresAction`/`actionTaken`/`actionData` desde las
 * columnas nuevas y quita todo lo demás; las preferencias, los ajustes y los
 * equipos suscritos se pierden.
 */
export class NotificationsRedesign1791760000000 implements MigrationInterface {
  name = 'NotificationsRedesign1791760000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // --- Ayudantes temporales (viven solo en esta sesión) ------------------
    // Conversión tolerante: un texto que parece fecha pero no lo es (`2026-13-45T..`)
    // da NULL en vez de abortar la migración.
    await queryRunner.query(`
      CREATE FUNCTION pg_temp.notif_safe_timestamptz(value text) RETURNS timestamptz
      LANGUAGE plpgsql IMMUTABLE AS $$
      BEGIN
        RETURN value::timestamptz;
      EXCEPTION WHEN others THEN
        RETURN NULL;
      END
      $$
    `);
    // Misma regla que `maskPlate` (src/common/privacy/pii-mask.ts): mayúsculas,
    // sin separadores, 2 primeros + asteriscos + 2 últimos; con menos de 5, `***`.
    await queryRunner.query(`
      CREATE FUNCTION pg_temp.notif_mask_plate(plate text) RETURNS text
      LANGUAGE sql IMMUTABLE AS $$
        SELECT CASE
          WHEN length(n.value) < 5 THEN '***'
          ELSE substr(n.value, 1, 2) || repeat('*', length(n.value) - 4) || substr(n.value, length(n.value) - 1)
        END
        FROM (SELECT regexp_replace(upper(substr(coalesce(plate, ''), 1, 64)), '[^A-Z0-9]', '', 'g') AS value) n
      $$
    `);

    // --- Tablas nuevas -----------------------------------------------------
    await queryRunner.query(
      `CREATE TABLE "push_devices" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "userId" uuid NOT NULL, "organizationId" uuid, "endpoint" character varying(1024) NOT NULL, "p256dh" character varying(255) NOT NULL, "auth" character varying(255) NOT NULL, "label" character varying(80) NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "lastSeenAt" TIMESTAMP WITH TIME ZONE NOT NULL, "lastSuccessAt" TIMESTAMP WITH TIME ZONE, "consecutiveFailures" integer NOT NULL DEFAULT '0', "deletedAt" TIMESTAMP WITH TIME ZONE, CONSTRAINT "PK_46b68decfd1164e1a796f48dc4a" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_push_devices_user" ON "push_devices" ("userId") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_push_devices_endpoint" ON "push_devices" ("endpoint") `,
    );
    await queryRunner.query(
      `CREATE TABLE "notification_settings" ("userId" uuid NOT NULL, "dndEnabled" boolean NOT NULL DEFAULT false, "dndFrom" character varying(5) NOT NULL DEFAULT '22:00', "dndTo" character varying(5) NOT NULL DEFAULT '07:00', "dndAllowUrgent" boolean NOT NULL DEFAULT true, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_5a8ffc3b89343043c9440d631e2" PRIMARY KEY ("userId"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "notification_preferences" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "userId" uuid NOT NULL, "eventKey" character varying(64) NOT NULL, "inApp" boolean, "push" boolean, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_e94e2b543f2f218ee68e4f4fad2" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_notification_preferences_user_event" ON "notification_preferences" ("userId", "eventKey") `,
    );

    // --- Columnas nuevas de `notifications` -------------------------------
    await queryRunner.query(
      `ALTER TABLE "notifications" ADD "eventKey" character varying(64)`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" ADD "needsResponse" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" ADD "resolvedAt" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" ADD "resolvedById" uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" ADD "resolution" character varying(24)`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" ADD "responseRefType" character varying(32)`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" ADD "responseRefId" character varying(64)`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" ADD "targetPath" character varying(255)`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" ADD "dedupeKey" character varying(128)`,
    );
    await queryRunner.query(`ALTER TABLE "notifications" ADD "groupId" uuid`);

    // --- Datos existentes ---------------------------------------------------
    await queryRunner.query(`
      UPDATE "notifications" SET "eventKey" = CASE "type"::text
        WHEN 'VISIT_CHECK_IN' THEN 'visit.arrived'
        WHEN 'VISIT_CHECK_OUT' THEN 'visit.left'
        WHEN 'VISIT_APPROVED' THEN 'visit.created'
        WHEN 'VISIT_REJECTED' THEN 'visit.cancelled'
        WHEN 'VISIT_EXPIRING_SOON' THEN 'visit.expiring'
        WHEN 'VISIT_EXPIRED' THEN 'visit.expired'
        WHEN 'VISIT_COMPLETED' THEN 'visit.completed'
        WHEN 'VISITOR_ARRIVAL' THEN 'intercom.call'
        WHEN 'ACCESS_DENIED' THEN 'vehicle.unauthorized'
        WHEN 'UNKNOWN_VEHICLE' THEN CASE
          WHEN "data"->>'requiresAction' = 'true' THEN 'vehicle.pending'
          ELSE 'vehicle.unauthorized' END
        WHEN 'VEHICLE_DETECTED' THEN 'plate.read-allowed'
        WHEN 'VEHICLE_REGISTERED' THEN 'vehicle.changed'
        WHEN 'VEHICLE_UPDATED' THEN 'vehicle.changed'
        WHEN 'VEHICLE_REMOVED' THEN 'vehicle.changed'
        WHEN 'FAMILY_UPDATE' THEN 'family.member-changed'
        WHEN 'FAMILY_INVITATION' THEN 'family.member-changed'
        WHEN 'FAMILY_MEMBER_ADDED' THEN 'family.member-changed'
        WHEN 'FAMILY_MEMBER_REMOVED' THEN 'family.member-changed'
        WHEN 'SYSTEM_INFO' THEN 'system.test'
        WHEN 'SYSTEM_ALERT' THEN CASE
          WHEN "title" LIKE 'Acción del agente%pendiente%' THEN 'agent.action-pending'
          WHEN "title" LIKE 'Acción del agente%' THEN 'agent.action-resolved'
          WHEN "title" LIKE 'Apertura automática%'
            OR "title" LIKE 'Visita aprobada%'
            OR "title" LIKE 'Visita con QR%' THEN 'gate.not-opened'
          WHEN "title" LIKE 'Códigos escritos%' THEN 'kiosk.codes-blocked'
          ELSE 'system.errors' END
        ELSE 'system.errors' END
    `);

    await queryRunner.query(`
      UPDATE "notifications"
         SET "needsResponse" = true
       WHERE "type"::text = 'VISITOR_ARRIVAL'
          OR ("type"::text = 'UNKNOWN_VEHICLE' AND "data"->>'requiresAction' = 'true')
    `);
    await queryRunner.query(`
      UPDATE "notifications"
         SET "expiresAt" = pg_temp.notif_safe_timestamptz("data"->>'expiresAt')
       WHERE "needsResponse" = true
         AND "expiresAt" IS NULL
         AND "data"->>'expiresAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
    `);
    // Sin vencimiento válido no hay espera que mostrar: queda vencido, no "pendiente" para siempre.
    await queryRunner.query(`
      UPDATE "notifications"
         SET "expiresAt" = "createdAt"
       WHERE "needsResponse" = true
         AND "expiresAt" IS NULL
    `);
    await queryRunner.query(`
      UPDATE "notifications"
         SET "responseRefType" = 'concierge-request',
             "responseRefId" = COALESCE("data"->>'visitId', "data"->>'sessionId')
       WHERE "type"::text = 'VISITOR_ARRIVAL'
         AND COALESCE("data"->>'visitId', "data"->>'sessionId') IS NOT NULL
    `);
    await queryRunner.query(`
      UPDATE "notifications"
         SET "responseRefType" = 'detection-attempt',
             "responseRefId" = "data"->>'attemptId'
       WHERE "type"::text = 'UNKNOWN_VEHICLE'
         AND "needsResponse" = true
         AND "data"->>'attemptId' IS NOT NULL
    `);

    // Resueltos: citófono (ya llevaba `actionTaken`).
    await queryRunner.query(`
      UPDATE "notifications"
         SET "resolvedAt" = CASE
               WHEN "actionData"->>'timestamp' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
               THEN COALESCE(pg_temp.notif_safe_timestamptz("actionData"->>'timestamp'), "createdAt")
               ELSE "createdAt" END,
             "resolution" = CASE
               WHEN "actionData"->>'approved' = 'true' THEN 'approved'
               WHEN "actionData"->>'reason' IN ('session_ended', 'session_timeout') THEN 'expired'
               ELSE 'rejected' END
       WHERE "needsResponse" = true AND "actionTaken" = true
    `);
    // Resueltos: vehículo pendiente cuya detección ya tiene decisión.
    await queryRunner.query(`
      UPDATE "notifications" n
         SET "resolvedAt" = COALESCE(a."respondedAt", a."updatedAt"),
             "resolvedById" = a."responded_by_id",
             "resolution" = CASE a."decision"
               WHEN 'Permitido' THEN 'approved'
               WHEN 'Denegado' THEN 'rejected'
               ELSE 'expired' END
        FROM "access_attempts" a
       WHERE n."responseRefType" = 'detection-attempt'
         AND n."responseRefId" = a."id"::text
         AND n."resolvedAt" IS NULL
         AND a."decision" <> 'Pendiente'
    `);

    // Destino de las filas que lo permiten.
    await queryRunner.query(`
      UPDATE "notifications"
         SET "targetPath" = '/traceability/' || ("data"->>'attemptId')
       WHERE "eventKey" IN ('vehicle.pending', 'vehicle.unauthorized')
         AND "data"->>'attemptId' ~ '^[0-9a-fA-F-]{36}$'
    `);
    await queryRunner.query(`
      UPDATE "notifications"
         SET "targetPath" = '/visits?visit=' || ("data"->>'visitId')
       WHERE "eventKey" LIKE 'visit.%'
         AND "data"->>'visitId' ~ '^[0-9a-fA-F-]{36}$'
    `);

    // Minimización: sin RUT, teléfono ni motivo del visitante, y sin `data.reason`.
    await queryRunner.query(`
      UPDATE "notifications"
         SET "data" = (("data" #- '{visitor,rut}') #- '{visitor,phone}') #- '{visitor,reason}'
       WHERE jsonb_typeof("data"->'visitor') = 'object'
         AND ("data"->'visitor' ?| ARRAY['rut', 'phone', 'reason'])
    `);
    await queryRunner.query(`
      UPDATE "notifications"
         SET "data" = "data" - 'reason'
       WHERE jsonb_typeof("data") = 'object' AND "data" ? 'reason'
    `);
    // Patente: primero el texto (con el valor que dice `data`, aún sin enmascarar)...
    for (const path of ['plate', 'visitor,plate']) {
      const jsonPath = `{${path}}`;
      await queryRunner.query(
        `
        UPDATE "notifications"
           SET "message" = replace("message", "data" #>> $1::text[], pg_temp.notif_mask_plate("data" #>> $1::text[])),
               "title" = replace("title", "data" #>> $1::text[], pg_temp.notif_mask_plate("data" #>> $1::text[]))
         WHERE jsonb_typeof("data" #> $1::text[]) = 'string'
           AND length("data" #>> $1::text[]) >= 5
           AND "data" #>> $1::text[] !~ '\\*'
        `,
        [jsonPath],
      );
      // ...y después el propio dato.
      await queryRunner.query(
        `
        UPDATE "notifications"
           SET "data" = jsonb_set("data", $1::text[], to_jsonb(pg_temp.notif_mask_plate("data" #>> $1::text[])))
         WHERE jsonb_typeof("data" #> $1::text[]) = 'string'
           AND "data" #>> $1::text[] !~ '\\*'
        `,
        [jsonPath],
      );
    }
    // Patentes de 6 caracteres en mayúsculas que quedaron en el texto de los
    // avisos de vehículos, visitas, citófono y portón (`ABCD12`, `AB1234`).
    for (const column of ['message', 'title']) {
      await queryRunner.query(`
        UPDATE "notifications"
           SET "${column}" = regexp_replace("${column}", '\\m([A-Z]{2})([A-Z0-9]{2})([0-9]{2})\\M', '\\1**\\3', 'g')
         WHERE "eventKey" ~ '^(vehicle|plate|visit|intercom|gate)\\.'
           AND "${column}" ~ '\\m[A-Z]{2}[A-Z0-9]{2}[0-9]{2}\\M'
      `);
    }

    // --- Columnas retiradas -------------------------------------------------
    await queryRunner.query(
      `ALTER TABLE "notifications" DROP COLUMN "requiresAction"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" DROP COLUMN "actionTaken"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" DROP COLUMN "actionData"`,
    );

    // --- Índices y claves ---------------------------------------------------
    await queryRunner.query(
      `CREATE INDEX "IDX_notifications_group" ON "notifications" ("groupId") WHERE "groupId" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_notifications_dedupe" ON "notifications" ("recipientId", "dedupeKey", "createdAt") WHERE "dedupeKey" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_notifications_response_ref" ON "notifications" ("responseRefType", "responseRefId") WHERE "responseRefType" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_notifications_pending_response" ON "notifications" ("recipientId") WHERE "needsResponse" = true AND "resolvedAt" IS NULL AND "deletedAt" IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "push_devices" ADD CONSTRAINT "FK_22a1b129dd4362e82805c087853" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_settings" ADD CONSTRAINT "FK_5a8ffc3b89343043c9440d631e2" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_preferences" ADD CONSTRAINT "FK_b70c44e8b00757584a393225593" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );

    await queryRunner.query(
      `DROP FUNCTION pg_temp.notif_safe_timestamptz(text)`,
    );
    await queryRunner.query(`DROP FUNCTION pg_temp.notif_mask_plate(text)`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "notification_preferences" DROP CONSTRAINT "FK_b70c44e8b00757584a393225593"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_settings" DROP CONSTRAINT "FK_5a8ffc3b89343043c9440d631e2"`,
    );
    await queryRunner.query(
      `ALTER TABLE "push_devices" DROP CONSTRAINT "FK_22a1b129dd4362e82805c087853"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_notifications_pending_response"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_notifications_response_ref"`,
    );
    await queryRunner.query(`DROP INDEX "public"."IDX_notifications_dedupe"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_notifications_group"`);

    await queryRunner.query(
      `ALTER TABLE "notifications" ADD "actionData" jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" ADD "actionTaken" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" ADD "requiresAction" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(`
      UPDATE "notifications"
         SET "requiresAction" = "needsResponse",
             "actionTaken" = ("resolvedAt" IS NOT NULL)
       WHERE "needsResponse" = true
    `);

    await queryRunner.query(
      `ALTER TABLE "notifications" DROP COLUMN "groupId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" DROP COLUMN "dedupeKey"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" DROP COLUMN "targetPath"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" DROP COLUMN "responseRefId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" DROP COLUMN "responseRefType"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" DROP COLUMN "resolution"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" DROP COLUMN "resolvedById"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" DROP COLUMN "resolvedAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" DROP COLUMN "needsResponse"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" DROP COLUMN "eventKey"`,
    );

    await queryRunner.query(
      `DROP INDEX "public"."UQ_notification_preferences_user_event"`,
    );
    await queryRunner.query(`DROP TABLE "notification_preferences"`);
    await queryRunner.query(`DROP TABLE "notification_settings"`);
    await queryRunner.query(`DROP INDEX "public"."UQ_push_devices_endpoint"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_push_devices_user"`);
    await queryRunner.query(`DROP TABLE "push_devices"`);
  }
}
