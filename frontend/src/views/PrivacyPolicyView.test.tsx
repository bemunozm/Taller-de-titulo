import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithProviders } from '@/test/renderWithProviders'
import {
  DATA_EXPORT_CONTENTS,
  DATA_EXPORT_EXCLUDED,
  DEFAULT_PRIVACY_CONTROLLER_NAME,
  MISSING_PRIVACY_CONTACT_TEXT,
  PRIVACY_POLICY_EFFECTIVE_DATE_LABEL,
  PRIVACY_POLICY_SECTIONS,
  PRIVACY_POLICY_VERSION,
  PROFILE_PRIVACY_PATH,
  RETENTION_RULES,
  describeRetentionPeriod,
} from '@/helpers/privacyPolicy'
import { PrivacyPolicyView } from './PrivacyPolicyView'

/** Nombre accesible de una fila que EMPIEZA por `text` (la celda de encabezado de la fila). */
function startsWith(text: string): (name: string) => boolean {
  return (name) => name.startsWith(text)
}

function renderPolicy() {
  return renderWithProviders(<PrivacyPolicyView />, { route: '/privacy-policy' })
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('PrivacyPolicyView: estructura (§5.3)', () => {
  it('tiene las 13 secciones como encabezados, con índice y anclas', () => {
    renderPolicy()

    expect(screen.getByRole('heading', { level: 1, name: 'Política de privacidad' })).toBeInTheDocument()
    expect(PRIVACY_POLICY_SECTIONS).toHaveLength(13)

    const toc = screen.getByRole('navigation', { name: 'Índice de la política' })
    for (const section of PRIVACY_POLICY_SECTIONS) {
      const heading = screen.getByRole('heading', { level: 2, name: section.title })
      expect(heading.closest('section')).toHaveAttribute('id', section.id)
      expect(within(toc).getByRole('link', { name: section.title })).toHaveAttribute('href', `#${section.id}`)
    }
  })

  it('muestra la versión y la fecha de vigencia', () => {
    renderPolicy()

    const version = document.getElementById('version')
    expect(version).not.toBeNull()
    expect(version).toHaveTextContent(`Versión ${PRIVACY_POLICY_VERSION}`)
    expect(version).toHaveTextContent(PRIVACY_POLICY_EFFECTIVE_DATE_LABEL)
  })
})

describe('PrivacyPolicyView: contenido alineado con el sistema', () => {
  it('nombra a los encargados reales, con OpenAI en EE.UU. y su retención de 30 días', () => {
    renderPolicy()

    const processors = document.getElementById('encargados')
    expect(processors).not.toBeNull()
    const section = within(processors as HTMLElement)
    expect(section.getByText('OpenAI')).toBeInTheDocument()
    expect(section.getByText('Proveedor de correo (SMTP)')).toBeInTheDocument()
    expect(section.getByText('Cloudflare')).toBeInTheDocument()
    expect(section.queryByText('Cloudinary')).not.toBeInTheDocument()
    expect(section.getByText('Proveedor de hosting')).toBeInTheDocument()
    expect(processors).toHaveTextContent(/voz/)
    expect(processors).toHaveTextContent(/transcripción/)
    expect(processors).toHaveTextContent(/anomalías/)
    expect(processors).toHaveTextContent(/agente de texto/)
    expect(processors).toHaveTextContent('Estados Unidos')
    expect(processors).toHaveTextContent('hasta 30 días')
  })

  it('Cloudflare guarda las imágenes (alertas, personas, patentes y perfil) y Cloudinary ya no figura', () => {
    renderPolicy()

    const processors = document.getElementById('encargados') as HTMLElement
    const cloudflare = within(processors).getByText('Cloudflare').closest('li') as HTMLElement
    expect(cloudflare).toHaveTextContent('fotos de las alertas de seguridad')
    expect(cloudflare).toHaveTextContent('personas que cruzan una puerta')
    expect(cloudflare).toHaveTextContent('patentes')
    expect(cloudflare).toHaveTextContent('fotos de perfil')
    expect(cloudflare).toHaveTextContent('No tienen enlaces públicos')
    expect(document.getElementById('datos')).toHaveTextContent('fotos de las alertas de seguridad')
    expect(document.body.textContent).not.toMatch(/cloudinary/i)
  })

  it('la transferencia internacional nombra a Cloudflare, no a Cloudinary', () => {
    renderPolicy()

    const transfers = document.getElementById('transferencias') as HTMLElement
    expect(transfers).toHaveTextContent('Cloudflare')
    expect(transfers).toHaveTextContent('pueden estar fuera de Chile')
    expect(transfers).not.toHaveTextContent(/cloudinary/i)
  })

  it('la tabla de plazos muestra cada dato con el plazo configurado', () => {
    renderPolicy()

    const table = screen.getByRole('table', { name: 'Plazos de conservación de los datos' })
    for (const rule of RETENTION_RULES) {
      const row = within(table).getByRole('row', { name: startsWith(rule.data) })
      expect(row).toHaveTextContent(describeRetentionPeriod(rule))
    }
    // Valores por defecto del backend (P7.R).
    expect(within(table).getByRole('row', { name: startsWith('Imágenes') })).toHaveTextContent('30 días')
    expect(within(table).getByRole('row', { name: startsWith('Datos del visitante') })).toHaveTextContent('90 días')
    expect(within(table).getByRole('row', { name: startsWith('Registro de auditoría') })).toHaveTextContent('365 días')
    expect(within(table).getByRole('row', { name: startsWith('Registros técnicos') })).toHaveTextContent('30 días')
    expect(within(table).getByRole('row', { name: startsWith('Cuenta dada de baja') })).toHaveTextContent('30 días')
    expect(within(table).getByRole('row', { name: startsWith('Audio de las llamadas') })).toHaveTextContent('No se guarda')
  })

  it('no repite las afirmaciones falsas de la versión anterior', () => {
    renderPolicy()

    const text = document.body.textContent ?? ''
    expect(text).not.toMatch(/2FA/)
    expect(text).not.toMatch(/dos factores/i)
    expect(text).not.toMatch(/no compartimos/i)
    expect(text).not.toMatch(/con terceros/i)
    expect(text).not.toMatch(/cifrado de datos sensibles/i)
    // Sí declara la medida real.
    expect(document.getElementById('seguridad')).toHaveTextContent('Cifrado de las credenciales de las cámaras')
  })

  it('lista los seis derechos, el plazo de respuesta y el reclamo ante la Agencia', () => {
    renderPolicy()

    const rights = document.getElementById('derechos') as HTMLElement
    for (const right of ['Acceso', 'Rectificación', 'Supresión', 'Oposición', 'Bloqueo', 'Portabilidad']) {
      expect(within(rights).getByText(right)).toBeInTheDocument()
    }
    expect(rights).toHaveTextContent('30 días corridos')
    expect(within(rights).getByRole('link', { name: 'Mi perfil' })).toHaveAttribute('href', PROFILE_PRIVACY_PATH)
    expect(rights).toHaveTextContent('Descargar mis datos')
    expect(document.getElementById('reclamo')).toHaveTextContent('Agencia de Protección de Datos Personales')
  })

  it('declara las decisiones automatizadas y que el reconocimiento facial es opcional y no abre accesos por sí solo', () => {
    renderPolicy()

    const decisions = document.getElementById('decisiones')
    expect(decisions).toHaveTextContent('Una negativa nunca es definitiva sin una persona')
    expect(decisions).toHaveTextContent('La comparación de rostros, en las cámaras donde el condominio la activa, no produce efectos sobre ti')
    expect(decisions).toHaveTextContent('no abre puertas ni portones, no avisa a nadie y no decide nada')
    expect(decisions).toHaveTextContent('se publicará una versión nueva de esta política')
    expect(decisions).not.toHaveTextContent('se usa para identificar a nadie')
  })
})

describe('PrivacyPolicyView: correcciones de la revisión de P7 (ciberseguridad y QA)', () => {
  it('(a) la auditoría conserva IP y navegador 365 días con fines de seguridad', () => {
    renderPolicy()

    const table = screen.getByRole('table', { name: 'Plazos de conservación de los datos' })
    const auditRow = within(table).getByRole('row', { name: startsWith('Registro de auditoría') })
    expect(auditRow).toHaveTextContent('dirección IP y su navegador')
    expect(auditRow).toHaveTextContent('365 días')
    expect(document.getElementById('seguridad')).toHaveTextContent(
      'su dirección IP y su navegador durante 365 días, con fines de seguridad',
    )
    // Ya no afirma que TODO dato personal de la auditoría va oculto.
    expect(document.body).not.toHaveTextContent(/acciones relevantes, con los datos personales ocultos/)
  })

  it('(b) declara las fuentes tipográficas externas que reciben la IP', () => {
    renderPolicy()

    const processors = document.getElementById('encargados') as HTMLElement
    expect(processors).toHaveTextContent('Google Fonts')
    expect(processors).toHaveTextContent('rsms.me')
    expect(processors).toHaveTextContent('reciben tu dirección IP')
  })

  it('(c) las solicitudes de aprobación cuentan el plazo desde que se crean', () => {
    renderPolicy()

    const table = screen.getByRole('table', { name: 'Plazos de conservación de los datos' })
    expect(within(table).getByRole('row', { name: startsWith('Solicitudes de aprobación') })).toHaveTextContent(
      'desde que se crean',
    )
  })

  it('(d) detalla qué incluye "Descargar mis datos" y que el resto se pide por correo', () => {
    renderPolicy()

    const rights = document.getElementById('derechos') as HTMLElement
    for (const item of DATA_EXPORT_CONTENTS) {
      expect(within(rights).getByText(item)).toBeInTheDocument()
    }
    expect(rights).toHaveTextContent('Las visitas que creaste')
    expect(rights).toHaveTextContent('versión del texto, fechas en que la diste y la revocaste, motivo, edad registrada')
    expect(rights).toHaveTextContent('la dirección IP y el navegador mientras se conservan')
    expect(rights).toHaveTextContent('Tus tomas de rostro activas (posición, calidad y fecha), sin imágenes ni códigos')
    expect(rights).toHaveTextContent(`No incluye ${DATA_EXPORT_EXCLUDED}: esos datos se piden por correo`)
  })

  it('(e) aclara que el QR no se envía por SMS', () => {
    renderPolicy()

    expect(document.getElementById('encargados')).toHaveTextContent(
      'El envío del código QR al visitante por SMS no está activo.',
    )
  })

  it('una cuenta dada de baja se anonimiza a los 30 días y sus vehículos se borran', () => {
    renderPolicy()

    const table = screen.getByRole('table', { name: 'Plazos de conservación de los datos' })
    const row = within(table).getByRole('row', { name: startsWith('Cuenta dada de baja') })
    expect(row).toHaveTextContent('los vehículos de la cuenta')
    expect(row).toHaveTextContent('se borran sus vehículos')
    expect(row).toHaveTextContent('30 días')
  })

  it('(f) los registros técnicos del servidor se conservan 30 días', () => {
    renderPolicy()

    const table = screen.getByRole('table', { name: 'Plazos de conservación de los datos' })
    expect(within(table).getByRole('row', { name: startsWith('Registros técnicos del servidor') })).toHaveTextContent(
      '30 días',
    )
    expect(document.getElementById('seguridad')).toHaveTextContent('se borran a los 30 días')
  })
})

describe('PrivacyPolicyView: responsable y contacto configurables', () => {
  it('usa VITE_PRIVACY_CONTROLLER_NAME y VITE_PRIVACY_CONTACT_EMAIL', () => {
    vi.stubEnv('VITE_PRIVACY_CONTROLLER_NAME', 'Comunidad Condominio San Lorenzo')
    vi.stubEnv('VITE_PRIVACY_CONTACT_EMAIL', 'privacidad@sanlorenzo.cl')
    renderPolicy()

    const controller = document.getElementById('responsable') as HTMLElement
    expect(controller).toHaveTextContent('Comunidad Condominio San Lorenzo')
    expect(within(controller).getByRole('link', { name: 'privacidad@sanlorenzo.cl' })).toHaveAttribute(
      'href',
      'mailto:privacidad@sanlorenzo.cl',
    )
    expect(within(document.getElementById('derechos') as HTMLElement).getByRole('link', {
      name: 'privacidad@sanlorenzo.cl',
    })).toBeInTheDocument()
    expect(screen.queryByText(MISSING_PRIVACY_CONTACT_TEXT)).not.toBeInTheDocument()
  })

  it('sin variables muestra textos de respaldo claros', () => {
    vi.stubEnv('VITE_PRIVACY_CONTROLLER_NAME', '')
    vi.stubEnv('VITE_PRIVACY_CONTACT_EMAIL', '')
    renderPolicy()

    const controller = document.getElementById('responsable') as HTMLElement
    expect(controller).toHaveTextContent(DEFAULT_PRIVACY_CONTROLLER_NAME)
    expect(controller).toHaveTextContent(MISSING_PRIVACY_CONTACT_TEXT)
    expect(screen.queryByRole('link', { name: /@/ })).not.toBeInTheDocument()
  })

  it('un correo con formato inválido cuenta como faltante', () => {
    vi.stubEnv('VITE_PRIVACY_CONTACT_EMAIL', 'no-es-un-correo')
    renderPolicy()

    expect(document.getElementById('responsable')).toHaveTextContent(MISSING_PRIVACY_CONTACT_TEXT)
    expect(screen.queryByText('no-es-un-correo')).not.toBeInTheDocument()
  })
})

describe('PrivacyPolicyView: registro de personas en la puerta (bitácora peatonal)', () => {
  it('explica qué se guarda, que no se identifica a nadie, dónde se almacena y que no va a la IA, y los plazos 30/90', () => {
    renderPolicy()

    const section = document.getElementById('biometria')
    expect(section).not.toBeNull()
    expect(section).toHaveTextContent('Registro de personas en la puerta')
    expect(section).toHaveTextContent('una foto, la dirección (entró o salió) y la hora de quien cruza la puerta')
    expect(section).toHaveTextContent('solo cuenta quién entra y quién sale: no identifica a nadie ni usa reconocimiento facial')
    expect(section).toHaveTextContent('Solo si además la administración activa la comparación de rostros en esa cámara')
    expect(section).toHaveTextContent('se guardan en Cloudflare')
    expect(section).toHaveTextContent('no se envían a la inteligencia artificial ni se usan para otros fines')
    expect(section).not.toHaveTextContent('no se envía a terceros')
    expect(section).toHaveTextContent('La foto se elimina a los 30 días y el registro, a los 90 días')
  })

  it('declara el recorte del rostro: opcional, sin identificar, sin plantilla biométrica y con el plazo de la foto', () => {
    renderPolicy()

    const section = document.getElementById('biometria')
    expect(section).toHaveTextContent('Recorte del rostro')
    expect(section).toHaveTextContent('apagada por defecto')
    expect(section).toHaveTextContent('además de la foto del paso se guarda un recorte del rostro de quien cruza')
    expect(section).toHaveTextContent('Con esa opción sola, el recorte no se usa para identificar a nadie ni se convierte en una plantilla biométrica')
    expect(section).toHaveTextContent('solo si la comparación está activada en esa cámara, el rostro se compara')
    expect(section).toHaveTextContent('se elimina a los 30 días, el mismo plazo que la foto')
    expect(document.getElementById('datos')).toHaveTextContent('recorte de su rostro')
  })

  it('declara la versión 5.0 vigente desde el 10 de diciembre de 2026', () => {
    expect(PRIVACY_POLICY_VERSION).toBe('5.0')
    expect(PRIVACY_POLICY_EFFECTIVE_DATE_LABEL).toBe('10 de diciembre de 2026')
  })

  it('la tabla de conservación incluye el registro (90 días) y la foto cae con las imágenes (30 días)', () => {
    renderPolicy()

    const table = screen.getByRole('table', { name: 'Plazos de conservación de los datos' })
    expect(within(table).getByRole('row', { name: startsWith('Registro de personas') })).toHaveTextContent('90 días')
    expect(within(table).getByRole('row', { name: startsWith('Imágenes') })).toHaveTextContent('registro de personas')
  })

  it('figura entre las finalidades, condicionada a que la administración lo active', () => {
    renderPolicy()

    expect(document.getElementById('finalidades')).toHaveTextContent(
      'registro de personas, solo si la administración lo activa',
    )
  })
})

describe('PrivacyPolicyView: reconocimiento facial solo con autorización (sección 12, versión 5.0)', () => {
  it('titula la sección con la frase nueva y ya no dice que no hay reconocimiento', () => {
    renderPolicy()

    expect(screen.getByRole('heading', { level: 2, name: /Reconocimiento facial solo con tu autorización/ })).toBeInTheDocument()
    const section = document.getElementById('biometria')
    expect(section).not.toHaveTextContent('no identifica a las personas por su rostro ni por su voz')
    expect(screen.queryByText(/Sin reconocimiento facial ni de voz/)).not.toBeInTheDocument()
  })

  it('declara que es opcional, para mayores de 18, en un paso aparte y revocable desde Mi perfil', () => {
    renderPolicy()

    const section = document.getElementById('biometria')
    expect(section).toHaveTextContent('Registrar tu rostro es opcional y solo se hace con tu autorización')
    expect(section).toHaveTextContent('mayores de 18 años')
    expect(section).toHaveTextContent('en un paso aparte')
    expect(section).toHaveTextContent('revocarlo cuando quieras desde Mi perfil')
    expect(section).toHaveTextContent('se borran tus códigos y tus recortes')
    expect(section).not.toHaveTextContent(/códigos[^.]*de inmediato/)
  })

  it('declara qué se guarda, por cuánto tiempo y que las copias de respaldo pueden conservar los códigos', () => {
    renderPolicy()

    const section = document.getElementById('biometria')
    expect(section).toHaveTextContent('un código numérico de tu rostro, que no permite reconstruir la foto, y un recorte pequeño')
    expect(section).toHaveTextContent('La foto original no se guarda')
    expect(section).toHaveTextContent('la fecha en que la diste y la versión del texto que aceptaste')
    expect(section).toHaveTextContent('Mientras dure tu autorización, y como máximo 365 días sin actividad registrada en el sistema')
    expect(section).toHaveTextContent('el código numérico se borra en el momento y el recorte también')
    expect(section).toHaveTextContent('en el siguiente barrido diario')
    expect(section).toHaveTextContent('Las copias de respaldo de la base de datos pueden conservar esos códigos')
  })

  it('declara la constancia tras revocar: lo que se conserva, 365 días para la IP y el navegador y borrado inmediato si se pide la supresión', () => {
    renderPolicy()

    const section = document.getElementById('biometria')
    expect(section).toHaveTextContent('marcado como revocado')
    expect(section).toHaveTextContent('tu edad registrada y el motivo de la revocación')
    expect(section).toHaveTextContent('La dirección IP y el navegador desde donde la diste se conservan hasta 365 días después de la revocación y luego se borran')
    expect(section).toHaveTextContent('si pides la supresión de tus datos, se borran de inmediato')
    expect(section).not.toHaveTextContent('sin un plazo definido')
    expect(section).not.toHaveTextContent('solo la constancia')
    expect(section).toHaveTextContent('desde Mi perfil, en Reconocimiento en el acceso')
    const table = screen.getByRole('table', { name: 'Plazos de conservación de los datos' })
    const row = within(table).getByRole('row', { name: startsWith('Constancia de tu autorización de rostro') })
    expect(row).toHaveTextContent('365 días')
    expect(row).toHaveTextContent('desde que la revocas (dirección IP y navegador)')
    expect(row).toHaveTextContent('Se borran la dirección IP y el navegador; si pides borrar tus datos, se borran de inmediato')
    expect(row).not.toHaveTextContent('plazo por definir')
  })

  it('declara la comparación en sombra: modo de prueba, solo la administración la ve, sin efectos, y las tomas no se usan para entrenar', () => {
    renderPolicy()

    const section = document.getElementById('biometria')
    expect(section).not.toHaveTextContent('aún no está habilitado')
    expect(section).not.toHaveTextContent('el registro no abre puertas ni portones ni se usa para identificar a nadie')
    expect(section).toHaveTextContent('Cuando el condominio lo activa en una cámara de acceso peatonal, el sistema compara el rostro de quien cruza con los rostros registrados')
    expect(section).toHaveTextContent('Hoy funciona en modo de prueba')
    expect(section).toHaveTextContent('el resultado solo lo ve la administración (y el soporte de la plataforma), para medir si el sistema acierta')
    expect(section).toHaveTextContent('un administrador confirma a mano quién era')
    expect(section).toHaveTextContent('no abre puertas ni portones, no avisa a nadie, y ni los conserjes ni los residentes ven el resultado')
    expect(section).toHaveTextContent('Si el reconocimiento llegara a abrir accesos o a tener otro efecto, se publicará una versión nueva de esta política')
    expect(section).toHaveTextContent('no se usan para entrenar ni ajustar sistemas sin tu autorización')
    expect(section).toHaveTextContent('el operador de la plataforma (soporte)')
  })

  it('tiene un apartado para quien cruza sin haber registrado su rostro: transitorio, sin código guardado y sin vínculo', () => {
    renderPolicy()

    const section = document.getElementById('biometria')
    expect(section).toHaveTextContent('Si cruzas por una cámara con comparación y no registraste tu rostro')
    expect(section).toHaveTextContent('el sistema procesa el rostro de todas las personas que cruzan, también el de quienes no se registraron')
    expect(section).toHaveTextContent('Tu rostro se procesa de forma transitoria: el código numérico se calcula en memoria y se descarta, sin guardarse')
    expect(section).toHaveTextContent('que no hubo identificación, el motivo y un número de parecido, sin tu nombre ni vínculo con ninguna persona')
    expect(section).toHaveTextContent('Eso se borra con la foto del paso, a los 30 días')
  })

  it('declara qué se guarda si te identifica, su plazo, que al revocar se borra, el control de duplicados y dónde se guardan', () => {
    renderPolicy()

    const section = document.getElementById('biometria')
    expect(section).toHaveTextContent('Si el sistema te identifica.')
    expect(section).toHaveTextContent('se guarda que fuiste tú (y, si un administrador lo revisa, a quién confirmó que era)')
    expect(section).toHaveTextContent('Se conserva el mismo plazo que la foto del paso: 30 días')
    expect(section).toHaveTextContent('Si revocas tu autorización, si caduca o si tu cuenta se da de baja o se anonimiza, se borran de inmediato los resultados asociados a ti')
    expect(section).toHaveTextContent('al revocar, se borran tus códigos y tus recortes, y también los resultados de la comparación asociados a ti')
    expect(section).toHaveTextContent('Control de duplicados.')
    expect(section).toHaveTextContent('Solo ve los nombres de las dos cuentas y un número de parecido, nunca imágenes ni códigos')
    expect(section).toHaveTextContent('Los resultados de la comparación los ve solo la administración con permiso para revisarlos, y el soporte')
    expect(section).toHaveTextContent('está en servidores ubicados en Alemania, fuera de Chile')
    expect(section).toHaveTextContent('Las imágenes y los recortes se guardan en Cloudflare')
    expect(section).not.toHaveTextContent('Unión Europea')
    expect(document.getElementById('transferencias')).toHaveTextContent('en servidores ubicados en Alemania, fuera de Chile')
  })

  it('la tabla de plazos tiene la fila del resultado de la comparación (30 días, con la foto del paso) y la exportación lo incluye', () => {
    renderPolicy()

    const table = screen.getByRole('table', { name: 'Plazos de conservación de los datos' })
    const row = within(table).getByRole('row', { name: startsWith('Resultado de la comparación de rostros') })
    expect(row).toHaveTextContent('30 días')
    expect(row).toHaveTextContent('desde el paso')
    expect(row).toHaveTextContent('junto con la foto del paso')
    expect(row).toHaveTextContent('sin nombre ni vínculo con ninguna persona')
    expect(document.getElementById('derechos')).toHaveTextContent(
      'Los pasos por una cámara con comparación de rostros en que el sistema te propuso o un administrador te confirmó: fecha, cámara y resultado',
    )
  })

  it('no cita un artículo concreto como base legal del rostro', () => {
    renderPolicy()

    const purposes = document.getElementById('finalidades')
    expect(purposes).toHaveTextContent('consentimiento expreso, que la ley exige para datos sensibles como los biométricos')
    expect(purposes).not.toHaveTextContent('art. 12')
  })

  it('las cifras clave no afirman que no hay reconocimiento ni que el rostro es solo si lo autorizas', () => {
    renderPolicy()

    expect(screen.getByText('Rostro: registro opcional')).toBeInTheDocument()
    expect(screen.getByText('donde se compara, solo lo ve la administración; tu voz nunca se usa para identificarte')).toBeInTheDocument()
    expect(screen.queryByText('Rostro: solo si lo autorizas')).not.toBeInTheDocument()
    expect(screen.queryByText('Sin reconocimiento')).not.toBeInTheDocument()
    expect(screen.getByText('Sin audio')).toBeInTheDocument()
    expect(screen.getAllByText('30 días').length).toBeGreaterThan(0)
    expect(screen.getAllByText('90 días').length).toBeGreaterThan(0)
  })

  it('declara que hoy no abre puertas, qué ve la administración y que la voz no identifica a nadie', () => {
    renderPolicy()

    const section = document.getElementById('biometria')
    expect(section).toHaveTextContent('no abre puertas ni portones')
    expect(section).toHaveTextContent('nunca las imágenes')
    expect(section).toHaveTextContent('puede revocar su registro')
    expect(section).toHaveTextContent('No usamos la voz para identificar a nadie')
  })

  it('el resto de la política no contradice la sección: datos, finalidades, exportación y tabla de plazos', () => {
    renderPolicy()

    expect(document.getElementById('datos')).toHaveTextContent('Si lo autorizas: por cada toma que registras')
    expect(document.getElementById('datos')).toHaveTextContent('de quien no registró su rostro no se guarda el código')
    expect(document.getElementById('datos')).not.toHaveTextContent('No se tratan datos sensibles')
    expect(document.getElementById('finalidades')).toHaveTextContent('Registrar tu rostro para que el sistema pueda reconocerte como residente en el acceso')
    expect(document.getElementById('finalidades')).toHaveTextContent('Comparar el rostro de quien cruza una puerta con los rostros registrados, en modo de prueba')
    expect(document.getElementById('finalidades')).not.toHaveTextContent('cuando se habilite')
    expect(document.getElementById('derechos')).toHaveTextContent('Tus tomas de rostro activas')
    expect(document.getElementById('derechos')).not.toHaveTextContent('navegador guardados')
    const table = screen.getByRole('table', { name: 'Plazos de conservación de los datos' })
    expect(within(table).getByRole('row', { name: startsWith('Registro de tu rostro') })).toHaveTextContent('365 días')
  })
})

describe('PrivacyPolicyView: navegación y presentación', () => {
  it('el índice marca la sección actual y en celular se despliega con el botón "Contenido"', async () => {
    const user = userEvent.setup()
    renderPolicy()

    const toc = screen.getByRole('navigation', { name: 'Índice de la política' })
    const first = PRIVACY_POLICY_SECTIONS[0]
    expect(within(toc).getByRole('link', { name: first.title })).toHaveAttribute('aria-current', 'location')
    expect(within(toc).getAllByRole('link').filter((link) => link.hasAttribute('aria-current'))).toHaveLength(1)

    const toggle = within(toc).getByRole('button', { name: /Contenido/ })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
  })

  it('al elegir una sección del índice móvil, el foco pasa a su encabezado y no queda en la lista plegada', async () => {
    const user = userEvent.setup()
    renderPolicy()

    const toc = screen.getByRole('navigation', { name: 'Índice de la política' })
    await user.click(within(toc).getByRole('button', { name: /Contenido/ }))
    const target = PRIVACY_POLICY_SECTIONS[7]
    await user.click(within(toc).getByRole('link', { name: target.title }))

    expect(screen.getByRole('heading', { level: 2, name: target.title })).toHaveFocus()
    expect(within(toc).getByRole('button', { name: /Contenido/ })).toHaveAttribute('aria-expanded', 'false')
  })

  it.each([['#%E0'], ['#no-existe'], ['#%E0%A4%A']])('un hash inválido o desconocido (%s) no rompe la página', (hash) => {
    renderWithProviders(<PrivacyPolicyView />, { route: `/privacy-policy${hash}` })

    expect(screen.getByRole('heading', { level: 1, name: 'Política de privacidad' })).toBeInTheDocument()
    expect(screen.getAllByRole('heading', { level: 2 }).length).toBeGreaterThanOrEqual(PRIVACY_POLICY_SECTIONS.length)
  })

  it('un hash de sección conocido lleva a su ancla', () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    try {
      renderWithProviders(<PrivacyPolicyView />, { route: '/privacy-policy#derechos' })

      expect(scrollIntoView).toHaveBeenCalledTimes(1)
      expect(scrollIntoView.mock.contexts[0]).toBe(document.getElementById('derechos'))
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    }
  })

  it('el logo es el Wordmark de la app y lleva al inicio', () => {
    renderPolicy()

    expect(screen.getByRole('link', { name: 'VigilIA+, ir al inicio' })).toHaveAttribute('href', '/')
  })

  it('la barra superior lleva a Vigilia y muestra versión y vigencia', () => {
    renderPolicy()

    expect(screen.getByRole('link', { name: /Ir a Vigilia/ })).toHaveAttribute('href', '/')
    expect(screen.getByText(`Versión ${PRIVACY_POLICY_VERSION}`, { selector: 'strong' })).toBeInTheDocument()
  })

  it('los plazos también están como lista para celular, con el mismo contenido que la tabla', () => {
    renderPolicy()

    const list = screen.getByRole('list', { name: 'Plazos de conservación de los datos' })
    const cards = within(list).getAllByRole('listitem')
    expect(cards).toHaveLength(RETENTION_RULES.length)
    for (const [index, rule] of RETENTION_RULES.entries()) {
      expect(cards[index]).toHaveTextContent(rule.data)
      expect(cards[index]).toHaveTextContent(describeRetentionPeriod(rule))
      expect(cards[index]).toHaveTextContent(rule.action)
    }
  })
})
