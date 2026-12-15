# Condiciones del Servicio Vigilia para Condominios

**Versión 1.0 (borrador para revisión legal)**
**Vigente desde:** [[FECHA_VIGENCIA]]

Marco: Ley 19.628 sobre Protección de la Vida Privada, hoy vigente, y Ley 21.719 que la modifica, que rige desde el 15 de octubre de 2027 (Ley 21.855). Este documento está redactado para cumplir ya con la Ley 21.719.

---

## Partes

En [[CIUDAD_TRIBUNALES]], a [[FECHA_VIGENCIA]], comparecen:

1. **[[OPERADOR_RAZON_SOCIAL]]**, RUT [[OPERADOR_RUT]], con domicilio en [[OPERADOR_DOMICILIO]], correo [[OPERADOR_CORREO]], representada por [[OPERADOR_REPRESENTANTE]], en adelante el "**Operador**"; y
2. **La comunidad de copropietarios del condominio [[COMUNIDAD_NOMBRE]]**, RUT [[COMUNIDAD_RUT]], con domicilio en [[COMUNIDAD_DOMICILIO]], representada por su administrador **[[ADMINISTRADOR_NOMBRE]]**, en adelante la "**Comunidad**".

El administrador declara actuar con las facultades que le otorgan la Ley 21.442 sobre Copropiedad Inmobiliaria, el reglamento de copropiedad y el acuerdo de [[ORGANO_QUE_AUTORIZA]] de fecha [[FECHA_ACUERDO]], que se adjunta.

> **Nota para revisión legal:** Verificar si la contratación requiere acuerdo de asamblea (y de qué tipo: ordinaria o extraordinaria, quórum) o si basta el comité de administración, según la Ley 21.442 y el reglamento de copropiedad del condominio, en especial por incluir videovigilancia, lectura de patentes y, opcionalmente, tratamiento biométrico. La investigación previa no encontró en la Ley 21.442 una disposición expresa sobre cámaras, LPR o control de acceso (no se leyeron de forma exhaustiva los arts. 15-22 ni su reglamento).

## 1. Definiciones

- **Vigilia o Plataforma**: el sistema de control de acceso y seguridad del Operador, que incluye la aplicación web y móvil (PWA), el servidor, el kiosko o citófono con asistente de voz, el software de visión (lectura de patentes y detección en cámaras), los equipos en sitio y sus actualizaciones.
- **Usuarios**: las personas con cuenta en la Plataforma (residentes, administración, conserjería, seguridad).
- **Titulares**: las personas cuyos datos personales se tratan (Usuarios, visitantes, trabajadores, transeúntes captados por las cámaras).
- **Datos**: los datos personales tratados en la Plataforma por cuenta de la Comunidad.
- **Equipos en sitio**: equipo de conserjería (actualmente una Raspberry Pi) que retransmite las cámaras del grabador (NVR) de la Comunidad; módulos de apertura (ESP32) del portón y de la puerta peatonal; tableta o pantalla del kiosko; y otros que se detallen en el Anexo de equipos.
- **Contrato de encargo**: el documento `04-contrato-de-encargo-de-tratamiento.md`, que forma parte integrante de estas condiciones.

## 2. Objeto

2.1. El Operador presta a la Comunidad el servicio Vigilia, en los módulos que la Comunidad active, y la Comunidad lo usa conforme a estas condiciones.

2.2. Módulos disponibles (la Comunidad elige cuáles activa y en qué cámaras):

| Módulo | Qué hace | Datos que trata |
|---|---|---|
| Residentes y hogares | Registro de unidades, hogares, titulares, integrantes y vehículos; invitaciones y solicitudes con aprobación | Nombre, RUT, correo, teléfono, edad, unidad, vehículos |
| Visitas | Registro de visitas, códigos QR, avisos al residente | Nombre, RUT, teléfono, patente y motivo del visitante |
| Lectura de patentes (LPR) | Lee patentes en accesos vehiculares; abre solo a vehículos autorizados; lo no reconocido se deriva a una persona | Imagen del vehículo, patente, fecha, hora, cámara |
| Asistente de voz (Sofía) | Atiende visitas en el citófono o kiosko; avisa al residente; nunca aprueba sola | Voz procesada en tiempo real (no se graba), datos de la visita |
| Guardián | Detecta situaciones de riesgo en las cámaras y, si se activa, registra el paso de personas por puertas | Imágenes de personas, hora, dirección del paso |
| Reconocimiento del rostro (opcional) | Registro voluntario del rostro de residentes mayores de 18 años y comparación en modo de prueba, sin efectos | Datos biométricos (dato sensible) |
| Apertura remota | Apertura del portón o puerta desde la aplicación por usuarios autorizados | Usuario, fecha, hora, acceso |
| Auditoría y privacidad | Registro de acciones, exportación de datos, supresión y retención automática | IP, navegador, acciones |

## 3. Roles en materia de datos personales

3.1. Respecto de los Datos, la **Comunidad es la responsable del tratamiento** y el **Operador es el encargado del tratamiento**, en los términos de la Ley 19.628 y del art. 15 bis introducido por la Ley 21.719.

3.2. El tratamiento por el Operador se rige por el **Contrato de encargo** (`04-contrato-de-encargo-de-tratamiento.md`). Si hay contradicción en materia de datos personales, prevalece el Contrato de encargo.

3.3. El Operador es responsable del tratamiento solo de los datos que trata para fines propios y que se le permiten expresamente en estas condiciones: los datos de contacto de los representantes de la Comunidad para la relación comercial y, si la Comunidad lo autoriza por escrito, los datos anonimizados de la cláusula 13.

## 4. Obligaciones de la Comunidad

La Comunidad, por medio de su administración, se obliga a:

4.1. **Contar con las autorizaciones internas** necesarias para usar cámaras, lectura de patentes, asistente de voz y, en su caso, el registro del rostro, mediante acuerdo de asamblea o del comité, según corresponda al reglamento de copropiedad, y entregar copia al Operador.

4.2. **Instalar y mantener los avisos y carteles** de `06-avisos-y-carteles.md` en los accesos, de forma visible **antes** de entrar a la zona captada, y actualizarlos cuando cambie la configuración (por ejemplo, al activar el registro de personas o la comparación de rostros en una cámara).

4.3. **Designar un contacto de privacidad** ([[CORREO_PRIVACIDAD]]), publicarlo en la Política de Privacidad y atender por ese canal las solicitudes de los Titulares en los plazos legales ({{rightsResponseDays}} días corridos, prorrogables una vez por 30 días; bloqueo en 2 días hábiles), con la asistencia del Operador según el Contrato de encargo y el protocolo el protocolo interno de brechas y derechos.

4.4. **Definir la configuración** de la Plataforma: módulos, cámaras, zonas, plazos de conservación (dentro de los rangos que permite la Plataforma), roles y permisos de su personal. Los plazos por defecto están en el Anexo D del Contrato de encargo; cambiarlos exige instrucción escrita y, si se alargan, una justificación de proporcionalidad.

4.5. **No activar la comparación de rostros** en ninguna cámara mientras no cuente con una **opinión jurídica favorable**, una **evaluación de impacto** actualizada (la evaluación de impacto (documento interno de la comunidad)) y el aviso específico en el acceso, porque en esa función se procesa en forma transitoria el rostro de personas que **no** dieron su autorización. El registro voluntario del rostro de los residentes sí puede activarse, siempre con la autorización de `05-autorizacion-tratamiento-biometrico.md`.

> **Nota para revisión legal:** La base de licitud para procesar, aunque sea en memoria y sin guardarlo, el rostro de personas no registradas que cruzan una cámara con comparación es dudosa: los datos biométricos son sensibles (art. 16 y 16 ter) y en general requieren consentimiento expreso. Se pide opinión expresa. Hecho relevante: hoy, en el piloto, la comparación en modo de prueba **está activada** en una cámara de acceso peatonal; esta cláusula obligaría a apagarla hasta contar con la opinión.

4.6. **Velar por su personal**: asignar cuentas personales, otorgar solo los permisos necesarios, exigir el compromiso `07-compromiso-de-confidencialidad-del-personal.md`, dar de baja de inmediato a quien deje de trabajar en el condominio y responder por el uso que su personal haga de la Plataforma.

4.7. **Mantener actualizados los residentes**: dar de alta a los titulares de hogar, aprobar o rechazar las solicitudes de integrantes y dar de baja a quienes dejen de vivir en el condominio, en concordancia con el registro de copropietarios, arrendatarios y ocupantes que exige el art. 9 de la Ley 21.442.

4.8. **Infraestructura del condominio**: proveer conexión a internet, energía eléctrica y un lugar seguro para los Equipos en sitio; entregar credenciales del grabador (NVR) de **solo vista en vivo**, sin permisos de configuración ni de descarga; y mantener sus cámaras y grabador en buen estado. Se recomienda que los módulos de apertura tengan **alimentación eléctrica propia**, independiente del motor del portón, porque compartirla puede causar reinicios o fallas.

4.9. **Mantener medios alternativos de acceso y seguridad** (conserjería, llaves, citófono tradicional), porque la Plataforma es una herramienta de apoyo y puede fallar.

4.10. **No usar la Plataforma** para fines distintos del control de acceso y la seguridad del condominio, ni para vigilar a sus trabajadores con fines laborales sin cumplir la normativa laboral aplicable.

> **Nota para revisión legal:** Si las cámaras captan puestos de trabajo (conserjería, personal de aseo), revisar la aplicación del art. 154 bis del Código del Trabajo y la doctrina de la Dirección del Trabajo sobre sistemas de control audiovisual, que exigen que el control no tenga como fin directo la vigilancia del trabajador y que esté previsto en el reglamento interno.

## 5. Obligaciones del Operador

El Operador se obliga a:

5.1. Prestar el servicio con la diligencia de un proveedor profesional y conforme a estas condiciones.

5.2. Tratar los Datos solo según las instrucciones documentadas de la Comunidad y cumplir el Contrato de encargo.

5.3. Mantener las medidas de seguridad del Anexo B del Contrato de encargo y mejorarlas cuando el riesgo lo requiera.

5.4. Mantener actualizados los textos legales de la Plataforma (Política de Privacidad, avisos del kiosko y de la asistente, Términos de uso) de acuerdo con la configuración real y avisar a la Comunidad cuando un cambio en la Plataforma exija actualizar esos textos o los carteles.

5.5. Avisar a la Comunidad de cualquier brecha de seguridad según el Contrato de encargo y el protocolo interno de brechas y derechos.

5.6. Asistir a la Comunidad en la atención de los derechos de los Titulares y en la evaluación de impacto.

5.7. Capacitar a la administración en el uso de la Plataforma y en sus funciones de privacidad (exportación, supresión, revocación del rostro, plazos).

5.8. No incorporar funciones que traten Datos de una forma nueva sin avisar antes a la Comunidad y sin que esta las active expresamente.

## 6. Equipos en sitio

6.1. **Propiedad.** Los Equipos en sitio entregados por el Operador son de su propiedad, salvo que el Anexo de equipos diga otra cosa. Las cámaras, el grabador, el portón y sus motores son de la Comunidad.

6.2. **Custodia.** La Comunidad custodia los Equipos en sitio con el cuidado de un buen padre de familia, en un lugar sin acceso público, y avisa al Operador de cualquier daño, pérdida o manipulación.

6.3. **Configuración.** Solo el Operador configura los Equipos en sitio. El equipo de conserjería no graba video: retransmite bajo demanda por un túnel cifrado.

6.4. **Devolución.** Al terminar el servicio, la Comunidad permite el retiro de los Equipos en sitio del Operador dentro de [[PLAZO_RETIRO_EQUIPOS]] días.

## 7. Niveles de servicio y soporte

7.1. El Operador procura una disponibilidad de la Plataforma de [[NIVEL_DE_SERVICIO]] mensual, excluidos los mantenimientos avisados, las fallas de internet o electricidad del condominio, las fallas de equipos de la Comunidad y los casos de fuerza mayor.

7.2. Canal de soporte: [[CANAL_SOPORTE]], con un tiempo de primera respuesta de [[TIEMPO_RESPUESTA_SOPORTE]] para fallas que impidan el acceso.

7.3. **Acceso del soporte a los Datos.** El personal de soporte del Operador accede a los Datos solo cuando es necesario para dar soporte, resolver una falla o cumplir una instrucción de la Comunidad; con cuentas personales; bajo deber de secreto (`07-compromiso-de-confidencialidad-del-personal.md`); y con registro de su acceso en la auditoría. El soporte puede ver, para medir el funcionamiento, los resultados de la comparación de rostros en modo de prueba, nunca las imágenes del registro del rostro.

> **Nota para revisión legal:** Durante el piloto, el soporte es prestado por los mismos autores del proyecto, que tienen acceso de superadministrador. Evaluar si debe limitarse o documentarse ese acceso con un registro de accesos revisable por la Comunidad.

## 8. Precio y forma de pago

8.1. La Comunidad pagará [[PRECIO]], en la forma y plazos de [[FORMA_DE_PAGO]].

> **Nota para revisión legal:** Durante el piloto académico el servicio es **gratuito** para la Comunidad y los Equipos en sitio son aportados por los autores. Definir si la gratuidad cambia la calificación del contrato o la extensión de la responsabilidad del Operador.

## 9. Plazo y término

9.1. Estas condiciones rigen desde [[FECHA_VIGENCIA]] por [[PLAZO_CONTRATO]], y se renuevan por periodos iguales salvo aviso de no renovación con [[PLAZO_AVISO_TERMINO]] días de anticipación.

9.2. Cualquiera de las partes puede terminar anticipadamente si la otra incumple gravemente y no subsana dentro de 30 días desde el aviso escrito. La Comunidad puede terminar de inmediato si el Operador infringe gravemente el Contrato de encargo o la ley de protección de datos.

9.3. **Efectos del término sobre los Datos.** Al terminar, el Operador:

1. permite a la Comunidad descargar una copia de los Datos en formato estructurado durante [[PLAZO_DEVOLUCION_DATOS]] días;
2. vencido ese plazo, suprime los Datos de sus sistemas y de los de sus subencargados, y entrega un **certificado de supresión**;
3. las copias de respaldo se eliminan al vencer su plazo de rotación ([[PLAZO_RESPALDOS]]) y, mientras existan, quedan bloqueadas sin uso;
4. los datos biométricos se suprimen sin devolverlos, salvo instrucción escrita distinta de la Comunidad y con autorización vigente de cada titular.

## 10. Responsabilidad

10.1. Cada parte responde por los daños que cause por incumplir estas condiciones o la ley.

10.2. El Operador no responde por: fallas de electricidad, internet, cámaras, grabadores, portones o motores de la Comunidad; decisiones del personal de la Comunidad; uso indebido de cuentas por Usuarios; configuración decidida por la Comunidad contra la recomendación escrita del Operador; ni caso fortuito o fuerza mayor.

10.3. La responsabilidad total del Operador por daños directos, salvo dolo, culpa grave o infracción a la ley de protección de datos, no excederá [[TOPE_RESPONSABILIDAD]].

10.4. Frente a los Titulares, la responsabilidad en materia de datos personales es la que fija la ley. Si el Operador trata Datos para un fin distinto del encargado, o los comunica sin instrucción, se le considerará responsable del tratamiento y responderá solidariamente (art. 15 bis).

> **Nota para revisión legal:** Revisar la validez del tope de responsabilidad en un contrato con una comunidad de copropietarios y su compatibilidad con la responsabilidad legal en protección de datos. Durante el piloto gratuito, evaluar si conviene una cláusula de exoneración más amplia o si sería objetable.

## 11. Confidencialidad

11.1. Las partes guardarán reserva de la información confidencial de la otra parte (configuración de seguridad, credenciales, informes de vulnerabilidades, condiciones comerciales), durante el contrato y por 5 años después.

11.2. Los Datos se rigen además por el deber de secreto del art. 14 bis, que no tiene plazo.

## 12. Propiedad intelectual

12.1. La Plataforma, su código, modelos, diseños y documentación son del Operador o de sus licenciantes. La Comunidad recibe una licencia de uso no exclusiva e intransferible durante la vigencia.

12.2. Los Datos son de los Titulares y están bajo la responsabilidad de la Comunidad. El Operador no adquiere derecho alguno sobre ellos.

> **Nota para revisión legal:** Algunos modelos de reconocimiento del rostro usados en el piloto tienen licencias de solo investigación no comercial. Para un servicio comercial deben reemplazarse o licenciarse. Confirmar que el uso en un piloto académico gratuito queda dentro de esas licencias.

## 13. Piloto académico e investigación

13.1. La Plataforma se desarrolla como **proyecto de título**. El Operador podrá usar, para la tesis y publicaciones académicas, **solo información anonimizada o agregada** (por ejemplo, tasas de acierto de lectura de patentes o de comparación de rostros), sin datos que identifiquen a personas.

13.2. Cualquier uso de imágenes, patentes u otros Datos no anonimizados para entrenar, evaluar o calibrar modelos requiere **autorización escrita previa** de la Comunidad que indique: finalidad, datos, plazo de conservación, eliminación al cerrar la tesis y almacenamiento cifrado con acceso solo de los autores. Las imágenes publicadas irán con rostros y patentes difuminados.

13.3. Los datos biométricos de los residentes **nunca** se usan para entrenar ni ajustar modelos sin una autorización específica de cada titular.

> **Nota para revisión legal:** Durante el piloto se grabaron clips de las cámaras para calibrar la lectura de patentes y la detección de rostros. Evaluar si la autorización de la cláusula 13.2 debe otorgarse con efecto respecto de esos datos ya captados, o si deben suprimirse, y si el uso para investigación del encargado lo convierte en responsable de ese tratamiento.

## 14. Modificaciones

14.1. Las modificaciones de estas condiciones constan por escrito y firmadas por ambas partes.

14.2. Los cambios de la Plataforma que no traten Datos de forma nueva se informan con [[PLAZO_AVISO_CAMBIOS]] días de anticipación. Los que traten Datos de forma nueva requieren la activación expresa de la Comunidad (cláusula 5.8).

## 15. Ley aplicable y controversias

15.1. Rige la ley chilena.

15.2. Las controversias se someten a los tribunales ordinarios de [[CIUDAD_TRIBUNALES]].

## 16. Anexos

- **Anexo 1**: Contrato de encargo de tratamiento (`04-contrato-de-encargo-de-tratamiento.md`), con sus anexos A a D.
- **Anexo 2**: Anexo de equipos (detalle de Equipos en sitio, ubicación, propiedad).
- **Anexo 3**: Copia del acuerdo de asamblea o comité.
- **Anexo 4**: Módulos activados y su configuración inicial.

---

**Firmas**

| Por el Operador | Por la Comunidad |
|---|---|
| [[OPERADOR_REPRESENTANTE]] | [[ADMINISTRADOR_NOMBRE]] |
| [[OPERADOR_RAZON_SOCIAL]] | Administrador, [[COMUNIDAD_NOMBRE]] |

---

### Marcadores de este documento

[[OPERADOR_RAZON_SOCIAL]], [[OPERADOR_RUT]], [[OPERADOR_DOMICILIO]], [[OPERADOR_CORREO]], [[OPERADOR_REPRESENTANTE]], [[COMUNIDAD_NOMBRE]], [[COMUNIDAD_RUT]], [[COMUNIDAD_DOMICILIO]], [[ADMINISTRADOR_NOMBRE]], [[ORGANO_QUE_AUTORIZA]], [[FECHA_ACUERDO]], [[CORREO_PRIVACIDAD]], [[PLAZO_RESPALDOS]], [[FECHA_VIGENCIA]], [[CIUDAD_TRIBUNALES]], [[PLAZO_RETIRO_EQUIPOS]], [[NIVEL_DE_SERVICIO]], [[CANAL_SOPORTE]], [[TIEMPO_RESPUESTA_SOPORTE]], [[PRECIO]], [[FORMA_DE_PAGO]], [[PLAZO_CONTRATO]], [[PLAZO_AVISO_TERMINO]], [[PLAZO_DEVOLUCION_DATOS]], [[TOPE_RESPONSABILIDAD]], [[PLAZO_AVISO_CAMBIOS]].
