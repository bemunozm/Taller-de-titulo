import { describe, expect, it } from 'vitest'
import {
  LEGAL_PLACEHOLDER_LABELS,
  getLegalParties,
  getPlaceholderLabel,
  humanizePlaceholderKey,
  isContractOnlyKey,
  parseLegalParties,
} from './legalConfig'

describe('parseLegalParties (VITE_LEGAL_PARTIES)', () => {
  it('lee un objeto JSON de textos y descarta lo vacío', () => {
    expect(parseLegalParties('{"COMUNIDAD_RUT":" 65.000.000-0 ","OPERADOR_RUT":"","COMUNIDAD_DOMICILIO":"Calle 1"}')).toEqual({
      COMUNIDAD_RUT: '65.000.000-0',
      COMUNIDAD_DOMICILIO: 'Calle 1',
    })
  })

  it('un JSON inválido, un valor que no es objeto de textos o un env faltante se ignoran enteros, sin lanzar', () => {
    for (const raw of ['{no es json', '[1,2]', '"texto"', '42', 'null', '{"A": 3}', '{"A": {"b": "c"}}', '', '   ', undefined, 7]) {
      expect(parseLegalParties(raw), String(raw)).toEqual({})
    }
  })
})

describe('claves de contrato (nunca salen del bundle público)', () => {
  const CONTRACT_KEYS = [
    'PRECIO',
    'FORMA_DE_PAGO',
    'TOPE_RESPONSABILIDAD',
    'NIVEL_DE_SERVICIO',
    'CANAL_SOPORTE',
    'TIEMPO_RESPUESTA_SOPORTE',
    'PLAZO_CONTRATO',
    'PLAZO_AVISO_TERMINO',
    'PLAZO_DEVOLUCION_DATOS',
    'PLAZO_RETIRO_EQUIPOS',
    'PLAZO_AVISO_CAMBIOS',
    'ESTADO_DPA_CLOUDFLARE',
    'ESTADO_DPA_NETCUP',
    'ESTADO_DPA_ALGO_NUEVO',
    'ORGANO_QUE_AUTORIZA',
    'FECHA_ACUERDO',
    'OPERADOR_REPRESENTANTE',
  ]

  it('se ignoran aunque estén en VITE_LEGAL_PARTIES, y las públicas se conservan', () => {
    const json = JSON.stringify({ ...Object.fromEntries(CONTRACT_KEYS.map((key) => [key, 'secreto'])), COMUNIDAD_RUT: '65.000.000-0' })
    expect(parseLegalParties(json)).toEqual({ COMUNIDAD_RUT: '65.000.000-0' })
    expect(getLegalParties({ VITE_LEGAL_PARTIES: json })).toEqual({ COMUNIDAD_RUT: '65.000.000-0' })
  })

  it('isContractOnlyKey reconoce cada clave y el prefijo ESTADO_DPA_', () => {
    for (const key of CONTRACT_KEYS) expect(isContractOnlyKey(key), key).toBe(true)
    for (const key of ['COMUNIDAD_RUT', 'OPERADOR_RUT', 'FECHA_VIGENCIA', 'CORREO_PRIVACIDAD', 'PLAZO_RESPALDOS']) {
      expect(isContractOnlyKey(key), key).toBe(false)
    }
  })
})

describe('getLegalParties', () => {
  it('respalda COMUNIDAD_NOMBRE y CORREO_PRIVACIDAD con las variables de privacidad existentes', () => {
    expect(
      getLegalParties({ VITE_PRIVACY_CONTROLLER_NAME: 'Los Aromos', VITE_PRIVACY_CONTACT_EMAIL: 'privacidad@aromos.cl' }),
    ).toEqual({ COMUNIDAD_NOMBRE: 'Los Aromos', CORREO_PRIVACIDAD: 'privacidad@aromos.cl' })
  })

  it('VITE_LEGAL_PARTIES manda sobre el respaldo', () => {
    expect(
      getLegalParties({
        VITE_PRIVACY_CONTROLLER_NAME: 'Respaldo',
        VITE_LEGAL_PARTIES: '{"COMUNIDAD_NOMBRE":"Los Aromos","COMUNIDAD_RUT":"65.000.000-0"}',
      }),
    ).toEqual({ COMUNIDAD_NOMBRE: 'Los Aromos', COMUNIDAD_RUT: '65.000.000-0' })
  })

  it('no inventa el nombre con el respaldo "La administración del condominio" ni acepta un correo inválido', () => {
    expect(getLegalParties({ VITE_PRIVACY_CONTACT_EMAIL: 'no-es-correo' })).toEqual({})
  })

  it('los valores por defecto del documento quedan debajo de la configuración', () => {
    expect(getLegalParties({}, { FECHA_VIGENCIA: '14 de diciembre de 2026' })).toEqual({ FECHA_VIGENCIA: '14 de diciembre de 2026' })
    expect(getLegalParties({ VITE_LEGAL_PARTIES: '{"FECHA_VIGENCIA":"1 de enero de 2027"}' }, { FECHA_VIGENCIA: 'x' })).toEqual({
      FECHA_VIGENCIA: '1 de enero de 2027',
    })
  })
})

describe('etiquetas de los marcadores', () => {
  it('cada clave conocida tiene una etiqueta legible; la desconocida se humaniza', () => {
    expect(getPlaceholderLabel('OPERADOR_RAZON_SOCIAL')).toBe('Razón social del operador')
    expect(getPlaceholderLabel('NUEVA_CLAVE_X')).toBe(humanizePlaceholderKey('NUEVA_CLAVE_X'))
    expect(humanizePlaceholderKey('NUEVA_CLAVE_X')).toBe('Nueva clave x')
    // Una clave heredada de Object no es una etiqueta.
    expect(getPlaceholderLabel('constructor')).toBe('Constructor')
    expect(getPlaceholderLabel('toString')).toBe(humanizePlaceholderKey('toString'))
    for (const [key, label] of Object.entries(LEGAL_PLACEHOLDER_LABELS)) {
      expect(label.length, key).toBeGreaterThan(3)
    }
  })
})
