# Documentos legales de Vigilia: paquete para revisión legal

Fecha del paquete: 14 de diciembre de 2026. Estado: **borradores para revisión de un abogado**; ninguno está publicado ni firmado en esta versión.

## 1. Qué es Vigilia, en breve

Vigilia es una plataforma de control de acceso para condominios. Hoy funciona como **piloto académico** (proyecto de título) en un condominio de Santiago. Sus funciones:

- **Portón vehicular por patente:** abre automáticamente solo a vehículos registrados. Si no reconoce un vehículo, decide una persona.
- **Visitas:** el residente registra a su visita, que recibe un código QR por correo.
- **Asistente de voz con IA ("Sofía"):** atiende en el citófono o el kiosko. Nunca aprueba una visita por sí sola: avisa al residente, que decide.
- **Cámaras:** detectan situaciones de riesgo (las fotos se analizan con IA de OpenAI) y pueden registrar a las personas que cruzan una puerta.
- **Rostro del residente (opcional, mayores de 18 años):** el residente puede registrar su rostro con su autorización. En una cámara, el sistema compara en modo de prueba ("en sombra") el rostro de quienes cruzan. Esa comparación no abre nada ni avisa a nadie: su resultado solo lo ven la administración y el soporte del operador.
- **Cuentas:** residentes (16 años o más), administración y conserjería. Cada uno tiene permisos según su rol.

**Roles propuestos:**
- **Responsable del tratamiento:** la comunidad de copropietarios, representada por su administrador.
- **Encargado:** la entidad que opera Vigilia.
- **Subencargados:** netcup (servidores en Alemania), Cloudflare (imágenes), OpenAI (EE.UU.), Resend (correo, EE.UU.) y Tailscale (red cifrada, EE.UU.).

## 2. Marco legal considerado

- La **Ley 21.719** modifica la Ley 19.628. Su vigencia fue postergada al **15 de octubre de 2027** por la **Ley 21.855** (Diario Oficial del 23 de noviembre de 2026, CVE 2907953).
- Hasta esa fecha rige la **Ley 19.628**.
- Los documentos se redactaron para cumplir **ya** con la Ley 21.719. Así no habrá que rehacerlos en 2027, y las autorizaciones biométricas que se reciban desde ahora seguirán siendo válidas con la ley nueva.
- Normas complementarias consideradas:
  - Ley 21.442 de Copropiedad Inmobiliaria (registro de copropietarios y ocupantes, art. 9);
  - Ley 19.496 del consumidor, si los residentes fueran consumidores;
  - Ley 19.799 de documentos y firma electrónica;
  - Oficio CPLT 2309/2017 sobre videovigilancia, como referencia.
- La Agencia de Protección de Datos Personales aún no está operativa. No hay guías, modelos de contrato ni lista de países con protección adecuada.
- **Advertencia:** las citas de artículos se tomaron de una lectura resumida del texto refundido de la BCN. Hay que cotejar el texto literal antes de publicar.

## 3. Los documentos

| N.° | Documento | Para quién | Cómo se presenta | Versión |
|---|---|---|---|---|
| 01 | [Política de privacidad](../../frontend/src/legal/documents/01-politica-de-privacidad.md) | Toda persona cuyos datos trata el sistema: residentes, visitas, personal y quienes pasan por las cámaras | Página pública de la aplicación; se acepta al crear la cuenta y de nuevo en cada versión mayor | 6.0 (reemplaza a la 5.0, hoy publicada) |
| 02 | [Términos y condiciones de uso](../../frontend/src/legal/documents/02-terminos-y-condiciones-de-uso.md) | Usuarios de la aplicación: residentes, administración y conserjería | Aceptación en la aplicación (nuevo; hoy no existe) | 1.0 |
| 03 | [Condiciones del servicio para condominios](../../frontend/src/legal/documents/03-condiciones-del-servicio-para-condominios.md) | La comunidad de copropietarios (contrato entre empresas) | Contrato firmado | 1.0 |
| 04 | [Contrato de encargo de tratamiento](../../frontend/src/legal/documents/04-contrato-de-encargo-de-tratamiento.md) | Comunidad (responsable) y operador (encargado), art. 15 bis | Anexo del 03, firmado | 1.0 |
| 05 | [Autorización para el tratamiento biométrico](../../frontend/src/legal/documents/05-autorizacion-tratamiento-biometrico.md) | Residente mayor de 18 años que decide registrar su rostro | Pantalla aparte en la aplicación, con casillas; queda constancia de la fecha, la versión, el texto exacto, la IP y el navegador | 2.0 (reemplaza a la 1.1, hoy publicada) |
| 06 | [Avisos y carteles](../../frontend/src/legal/documents/06-avisos-y-carteles.md) | Cualquier persona en los accesos | Cartel físico, aviso del kiosko, saludo de la asistente, pie de los correos y texto de las casillas | 1.0 |
| 07 | [Compromiso de confidencialidad del personal](../../frontend/src/legal/documents/07-compromiso-de-confidencialidad-del-personal.md) | Administración, conserjería, guardias y soporte del operador | Firma (en papel o electrónica simple) | 1.0 |
| 08 | [Evaluación de impacto (EIPD)](08-evaluacion-de-impacto.md) | Documento interno del responsable y del encargado (art. 15 ter) | Interno; se revisa cada año y ante cada cambio relevante | 1.0 |
| 09 | [Protocolo de brechas y de derechos](09-protocolo-de-brechas-y-derechos.md) | Procedimiento interno del responsable y del encargado | Interno | 1.0 |

### Dónde viven

Los documentos 01 a 07 son públicos: su texto está en `frontend/src/legal/documents/` y la aplicación los muestra en `/privacy-policy` y en el centro legal `/legal`. Las "Notas para revisión legal" nunca se muestran en la aplicación. Los marcadores sin completar aparecen como "Por completar". El 08 y el 09 son documentos internos y quedan en esta carpeta.

### Cómo leerlos

- **`[[MARCADOR]]`:** son datos que faltan, como la razón social, el RUT, el domicilio, el correo, plazos o el precio. La lista completa está en la sección 6.
- **"Nota para revisión legal":** las dudas jurídicas concretas aparecen en bloques así, junto al texto que afectan. Son 58 en total.
- **Textos honestos:** los textos para personas no afirman nada que no esté verificado. Por ejemplo, no dicen que un contrato con un proveedor esté firmado si no lo está.

## 4. Preguntas prioritarias para el abogado

1. **Comparación facial de personas que no registraron su rostro (riesgo principal).** En la cámara donde se activa, el sistema calcula en memoria el código facial de **toda** persona que cruza para compararlo con los rostros registrados, y luego lo descarta. Está encendida desde el 11 de diciembre de 2026 en una puerta del piloto.
   - ¿Es tratamiento de un dato sensible sin consentimiento, con la Ley 19.628 y con la Ley 21.719?
   - ¿Existe alguna base legal?
   - ¿Corresponde alguna medida sobre lo ya procesado?
   - La evaluación de impacto (08) recomienda suspenderla hasta tener su opinión, y los documentos 03 y 04 la condicionan a esa opinión.
2. **Quién es el responsable.** ¿La comunidad de copropietarios, el administrador o la empresa administradora? ¿Qué órgano debe aprobar la contratación y el uso de cámaras, lectura de patentes y biometría (asamblea o comité), y con qué quórum?
3. **Bases de licitud mientras rija la Ley 19.628.** Esa ley no contempla el interés legítimo, que la 21.719 sí admite. ¿Cómo se sostienen hasta octubre de 2027 la videovigilancia, la lectura de patentes y la asistente de voz? Se propone usar el reglamento de copropiedad y un acuerdo de la asamblea.
4. **Transferencias internacionales.** Las principales son la voz y las imágenes a OpenAI (EE.UU.) y los correos a Resend (EE.UU.). No hay lista de países adecuados. ¿Bastan las cláusulas contractuales de cada proveedor?
5. **Identidad legal del operador.** Hoy Vigilia la desarrollan personas naturales como proyecto de título. ¿Conviene constituir una entidad antes de firmar el 03 y el 04? ¿Cómo se trata el piloto gratuito?
6. **Prueba del consentimiento.** ¿Basta la aceptación por casilla, que guarda la versión, el texto exacto (con hash), la fecha, la IP y el navegador? Interesa en particular para la autorización biométrica (Leyes 19.628, 19.799 y 21.719, art. 12).
7. **Residentes como consumidores.** ¿Aplica la Ley 19.496 a los términos de uso (02)? ¿Son válidos los límites de responsabilidad?
8. **Uso de datos para investigación.** Durante el piloto se usaron grabaciones reales para calibrar el sistema. ¿Es compatible con la finalidad original? ¿Convierte al operador en responsable? ¿Qué autorización hace falta?

## 5. Acciones operativas pendientes (las cumple Vigilia o la comunidad, no el abogado)

| Acción | Documento que la exige | Estado |
|---|---|---|
| Decidir si se suspende la comparación facial de personas no registradas | 08, 03 cl. 4.5, 04 cl. 5.3 | Pendiente: decisión del operador y la comunidad |
| Aceptar el acuerdo de tratamiento de datos (DPA) de OpenAI, o apagar el análisis de imágenes con IA | 01 §5, 04 anexo C, 08 | No aceptado |
| Revisar los acuerdos de tratamiento de netcup, Cloudflare, Resend y Tailscale | 04 anexo C | No revisados |
| Confirmar la región del almacenamiento de imágenes en Cloudflare (recomendado: Unión Europea) | 01, 04, 05 | Sin confirmar |
| Fijar el plazo de conservación de los respaldos de la base de datos | 01, 04, 05 | Sin definir |
| Instalar los carteles del documento 06 | 06, 03 cl. 4.2 | Pendiente |
| Obtener el acuerdo de la asamblea o del comité | 03 | Pendiente |
| Agregar el aviso de privacidad a los correos de visitas e invitaciones | 06 §E, 02 §7.2 | Requiere un cambio en la aplicación |
| Crear la pantalla de aceptación de los términos (02) y del compromiso (07), y guardar qué versión de los términos aceptó cada usuario (hoy solo se guarda la versión de la política) | 02, 07 | Requiere un cambio en la aplicación |
| Publicar la política 6.0 y la autorización 2.0 en la aplicación | 01, 05 | Después del visto bueno del abogado |

## 6. Marcadores por completar

**Identificación del operador (encargado)**
- `[[OPERADOR_RAZON_SOCIAL]]`
- `[[OPERADOR_RUT]]`
- `[[OPERADOR_DOMICILIO]]`
- `[[OPERADOR_CORREO]]`
- `[[OPERADOR_REPRESENTANTE]]`

**Identificación de la comunidad (responsable)**
- `[[COMUNIDAD_NOMBRE]]`
- `[[COMUNIDAD_RUT]]`
- `[[COMUNIDAD_DOMICILIO]]`
- `[[ADMINISTRADOR_NOMBRE]]`
- `[[CORREO_PRIVACIDAD]]`
- `[[DELEGADO_PROTECCION_DATOS]]` (solo si se designa)

**Acuerdo de la comunidad**
- `[[ORGANO_QUE_AUTORIZA]]`
- `[[FECHA_ACUERDO]]`

**Datos técnicos y plazos de los datos**
- `[[REGION_ALMACENAMIENTO_IMAGENES]]`
- `[[PLAZO_RESPALDOS]]`
- `[[PLAZO_DEVOLUCION_DATOS]]`

**Condiciones comerciales y del contrato**
- `[[PRECIO]]`
- `[[FORMA_DE_PAGO]]`
- `[[PLAZO_CONTRATO]]`
- `[[PLAZO_AVISO_TERMINO]]`
- `[[PLAZO_AVISO_CAMBIOS]]`
- `[[PLAZO_RETIRO_EQUIPOS]]`
- `[[TOPE_RESPONSABILIDAD]]`
- `[[CIUDAD_TRIBUNALES]]`

**Soporte**
- `[[NIVEL_DE_SERVICIO]]`
- `[[CANAL_SOPORTE]]`
- `[[TIEMPO_RESPUESTA_SOPORTE]]`

**Contratos con proveedores**
- `[[ESTADO_DPA_NETCUP]]`
- `[[ESTADO_DPA_CLOUDFLARE]]`
- `[[ESTADO_DPA_RESEND]]`
- `[[ESTADO_DPA_TAILSCALE]]`

**Vigencia**
- `[[FECHA_VIGENCIA]]`
