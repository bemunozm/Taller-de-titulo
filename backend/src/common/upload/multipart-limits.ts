import type { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';

/**
 * Límites de multer/busboy. `fieldNestingDepth` y `fieldArrayIndexLimit`
 * existen en multer >= 2.x pero todavía no en `@types/multer`.
 */
export type MultipartLimits = NonNullable<MulterOptions['limits']> & {
  fieldNestingDepth?: number;
  fieldArrayIndexLimit?: number;
};

/**
 * Límites estrictos para un endpoint que recibe UN archivo y a lo sumo unos
 * pocos campos de texto cortos y planos. Sin ellos multer solo acota el tamaño
 * del archivo: una request con miles de campos, un campo de 1 MB (el default
 * de `fieldSize`) o nombres anidados (`a[0][1]...`) infla memoria y CPU antes
 * de que el handler (o el feature flag) decida nada.
 *
 *  - `fields`/`parts`: cuántos campos de texto se aceptan y el total de
 *    partes (campos + archivo).
 *  - `fieldSize`/`fieldNameSize`: bytes máximos del valor y del nombre.
 *  - `fieldNestingDepth: 0` y `fieldArrayIndexLimit: 0`: nombres planos.
 *  - `headerPairs`: cabeceras por parte (el default de busboy es 2000).
 */
export function singleFileLimits(options: {
  fileSize: number;
  fields: number;
  fieldSize: number;
  fieldNameSize: number;
}): MultipartLimits {
  return {
    fileSize: options.fileSize,
    files: 1,
    fields: options.fields,
    parts: options.fields + 1,
    fieldSize: options.fieldSize,
    fieldNameSize: options.fieldNameSize,
    headerPairs: 16,
    fieldNestingDepth: 0,
    fieldArrayIndexLimit: 0,
  };
}
