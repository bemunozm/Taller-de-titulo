import { BadRequestException } from '@nestjs/common';
import {
  Between,
  LessThanOrEqual,
  MoreThanOrEqual,
  type FindOperator,
} from 'typeorm';

/**
 * Operador de rango (inclusivo) para una columna de fecha a partir de `from` y
 * `to` ISO ya validados (`@IsIsoInstant`). `undefined` si no hay ninguno; 400
 * si `from` es posterior a `to`.
 */
export function dateRangeFilter(
  from: string | undefined,
  to: string | undefined,
): FindOperator<Date> | undefined {
  const fromDate = from ? new Date(from) : undefined;
  const toDate = to ? new Date(to) : undefined;
  if (fromDate && toDate) {
    if (fromDate.getTime() > toDate.getTime()) {
      throw new BadRequestException('from no puede ser posterior a to');
    }
    return Between(fromDate, toDate);
  }
  if (fromDate) return MoreThanOrEqual(fromDate);
  if (toDate) return LessThanOrEqual(toDate);
  return undefined;
}
