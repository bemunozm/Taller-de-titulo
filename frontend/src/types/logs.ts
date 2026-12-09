/**
 * Registros técnicos de la plataforma (`GET /logs`). Los valores copian los enums del
 * backend; el que no reconozca la interfaz se muestra legible, nunca rompe.
 */
export const LOG_LEVELS = ['DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL'] as const
export type LogLevel = (typeof LOG_LEVELS)[number]

export const LOG_TYPES = [
  'HTTP_REQUEST',
  'HTTP_RESPONSE',
  'MEDIAMTX_API',
  'WORKER_API',
  'OPENAI_API',
  'DATABASE',
  'WEBSOCKET',
  'STREAM',
  'DETECTION',
  'NOTIFICATION',
  'SYSTEM',
  'EXCEPTION',
  'AGENT_TOOL_CALL',
] as const
export type LogType = (typeof LOG_TYPES)[number]

export const SERVICE_NAMES = ['BACKEND', 'MEDIAMTX', 'WORKER_PYTHON', 'OPENAI', 'DATABASE', 'REDIS', 'FRONTEND'] as const
export type ServiceName = (typeof SERVICE_NAMES)[number]

/** Fila de la lista: sin cuerpos, traza ni metadatos (eso viene en `GET /logs/:id`). */
export interface SystemLogRow {
  id: string
  level: string
  type: string
  service: string
  message: string
  method: string | null
  url: string | null
  statusCode: number | null
  /** Milisegundos. */
  responseTime: number | null
  errorMessage: string | null
  correlationId: string | null
  ipAddress: string | null
  createdAt: string
}

/** Registro completo; el servidor ya redactó datos personales al leerlo. */
export interface SystemLogDetail extends SystemLogRow {
  requestData: unknown
  responseData: unknown
  metadata: Record<string, unknown> | null
  stackTrace: string | null
  userAgent: string | null
}

export interface SystemLogPageMeta {
  total: number
  page: number
  limit: number
  totalPages: number
}

export interface SystemLogPage {
  data: SystemLogRow[]
  meta: SystemLogPageMeta
}

export interface SystemLogQuery {
  level?: string
  type?: string
  service?: string
  statusCode?: number
  correlationId?: string
  search?: string
  startDate?: string
  endDate?: string
  page?: number
  limit?: number
}

export interface SystemLogStats {
  totalLogs: number
  /** ERROR + FATAL. */
  errorCount: number
  /** Milisegundos; 0 si ningún registro trae tiempo. */
  medianResponseTime: number
  byLevel: Record<string, number>
  topErrors: Array<{ message: string; count: number; lastAt: string }>
}
