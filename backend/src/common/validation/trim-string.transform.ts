import { Transform } from 'class-transformer';

/**
 * Recorta los espacios de un texto antes de validarlo (`"  A  "` -> `"A"`),
 * para que `IsNotEmpty`/`MaxLength` midan lo que realmente se guarda. Un valor
 * que no es texto pasa intacto: lo rechaza el `IsString` del campo.
 */
export function TrimString(): PropertyDecorator {
  return Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );
}
