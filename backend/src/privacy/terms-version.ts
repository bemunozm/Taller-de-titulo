/**
 * Versión VIGENTE de los términos y condiciones de uso. Único lugar donde se
 * cambia, igual que `CURRENT_PRIVACY_POLICY_VERSION` (que se acepta JUNTO con
 * esta): `POST /auth/onboarding/accept-privacy` exige `termsVersion` y solo
 * acepta esta versión, `POST /auth/onboarding/complete` exige que la versión
 * aceptada sea esta y `GET /auth/user` la entrega como
 * `currentTermsVersion` para que el frontend sepa cuál mostrar.
 *
 * Formato `N.N` (ver `PRIVACY_POLICY_VERSION_PATTERN`). Al publicar una versión
 * nueva se sube este valor junto con el texto del frontend
 * (`frontend/src/legal/documents/02-terminos-y-condiciones-de-uso.md`) y con
 * `contracts/resident-onboarding.json` (`onboarding.termsVersion`; un test
 * falla si difieren). Quien YA terminó el onboarding con una versión anterior
 * NO es obligado en el servidor a aceptar la nueva: la aceptación solo se exige
 * en el cliente (pantalla "La política cambió").
 */
export const CURRENT_TERMS_VERSION = '1.0';

/**
 * Código de máquina del 400 de `POST /auth/onboarding/accept-privacy` cuando
 * la versión enviada (política o términos) no es la vigente: el cliente lo usa
 * para recargar y mostrar la versión nueva. Cuerpo:
 * `{ statusCode: 400, code, message, document: 'privacy' | 'terms' }`.
 */
export const LEGAL_VERSION_OUTDATED_CODE = 'LEGAL_VERSION_OUTDATED';
