# Protocolo de brechas de seguridad y de atención de derechos de los titulares — Sistema Vigilia en [[COMUNIDAD_NOMBRE]]

**Versión 1.0 (borrador para revisión legal)**
**Vigente desde:** [[FECHA_VIGENCIA]]

**Marco:** Ley 19.628 sobre Protección de la Vida Privada, hoy vigente, y Ley 21.719 que la modifica, que rige desde el 15 de octubre de 2027 (Ley 21.855). Este documento está redactado para cumplir ya con la Ley 21.719.

**Uso:** procedimiento interno, obligatorio para la comunidad de copropietarios [[COMUNIDAD_NOMBRE]] (responsable del tratamiento, representada por su administrador) y para [[OPERADOR_RAZON_SOCIAL]] (Vigilia, encargado del tratamiento). Forma parte del contrato de encargo (04-contrato-de-encargo-de-tratamiento.md) y desarrolla lo que la política de privacidad (01-politica-de-privacidad.md) promete a los titulares.

**Contactos designados**

| Rol | Persona | Medio | Reemplazo |
|---|---|---|---|
| Contacto de privacidad de la comunidad | [[ADMINISTRADOR_NOMBRE]] | [[CORREO_PRIVACIDAD]] / teléfono: [[ ]] | [[ ]] |
| Contacto de seguridad del operador | [[ ]] | [[OPERADOR_CORREO]] / teléfono: [[ ]] | [[ ]] |
| Delegado de protección de datos (si existe) | [[DELEGADO_PROTECCION_DATOS]] | [[ ]] | — |

---

# Parte A. Brechas de seguridad

## A.1 Qué es una brecha

Es todo incidente de seguridad que provoque la **destrucción, pérdida, alteración, comunicación o acceso no autorizados** de datos personales, sea accidental o intencional (art. 14 sexies). Ejemplos en Vigilia:

- **Acceso indebido.** Una persona sin autorización accede a la aplicación, a la base de datos, al depósito de imágenes o a las cámaras. Puede ser por robo de contraseñas, de una llave de servicio o de la credencial del grabador (NVR).
- **Datos entre condominios.** Un usuario de un condominio ve datos de otro.
- **Divulgación.** Se publican o comparten imágenes de las cámaras, fotos de pasos, recortes de rostro o listas de residentes fuera de su finalidad, incluso por el propio personal: capturas de pantalla, envío por WhatsApp, redes sociales.
- **Pérdida o robo de equipos.** Se pierde o roban un equipo con sesión abierta (computador de conserjería, teléfono del administrador) o el equipo puente de las cámaras.
- **Errores de configuración.** El depósito de imágenes queda público, se exponen respaldos, se vuelcan secretos en registros.
- **Exposición de datos biométricos.** Se filtra cualquier dato biométrico: códigos faciales, recortes o archivos de prueba con vectores.
- **Incidentes en proveedores.** Un incidente en un subencargado (netcup, Cloudflare, OpenAI, Resend, Tailscale) que afecte datos del condominio.
- **Pérdida de disponibilidad.** Pérdida de datos o de disponibilidad con efecto sobre los titulares. Por ejemplo, la caída del sistema que obliga a abrir accesos sin registro.

Ante la duda, **se trata como brecha** y se registra. Descartarla después es mejor que no haberla registrado.

## A.2 Detección y primer aviso

Cualquier persona que detecte o sospeche una brecha la informa **de inmediato**: personal de conserjería, administración, residentes, el operador o un proveedor.

- **Si está en el condominio:** al contacto de privacidad de la comunidad.
- **Si es del operador o de un proveedor:** al contacto de seguridad del operador.

Ninguno debe intentar "investigar por su cuenta" si con ello borra evidencia. Por ejemplo, no se reinician equipos ni se borran mensajes antes de que el operador lo indique, salvo que sea necesario para contener la brecha.

**Señales que el operador vigila:**

- intentos de acceso fallidos y bloqueos por límite de intentos;
- accesos a las imágenes y a los resultados faciales fuera de lo habitual, según la auditoría;
- uso de llaves de servicio desde orígenes desconocidos;
- alertas de los proveedores y avisos de vulnerabilidades en componentes del sistema.

## A.3 Clasificación de severidad

| Nivel | Criterio | Ejemplos |
|---|---|---|
| **Crítica** | Datos sensibles (biométricos), datos de menores de 14 años, datos de muchos titulares, o riesgo de daño físico o patrimonial | Fuga de códigos faciales; acceso de un tercero a las cámaras en vivo; exposición del padrón de residentes con RUT y teléfonos |
| **Alta** | Datos personales comunes de varios titulares con riesgo de uso indebido | Fotos de patentes o de pasos publicadas; acceso de un usuario a otro condominio |
| **Media** | Pocos titulares, datos de bajo impacto, contenida rápido | Un correo de visita enviado a un destinatario equivocado |
| **Baja** | Sin acceso efectivo a datos, o datos ya anonimizados | Intento de intrusión bloqueado; equipo perdido con sesión ya expirada y sin datos locales |

La severidad se revisa a medida que se conocen los hechos.

## A.4 Plazos

| Paso | Quién | Plazo |
|---|---|---|
| Aviso interno | Quien detecta → contacto de la comunidad o del operador | Inmediato |
| Aviso del encargado al responsable | Operador → contacto de privacidad de la comunidad | **Lo antes posible, con un objetivo máximo de 24 horas** desde que el operador tiene conocimiento, aunque falte información (se completa después) |
| Contención inicial | Operador (y comunidad, si es en sitio) | En cuanto se confirma |
| Aviso del responsable a la Agencia de Protección de Datos Personales | Comunidad, con apoyo del operador | **Sin dilaciones indebidas** (art. 14 sexies). La ley no fija un número de horas; como meta interna, **72 horas** desde que el responsable tiene conocimiento |
| Aviso a los titulares afectados | Comunidad, con apoyo del operador | Sin dilaciones indebidas cuando la brecha afecte **datos sensibles** (incluidos los biométricos), **datos de menores de 14 años** o **datos relativos a obligaciones económicas**, y, como buena práctica que va más allá del art. 14 sexies, cuando exista un **riesgo alto** para sus derechos |
| Informe de cierre | Operador y comunidad | Dentro de 30 días desde el cierre |

> **Nota para revisión legal:** Confirmar en el literal del art. 14 sexies:
> (a) los supuestos exactos en que se avisa a los titulares;
> (b) si se permite el aviso por un medio público cuando el aviso individual sea desproporcionado;
> (c) el contenido mínimo que la Agencia pueda exigir.
>
> A diciembre de 2026 la Agencia no ha publicado formato ni canal de notificación, y hasta el 15 de octubre de 2027 rige la Ley 19.628, que no contempla este deber. Se propone aplicarlo desde ya como buena práctica.

## A.5 Contención (catálogo para este sistema)

El operador elige las que correspondan y deja constancia de cada una en el registro (A.8):

1. **Cuentas comprometidas.** Deshabilitar la cuenta, cerrar sus sesiones y forzar el cambio de contraseña. Si es una cuenta de personal, revisar en la auditoría qué vio o hizo.
2. **Llaves de servicio** de los procesos de visión, del módulo del portón o de la galería facial. Revocarlas y emitir llaves nuevas con los permisos mínimos.
3. **Secretos del servidor.** Rotar las credenciales de la base de datos y del depósito de imágenes, la clave de firma de sesiones, la clave del proveedor de IA y la del correo. Rotar también las claves de notificaciones push si fueron expuestas.
4. **Cámaras y equipo puente.**
   - Cortar el equipo puente: apagarlo o sacarlo de la red privada.
   - Cambiar la contraseña del usuario del grabador.
   - Revisar que el usuario del grabador siga con permiso de "solo vista en vivo".
5. **Reconocimiento facial.**
   - Pasar las cámaras a modo "apagado".
   - Apagar el registro facial con el interruptor general. La galería queda vacía y se deja de guardar resultados. Quien quiera revocar su autorización sigue pudiendo hacerlo.
6. **Proveedor de IA.** Desactivar el análisis de imágenes y el asistente de voz si el incidente involucra al proveedor.
7. **Depósito de imágenes.** Verificar que siga privado, revocar las credenciales expuestas y revisar los accesos.
8. **Preservación de evidencia.** Exportar los registros de auditoría y de sistema relevantes **antes** de que corra su plazo de borrado (30 días los técnicos, 365 la auditoría) y guardarlos cifrados con acceso restringido.
9. **Continuidad del acceso.** Si se apaga el sistema, la conserjería opera los accesos de forma manual y deja un registro escrito. Ese registro también es dato personal y se trata con la misma reserva.

## A.6 Contenido mínimo de cada aviso

**Del encargado al responsable** (y del responsable a la Agencia):

1. Descripción de la brecha: qué pasó, cuándo ocurrió, cuándo se detectó y cómo.
2. Categorías de datos y de titulares afectados, y su número aproximado.
3. Consecuencias probables para los titulares.
4. Medidas adoptadas y propuestas para contenerla y mitigar sus efectos.
5. Punto de contacto para más información.
6. Si falta información, qué falta y cuándo se espera tenerla.

**A los titulares:** en lenguaje claro, qué pasó, qué datos suyos se vieron afectados, qué riesgos tiene, qué se hizo, qué puede hacer la persona para protegerse y a quién contactar.

## A.7 Plantillas

### A.7.1 Aviso a la Agencia de Protección de Datos Personales

> **Asunto:** Notificación de brecha de seguridad de datos personales — [[COMUNIDAD_NOMBRE]]
>
> **Responsable:** Comunidad de copropietarios [[COMUNIDAD_NOMBRE]], RUT [[COMUNIDAD_RUT]], domicilio [[COMUNIDAD_DOMICILIO]], representada por [[ADMINISTRADOR_NOMBRE]]. Contacto: [[CORREO_PRIVACIDAD]].
> **Encargado involucrado:** [[OPERADOR_RAZON_SOCIAL]], RUT [[OPERADOR_RUT]]. [Subencargado, si corresponde.]
>
> 1. **Descripción:** [qué ocurrió], ocurrido el [fecha y hora aproximadas], detectado el [fecha y hora] por [medio].
> 2. **Datos afectados:** [categorías: p. ej., imágenes de cámaras, patentes, nombre y RUT, códigos biométricos faciales].
> 3. **Titulares afectados:** [categorías: residentes, visitas, personal] — número aproximado: [N].
> 4. **Consecuencias probables:** [ ].
> 5. **Medidas adoptadas:** [contención y mitigación]. **Medidas propuestas:** [ ].
> 6. **Aviso a los titulares:** [realizado el … por … / se realizará el … / no corresponde porque …].
> 7. **Información pendiente:** [ ], que se informará a más tardar el [fecha].

### A.7.2 Aviso a los titulares

> **Asunto:** Aviso importante sobre tus datos personales en el sistema de acceso de [[COMUNIDAD_NOMBRE]]
>
> Hola, [nombre]:
>
> El [fecha] detectamos un incidente de seguridad en el sistema de control de acceso del condominio, que opera con Vigilia. [Descripción breve y clara de qué pasó.]
>
> **Qué datos tuyos se vieron afectados:** [ ].
> **Qué puede significar para ti:** [ ].
> **Qué hicimos:** [ ].
> **Qué te recomendamos:** [p. ej., cambiar tu contraseña; estar atento a mensajes que usen tu nombre o tu RUT; revocar el registro de tu rostro desde Mi perfil].
>
> Si tienes preguntas o quieres ejercer tus derechos, escríbenos a [[CORREO_PRIVACIDAD]]. También puedes presentar un reclamo ante la Agencia de Protección de Datos Personales.
>
> [[ADMINISTRADOR_NOMBRE]], administración de [[COMUNIDAD_NOMBRE]]

## A.8 Registro de incidentes

El operador mantiene un registro de **todos** los incidentes, incluidos los que no se notificaron, con estos campos:

- número;
- fechas de ocurrencia, detección, aviso al responsable, aviso a la Agencia y aviso a los titulares;
- descripción y severidad;
- datos y titulares afectados;
- medidas de contención;
- decisión de notificar o no, con su fundamento;
- causa raíz, lecciones aprendidas y estado.

El registro se conserva **5 años** y se entrega a la comunidad cuando lo pida.

> **Nota para revisión legal:** El plazo de 5 años es una propuesta: coincide con el período en que las sanciones figuran en el Registro Nacional de Sanciones (art. 39). Validar si conviene otro plazo, considerando la prescripción de las infracciones.

## A.9 Cierre y lecciones aprendidas

Dentro de 30 días desde el cierre, el operador entrega un informe con:

- la causa raíz;
- las medidas correctivas, con su responsable y plazo;
- la revisión de si hay que actualizar la evaluación de impacto (08-evaluacion-de-impacto.md), la política de privacidad o este protocolo.

---

# Parte B. Atención de los derechos de los titulares

## B.1 Derechos y canal

Toda persona cuyos datos trata el sistema puede ejercer los siguientes derechos (arts. 5 a 11):

- **Acceso:** saber qué datos suyos se tratan.
- **Rectificación:** corregirlos.
- **Supresión:** borrarlos.
- **Oposición:** oponerse a un tratamiento.
- **Portabilidad:** recibir sus datos en un formato de uso común.
- **Bloqueo temporal:** suspender el tratamiento mientras se resuelve otra solicitud.
- **Oposición a decisiones automatizadas:** pedir que una persona revise la decisión (art. 8 bis).
- **Revocación del consentimiento** que haya dado, en particular el del registro del rostro.

**Canal único:** el correo [[CORREO_PRIVACIDAD]], publicado en la política de privacidad, en el cartel de cámaras y en el kiosko. También se reciben solicitudes por escrito o en persona en la administración. Quien las reciba debe registrarlas y derivarlas el mismo día al contacto de privacidad.

**Responsable de responder:** la comunidad, a través de su administrador. El operador **asiste** con las herramientas del sistema y responde a la comunidad dentro de **5 días hábiles**, según el contrato de encargo. Si una solicitud llega directo al operador, este la deriva a la comunidad dentro de 2 días hábiles y **no** la responde por su cuenta.

## B.2 Verificación de identidad

Antes de entregar o modificar datos, se verifica que quien pide es el titular o su representante. La verificación debe ser proporcional: no se piden más datos de los que ya existen en el sistema.

- **Residente con cuenta:** basta que escriba desde el correo registrado en su cuenta o que lo haga desde la aplicación con su sesión.
- **Visita o tercero sin cuenta:** nombre, RUT y un dato que permita encontrar sus registros. Por ejemplo, la patente, la fecha aproximada de la visita o la unidad visitada. Si pide imágenes, una descripción que permita encontrarlas: fecha, hora aproximada, acceso.
- **Representante:** poder o documento que acredite la representación. Para menores de edad, quien tenga su cuidado personal.

Si la identidad no se puede verificar, se responde pidiendo los antecedentes que faltan. **El plazo corre desde que se completan.**

> **Nota para revisión legal:** Validar que suspender el plazo hasta completar los antecedentes sea compatible con el art. 11.

## B.3 Plazos

| Solicitud | Plazo de respuesta |
|---|---|
| Acceso, rectificación, supresión, oposición, portabilidad, revocación | **30 días corridos** desde la recepción, prorrogables **una vez por 30 días** con aviso fundado al titular (art. 11) |
| Bloqueo temporal | **2 días hábiles** (art. 8 ter) |
| Revisión humana de una decisión automatizada | Dentro de los mismos 30 días, y lo antes posible si afecta el ingreso de la persona |

Ejercer los derechos es **gratuito**. Si no hay respuesta en plazo, o si el titular no está conforme, puede reclamar ante la Agencia de Protección de Datos Personales. Toda respuesta debe recordárselo.

> **Nota para revisión legal:** Confirmar el plazo para reclamar ante la Agencia (la investigación indica 30 días hábiles, arts. 11 y 41) y si debe informarse en cada respuesta.

## B.4 Cómo se atiende cada derecho

### Acceso y portabilidad

- **Residente con cuenta:** puede descargar sus datos en cualquier momento desde **Mi perfil → Privacidad y mis datos → Descargar mis datos**. Es un archivo en formato estructurado (JSON) con:
  - su perfil, hogar y unidad, vehículos, las visitas que creó, las solicitudes para sumar personas a su hogar y sus notificaciones;
  - sus autorizaciones de rostro y tomas activas, sin imágenes ni códigos;
  - los pasos en que el sistema lo propuso o un administrador lo confirmó.
- **Lo que la descarga no incluye** se pide por correo y lo entrega la administración con apoyo del operador: registros de acceso y de patentes, conversaciones con el asistente, imágenes de las cámaras y registros de auditoría.
- **Visitas:** se buscan sus registros por RUT o patente y se entregan por escrito.
- **Copia de imágenes de cámaras:**
  - Solo de las que todavía existan, porque las imágenes se borran a los 30 días.
  - Antes de entregarla, **se difumina a las demás personas** y las patentes de terceros.
  - Es un procedimiento manual. Si no es posible difuminar sin destruir la información, se informa al titular y se le ofrece verla en presencia de la administración.
- **Rostro:** nunca se entrega el código numérico. Se informa qué existe: tomas, fechas, autorización y resultados de comparación.

### Rectificación

- El residente corrige sus datos de contacto en **Mi perfil → Información personal**.
- La administración corrige los datos que el residente no puede modificar: RUT, unidad, hogar y vehículos.
- Los datos de una visita los corrige la administración.

### Supresión y oposición

- La administración usa la **función de supresión** del sistema. Se busca por **RUT**, por **patente** o por **cuenta de usuario**, y anonimiza o borra en el condominio:
  - visitas, conversaciones del asistente y notificaciones;
  - detecciones y registros de patentes;
  - solicitudes de invitación;
  - datos de la cuenta, incluido el registro facial.
- **Registros en curso.** Una visita activa no se toca: la operación informa los registros omitidos y se repite cuando terminen.
- **Cuentas del personal.** Para suprimir una cuenta de personal (administración, conserjería, seguridad), la cuenta debe estar deshabilitada antes, y solo puede hacerlo el operador (super-administrador).
- **Limitaciones.** No se suprime lo que la ley obliga a conservar ni lo necesario para la defensa de derechos. Si aplica una excepción, se informa al titular con su fundamento.
- **Oposición al interés legítimo.** Si un titular se opone a un tratamiento basado en el interés legítimo (videovigilancia, lectura de patentes, bitácora), la administración pondera su situación particular.
  - Si acoge la oposición, suprime los datos ya tratados.
  - No siempre es posible dejar de captar a una persona en una cámara de acceso. En ese caso, la respuesta explica por qué y qué alternativas existen, por ejemplo el ingreso con apertura manual.

### Revocación del registro del rostro

- **Por el propio titular:** en **Mi perfil → Reconocimiento en el acceso → Revocar**. El borrado es inmediato: códigos, recortes y resultados de comparación asociados.
- **Por la administración, a pedido del titular**, cuando este no puede hacerlo desde la aplicación. Queda en la auditoría.
- Tras la revocación queda solo la constancia de la autorización. La dirección IP y el navegador desde los que se dio se borran a los 365 días, o de inmediato si el titular pide la supresión de sus datos.

### Bloqueo temporal

Mientras se resuelve una solicitud de rectificación, supresión u oposición, el titular puede pedir que sus datos no se traten. El sistema **no tiene una función de bloqueo**, por lo que se aplica una medida manual, según el caso:

- deshabilitar la cuenta;
- revocar el registro facial;
- quitar el vehículo de la lista de apertura automática.

Se deja constancia en el registro de solicitudes. Se responde en **2 días hábiles**.

> **Nota para revisión legal:** El sistema no cuenta con un bloqueo técnico de los datos de visitas o de imágenes. Validar si las medidas manuales descritas satisfacen el derecho de bloqueo o si debe desarrollarse una función específica.

### Decisiones automatizadas

Si una persona objeta una decisión automática, una persona de la administración la revisa. Ejemplos:

- el portón no se abrió;
- una patente se leyó mal;
- se clasificó una alerta sobre ella;
- un resultado de comparación facial.

La administración explica a la persona la lógica general de la decisión y considera su punto de vista. Hoy ninguna negativa del sistema es definitiva sin una persona, y la comparación facial no produce efectos.

## B.5 Limitaciones conocidas que se deben informar con transparencia

1. **Foto del paso por las puertas (bitácora peatonal).**
   - No está asociada a un nombre, RUT ni patente, por lo que no se puede buscar por persona.
   - Si alguien la pide o pide su supresión, se busca manualmente por fecha, hora y puerta.
   - Si no se puede encontrar, se le informa que se borra sola a los 30 días.
2. **Respaldos de la base de datos.** Pueden conservar datos ya suprimidos, incluidos códigos faciales, hasta que la copia caduque ([[PLAZO_RESPALDOS]]). Si un respaldo se restaura, las supresiones posteriores a la copia se vuelven a aplicar antes de usarlo.
3. **Nombre en el motivo de un intento de acceso.**
   - El motivo de un intento de acceso puede contener el nombre del residente.
   - Se limpia al anonimizarse el registro (90 días) o con una supresión por **patente**.
   - Por eso, cuando un residente pide la supresión, se suprime también por cada patente suya.
4. **Texto de la IA y nota del revisor en las alertas de seguridad.** Hoy se conservan 90 días y no los alcanza la supresión. Está pendiente que se borren con la foto.
5. **Registros de los proveedores.** OpenAI conserva sus registros de monitoreo de abuso hasta 30 días. No pueden suprimirse antes desde el sistema.

## B.6 Registro de solicitudes

La comunidad, con apoyo del operador, mantiene un registro de cada solicitud con estos campos:

- número;
- fecha de recepción;
- titular (identificación mínima);
- derecho ejercido;
- verificación realizada;
- fecha y contenido de la respuesta;
- prórroga, si la hubo, con su fundamento;
- medidas aplicadas.

El registro no copia los datos entregados. Se conserva **5 años**.

## B.7 Plantillas de respuesta

### B.7.1 Acuse de recibo

> Hola, [nombre]: recibimos tu solicitud de [derecho] el [fecha]. Te responderemos a más tardar el [fecha + 30 días corridos]. [Si falta verificar identidad: Para proteger tus datos, necesitamos que nos envíes [antecedente]; el plazo corre desde que lo recibamos.] Administración de [[COMUNIDAD_NOMBRE]] — [[CORREO_PRIVACIDAD]].

### B.7.2 Respuesta favorable

> Hola, [nombre]: atendimos tu solicitud de [derecho]. [Qué se hizo: p. ej., "anonimizamos tus datos de visitas, conversaciones con el asistente y registros de patente en el condominio"; o "adjuntamos una copia de tus datos"]. [Límites, si los hay: p. ej., "las copias de respaldo pueden conservarlos hasta el [fecha]"]. Si no estás conforme, puedes reclamar ante la Agencia de Protección de Datos Personales.

### B.7.3 Prórroga

> Hola, [nombre]: necesitamos prorrogar por 30 días el plazo para responder tu solicitud de [derecho], porque [motivo concreto]. Te responderemos a más tardar el [fecha].

### B.7.4 Respuesta denegatoria o parcial

> Hola, [nombre]: no podemos acoger [total o parcialmente] tu solicitud de [derecho], porque [fundamento concreto y norma]. [Lo que sí se hizo.] Si no estás conforme, puedes reclamar ante la Agencia de Protección de Datos Personales.

---

## Anexo técnico. Para el equipo técnico del operador

Este anexo no forma parte del texto que revisa el titular. Indica con qué herramienta se ejecuta cada medida.

| Medida | Herramienta |
|---|---|
| Descarga de datos del residente | `GET /api/v1/auth/me/data-export` (desde Mi perfil; límite 5 por hora). Formato 7 |
| Supresión por RUT, patente o usuario | `POST /api/v1/privacy/erasure` con exactamente uno de `rut`, `plate`, `userId`; permiso `privacy.manage`; 20 por hora; el super-administrador agrega `organizationId` para `rut` o `plate`. Respuesta con `anonymized`, `deleted`, `skipped` y `complete` (repetir si `complete: false` o si hay `skipped`). Por `userId` la cuenta debe estar deshabilitada antes (`PATCH /users/:id/disable`); las cuentas de personal solo las anonimiza el super-administrador. Se audita como `PRIVACY / DATA_ERASURE` solo con conteos |
| Borrado inmediato de imágenes pendientes | Corrida manual de retención: `node scripts/retention-run.js --apply` |
| Revocación del rostro por el titular | `DELETE /biometrics/me/consent` (desde Mi perfil) |
| Revocación del rostro por la administración | Lista de administración de biometría; el super-administrador indica `organizationId`. Motivo `admin_on_request` |
| Apagar la comparación facial | Cámara a `bestshot` u `off` (`PATCH /cameras/:id/guardian-face`). Interruptor general `FACE_ENROLLMENT_ENABLED=false` (galería vacía; la ingesta descarta la identidad) |
| Revocar llaves de servicio | Gestión de llaves de servicio (super-administrador). La galería facial exige una llave con `face:gallery`; tras revocarla, reemitir la del proceso de visión |
| Preservar evidencia | Exportar `audit_logs` y `system_logs` del período antes de su retención (365 y 30 días). Registros del proceso de visión: archivos de log dentro del contenedor (se pierden al redesplegar: copiarlos antes) |
| Retención | `RetentionService`, barrido diario 3:30 hora de Chile. **No** operar con `RETENTION_ENABLED=false` ni `RETENTION_DRY_RUN=true`: incumple los plazos prometidos en la política |
| Limitación B.5.3 (nombre en el motivo del intento de acceso) | Al suprimir a un residente por RUT o `userId`, repetir la supresión por cada patente suya |
| Archivos de prueba con vectores faciales | Son dato biométrico: fuera del repositorio, borrarlos al terminar, incluidas las copias |

**Historial de versiones**

| Versión | Fecha | Cambio |
|---|---|---|
| 1.0 | [[FECHA_VIGENCIA]] | Primera versión |
