import api from '@/lib/axios';
import {
  gateResponseExportSchema,
  metricsOverviewSchema,
  plateReadRateExportSchema,
  responseTimeExportSchema,
} from '../types/metrics';
import type { GateResponseExport, MetricsOverview, PlateReadRateExport, ResponseTimeExport } from '../types/metrics';

const DashboardAPI = {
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

  /** Cruces contados del período con cómo se leyó cada uno (sin patente), de más nuevo a más viejo (tope de 5.000). */
  getPlateReadRateExport: async (from: string, to: string): Promise<PlateReadRateExport> => {
    const response = await api.get<unknown>('/dashboard/metrics/plate-read-rate/detailed', { params: { from, to } });
    const result = plateReadRateExportSchema.safeParse(response.data);
    if (!result.success) {
      throw new Error('La exportación llegó con un formato inesperado.');
    }
    return result.data;
  },

  /** Aperturas automáticas medidas del período con el tiempo de cada tramo (tope de 5.000). */
  getGateResponseExport: async (from: string, to: string): Promise<GateResponseExport> => {
    const response = await api.get<unknown>('/dashboard/metrics/gate-response/detailed', { params: { from, to } });
    const result = gateResponseExportSchema.safeParse(response.data);
    if (!result.success) {
      throw new Error('La exportación llegó con un formato inesperado.');
    }
    return result.data;
  },
};

export default DashboardAPI;
