import api from '@/lib/axios';
import type {
  DashboardSummary,
  PerformanceTrendData,
  RecentActivityItem,
  PlateDetection,
  DetectionHourlyData,
  CameraActivityData,
  VisitTypeDistribution,
  ErrorTrendData,
  DashboardQueryParams,
  VisitsTrendQueryParams,
  RecentActivityQueryParams,
  DetectionsQueryParams,
} from '../types/dashboard';
import {
  dashboardSummarySchema,
  performanceTrendDataSchema,
  recentActivityItemSchema,
  plateDetectionSchema,
  detectionHourlyDataSchema,
  cameraActivityDataSchema,
  visitTypeDistributionSchema,
  errorTrendDataSchema,
} from '../types/dashboard';
import { metricsOverviewSchema, responseTimeExportSchema } from '../types/metrics';
import type { MetricsOverview, ResponseTimeExport } from '../types/metrics';
import { z } from 'zod';

const DashboardAPI = {
  /**
   * Obtener resumen completo del dashboard
   */
  getSummary: async (params?: DashboardQueryParams): Promise<DashboardSummary> => {
    // Nada de la respuesta va a la consola: trae nombres de visitantes y residentes.
    const response = await api.get<unknown>('/dashboard/summary', { params });
    const result = dashboardSummarySchema.safeParse(response.data);
    if (!result.success) {
      // Sin el detalle de zod: sus mensajes pueden citar valores recibidos.
      throw new Error('Los datos del dashboard llegaron con un formato inesperado.');
    }
    return result.data;
  },

  /**
   * Obtener tendencia de visitas por días
   */
  getVisitsTrend: async (params?: VisitsTrendQueryParams): Promise<PerformanceTrendData[]> => {
    const response = await api.get('/dashboard/visits/trend', { params });
    return z.array(performanceTrendDataSchema).parse(response.data);
  },

  /**
   * Obtener actividad reciente del sistema
   */
  getRecentActivity: async (params?: RecentActivityQueryParams): Promise<RecentActivityItem[]> => {
    const response = await api.get('/dashboard/activity/recent', { params });
    return z.array(recentActivityItemSchema).parse(response.data);
  },

  /**
   * Obtener últimas detecciones con detalles
   */
  getLatestDetections: async (params?: DetectionsQueryParams): Promise<PlateDetection[]> => {
    const response = await api.get('/dashboard/detections/latest', { params });
    return z.array(plateDetectionSchema).parse(response.data);
  },

  /**
   * Obtener distribución de detecciones por hora del día
   */
  getDetectionsByHour: async (): Promise<DetectionHourlyData[]> => {
    const response = await api.get('/dashboard/detections/hourly');
    return z.array(detectionHourlyDataSchema).parse(response.data);
  },

  /**
   * Obtener actividad de detecciones por cámara
   */
  getCameraActivity: async (): Promise<CameraActivityData[]> => {
    const response = await api.get('/dashboard/cameras/activity');
    return z.array(cameraActivityDataSchema).parse(response.data);
  },

  /**
   * Vista Métricas: una sola consulta con todas las secciones (cada una con su propio `ok`).
   * `from` y `to` son ISO 8601 con zona.
   */
  getMetricsOverview: async (from: string, to: string): Promise<MetricsOverview> => {
    const response = await api.get<unknown>('/dashboard/metrics/overview', { params: { from, to } });
    const result = metricsOverviewSchema.safeParse(response.data);
    if (!result.success) {
      throw new Error('Las métricas llegaron con un formato inesperado.');
    }
    return result.data;
  },

  /**
   * Pasadas con tiempo medido del período, de la más nueva a la más vieja (tope de 5.000), para exportar.
   */
  getResponseTimeExport: async (from: string, to: string): Promise<ResponseTimeExport> => {
    const response = await api.get<unknown>('/dashboard/metrics/response-time/detailed', { params: { from, to } });
    const result = responseTimeExportSchema.safeParse(response.data);
    if (!result.success) {
      throw new Error('La exportación llegó con un formato inesperado.');
    }
    return result.data;
  },

  /**
   * Obtener distribución de tipos de visitas
   */
  getVisitTypeDistribution: async (): Promise<VisitTypeDistribution> => {
    const response = await api.get('/dashboard/visits/distribution');
    return visitTypeDistributionSchema.parse(response.data);
  },

  /**
   * Obtener tendencias de errores por servicio
   */
  getErrorTrends: async (): Promise<ErrorTrendData[]> => {
    const response = await api.get('/dashboard/errors/trends');
    return z.array(errorTrendDataSchema).parse(response.data);
  },
};

export default DashboardAPI;
