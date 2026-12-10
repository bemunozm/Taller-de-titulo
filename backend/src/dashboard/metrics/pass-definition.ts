import type { WhereExpressionBuilder } from 'typeorm';
import { DUPLICATE_ACCESS_DECISION } from '../../detections/access-decision';

/**
 * Definición ÚNICA de "paso" (una pasada vehicular) para las cifras del
 * sistema: un `AccessAttempt` que NO es `Duplicado` (una lectura que repite un
 * paso ya registrado nunca cuenta). Incluye `Registrado` (cámaras de solo
 * registro: el vehículo cruzó aunque no se evaluara su acceso) y las
 * decisiones pendientes/expiradas. Un paso peatonal es una fila de
 * `pedestrian_passages` (una por cruce, entrada o salida).
 *
 * La usan `DashboardMetricsService` (pantalla Métricas) y el resumen de Inicio
 * (`HomeAdminService`) para que ambas den la misma cifra.
 *
 * @param alias alias de `access_attempts` en la consulta.
 */
export function applyPassDefinition<T extends WhereExpressionBuilder>(
  qb: T,
  alias: string,
): T {
  return qb.andWhere(`${alias}.decision <> :duplicateDecision`, {
    duplicateDecision: DUPLICATE_ACCESS_DECISION,
  });
}
