# Autorización para el tratamiento de mi rostro (dato biométrico)

**Versión 2.0 (borrador para revisión legal)**
**Vigente desde:** [[FECHA_VIGENCIA]]
**Marco:** Ley 19.628 sobre Protección de la Vida Privada, hoy vigente, y Ley 21.719 que la modifica, que rige desde el 15 de octubre de 2027 (Ley 21.855). Este documento está redactado para cumplir ya con la Ley 21.719.

## Cómo se usa este documento

- **Dónde se muestra.** Este es el texto que la aplicación muestra, completo y tal cual, antes de registrar el rostro. Aparece en el paso "Reconocimiento en el acceso" del primer ingreso y en Mi perfil.
- **De dónde sale.** El servidor entrega el texto y su versión. Al aceptarlo se guardan:
  - la versión;
  - un resumen criptográfico (SHA-256) del texto exacto;
  - la fecha y hora;
  - la edad registrada de la persona;
  - la declaración de mayoría de edad;
  - la dirección IP y el navegador.
- **Es un paso aparte.** Es distinto de aceptar la política de privacidad y las condiciones de uso, y no es requisito para usar ningún otro servicio (art. 12).
- **Cambios.** Cambiar este texto exige una versión nueva. Quien aceptó una versión anterior deja de tener el registro activo hasta que acepte la nueva, porque la aplicación se lo pide de nuevo. Sus tomas no se borran mientras tanto, pero no se usan.

---

## Texto que acepta la persona

**Autorización para registrar y comparar mi rostro**

**1. Quién trata mis datos.**

- **Responsable:** la comunidad de copropietarios del condominio [[COMUNIDAD_NOMBRE]] (RUT [[COMUNIDAD_RUT]]), representada por su administración. Contacto: [[CORREO_PRIVACIDAD]].
- **Encargado:** [[OPERADOR_RAZON_SOCIAL]] (RUT [[OPERADOR_RUT]]) opera la plataforma Vigilia por encargo de la comunidad y solo según sus instrucciones.

**2. Qué autorizo.** Autorizo que se registre mi propio rostro, capturado en este momento con la cámara de mi dispositivo, y que se use para las finalidades que se describen abajo. Mi rostro es un dato sensible (biométrico) y esta autorización es expresa.

**3. Es voluntario.** Puedo no autorizarlo y seguir usando todo el resto del sistema con normalidad. Negarme no tiene ninguna consecuencia para mí.

**4. Declaraciones.** Declaro que soy mayor de 18 años y que la persona que aparece en las fotos soy yo y nadie más.

**5. Cómo funciona el sistema.**

- Tomo entre 3 y 5 fotos de mi rostro en distintas posiciones.
- Por cada toma, el sistema calcula un código numérico del rostro (512 números, también llamado plantilla biométrica). Ese código no es una foto y no permite reconstruirla.
- El sistema guarda ese código y un recorte pequeño del rostro (112 × 112 píxeles), alineado.
- La foto original no se guarda.
- El código lo calculan modelos de reconocimiento facial que funcionan en los servidores de la plataforma, sin enviar mi rostro a servicios de inteligencia artificial de otras empresas.

**6. Para qué se usa.** Solo para estas finalidades:

- **a) Reconocerme en el acceso, en modo de prueba.** Cuando la administración activa la comparación en una cámara de acceso peatonal del condominio, el sistema compara el rostro de las personas que cruzan con los rostros registrados, para ver si me reconoce.
  - Por ahora, el resultado no abre puertas ni portones, no avisa a nadie y no decide nada sobre mí.
  - Solo sirve para medir si el sistema acierta.
  - Un administrador puede confirmar a mano si la persona que cruzó era yo.
- **b) Detectar registros duplicados.** El sistema compara mi rostro con los de otras cuentas del condominio para detectar si una misma persona se registró dos veces. La administración solo ve los nombres de las dos cuentas, su unidad y su hogar, y un número de parecido, nunca imágenes ni códigos.

Mi rostro no se usa para ninguna otra finalidad. En particular:

- no se usa para entrenar ni ajustar sistemas;
- no se usa para seguir mis movimientos fuera de las cámaras de acceso donde está activa la comparación;
- no se entrega a terceros.

Si algún día el reconocimiento llegara a abrir accesos o a tener otro efecto, se me pedirá una autorización nueva.

**7. Qué se guarda de cada comparación.**

- **Si el sistema me reconoce:** queda que fui yo (y, si un administrador lo revisa, lo que confirmó), con números de parecido, la fecha, la cámara y la foto del paso.
- **Si el sistema no reconoce a alguien:** no queda a qué residente se parecía.
- **Plazo:** todo esto se borra junto con la foto del paso, al cumplirse el plazo de conservación de imágenes del condominio ({{retention.images}} días por defecto).
- **Auditoría:** cada revisión de un administrador queda registrada en la bitácora de auditoría.

**8. Quién puede ver mis datos.**

- La administración y el soporte del encargado pueden ver que autoricé el registro, la fecha y cuántas tomas tengo, nunca mis imágenes ni mis códigos.
- Los resultados de la comparación los ve solo la administración con permiso de revisión, y el soporte del encargado.
- Los conserjes, los guardias y los demás residentes no ven nada de esto.

**9. Dónde se guardan.**

- Los códigos y los resultados de la comparación se guardan en la base de datos de la plataforma, en servidores de netcup GmbH en Alemania (Unión Europea).
- Los recortes se guardan en el almacenamiento privado de imágenes de Cloudflare R2 ([[REGION_ALMACENAMIENTO_IMAGENES]]).
- Ambos están fuera de Chile. La garantía de esa transferencia son las cláusulas contractuales de protección de datos que el encargado tiene con cada proveedor (art. 28), como explica la sección de transferencias internacionales de la Política de Privacidad.

**10. Por cuánto tiempo.**

- Mientras esta autorización esté vigente.
- Si pasan {{retention.faceInactive}} días sin actividad registrada, la autorización caduca y mi rostro se borra. Se cuenta desde la más reciente de estas fechas: esta autorización, mi última toma o la última vez que usé el sistema con una sesión vigente.
- Mi rostro también se borra si mi cuenta se da de baja o se anonimiza, o si mi edad registrada pasa a ser menor de 18 años.

**11. Cómo revoco esta autorización.**

- Puedo revocarla cuando quiera, sin dar razones, en Mi perfil → Reconocimiento en el acceso, con un solo botón. También puedo pedirlo a la administración en [[CORREO_PRIVACIDAD]].
- Al revocar se borran de inmediato mis códigos, mis recortes y los resultados de comparación asociados a mí. Si el almacenamiento falla en ese momento, el recorte se borra en el barrido del día siguiente.
- Las copias de respaldo de la base de datos pueden conservar mis códigos hasta que la copia caduque, en un plazo de [[PLAZO_RESPALDOS]]. No se usan para nada más.
- La revocación no afecta lo tratado antes de ella.
- También puedo borrar tomas sueltas.

**12. Constancia de esta autorización.**

- Queda constancia de la fecha, la versión de este texto, su resumen criptográfico, mi edad registrada, mi declaración de mayoría de edad y la dirección IP y el navegador desde los que la di.
- Si la revoco, la constancia queda marcada como revocada, con la fecha y el motivo. La IP y el navegador se borran {{retention.faceConsentEvidence}} días después de revocar, o de inmediato si pido la supresión de mis datos.

**13. Mis derechos.**

- Tengo derecho a acceder a mis datos, rectificarlos, suprimirlos, oponerme a su tratamiento, pedir su portabilidad y su bloqueo, y no quedar sujeto a decisiones basadas solo en un tratamiento automatizado.
- Puedo ejercerlos gratis en [[CORREO_PRIVACIDAD]], con respuesta en {{rightsResponseDays}} días corridos, prorrogables una vez.
- Si no me responden o no estoy de acuerdo, puedo reclamar ante la Agencia de Protección de Datos Personales.
- El detalle está en la política de privacidad.

### Casillas que marca la persona

Ambas son obligatorias para registrar el rostro. Ninguna viene marcada.

- [ ] **Soy mayor de 18 años** y la persona de las fotos soy yo.
- [ ] **He leído y autorizo** el registro de mi rostro y su uso para reconocerme en el acceso en modo de prueba y para detectar registros duplicados, en los términos de este texto.

Botones: **Autorizo y continúo** · **Ahora no**. "Ahora no" lleva al paso siguiente sin ninguna consecuencia.

> **Nota para revisión legal (especificidad):** el consentimiento debe ser específico por finalidad (art. 12). Hoy una sola casilla cubre dos finalidades: (a) reconocimiento en el acceso y (b) detección de duplicados. La (b) es accesoria y sirve para evitar fraude en el registro. Evaluar si basta describirla dentro de la misma autorización o si conviene una casilla separada. Separarla exige un cambio en la aplicación, porque hoy la detección de duplicados no se puede apagar por persona.

> **Nota para revisión legal (art. 16 ter):** se informan el sistema, la finalidad, el periodo de uso y la forma de ejercer los derechos. Confirmar si es necesario nombrar los modelos usados (detector SCRFD y extractor AdaFace). Sus pesos tienen licencia de uso no comercial, punto que el operador debe resolver antes de cualquier uso comercial. No es una cuestión de protección de datos.

> **Nota para revisión legal (evaluación de impacto):** el tratamiento de datos biométricos y el monitoreo de una zona de acceso exigen una evaluación de impacto previa (art. 15 ter; ver `08-evaluacion-de-impacto.md`). La comparación también procesa de forma transitoria el rostro de personas que no dieron esta autorización. Ver la nota crítica de la sección 13 de `01-politica-de-privacidad.md`.

> **Nota para revisión legal (intertanto):** bajo la Ley 19.628 vigente, el consentimiento debe constar "por escrito" (art. 4). Confirmar que la aceptación electrónica con casilla, evidencia técnica y resumen criptográfico cumple ese requisito (Ley 19.799), y que estos consentimientos seguirán siendo válidos desde el 15 de octubre de 2027.

---

## Cambios respecto de la versión 1.1

| Tema | Versión 1.1 | Versión 2.0 |
|---|---|---|
| Identidad | "la administración de mi condominio" | Responsable (comunidad, RUT, contacto) y encargado (operador, RUT) identificados |
| Naturaleza del dato | No se decía | Se declara dato sensible (biométrico) y autorización expresa |
| Sistema | "un código numérico del rostro" | Se explica: 3 a 5 tomas, código de 512 números (plantilla), recorte de 112 × 112, modelos en los servidores de la plataforma, sin envío a servicios de IA de terceros |
| Finalidades | Descritas en un solo párrafo | Separadas y numeradas: (a) reconocimiento en modo de prueba y (b) detección de duplicados; usos prohibidos explícitos |
| Nueva autorización | No se decía | Si el reconocimiento llega a abrir accesos, se pide una autorización nueva |
| Ubicación | "fuera de Chile, en la Unión Europea" | Alemania (netcup) para códigos y resultados; Cloudflare R2 ([[REGION_ALMACENAMIENTO_IMAGENES]]) para recortes |
| Copias de respaldo | No se mencionaban | Plazo [[PLAZO_RESPALDOS]] y prohibición de otro uso |
| Revocación | Sí, desde Mi perfil | Además: sin dar razones, por correo, sin efecto retroactivo, y borrado por edad menor de 18 |
| Derechos | No se enumeraban | Derechos completos, plazo de respuesta y reclamo ante la Agencia |
| Casilla de autorización | "He leído…" | Menciona las dos finalidades |

**Efecto en la aplicación.** Subir el texto a la versión 2.0 deja como no vigente la autorización de quien aceptó la 1.1. Esas personas dejan de participar en la comparación hasta que acepten la 2.0. La aplicación se lo pide en Mi perfil y en el paso del primer ingreso.
