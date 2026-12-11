/**
 * Versión VIGENTE de la política de privacidad. Único lugar donde se cambia:
 * `POST /auth/onboarding/accept-privacy` solo acepta esta versión,
 * `POST /auth/onboarding/complete` exige que la versión aceptada sea esta y
 * `GET /auth/user` la entrega como `currentPrivacyPolicyVersion` para que el
 * frontend sepa cuál mostrar.
 *
 * Formato `N.N` (ver `PRIVACY_POLICY_VERSION_PATTERN`). Al publicar una versión
 * nueva se sube este valor junto con el texto del frontend y con
 * `contracts/resident-onboarding.json` (`onboarding.privacyPolicyVersion`; un
 * test falla si difieren). `complete` exige la versión vigente a quien aún no
 * termina el onboarding. Quien YA lo terminó con una versión anterior NO es
 * obligado todavía a aceptar la nueva (su `onboardingCompletedAt` no se borra
 * y nada en el backend depende de la aceptación): queda para la entrega
 * siguiente. La aceptación solo se exige en el cliente.
 */
export const CURRENT_PRIVACY_POLICY_VERSION = '5.0';
