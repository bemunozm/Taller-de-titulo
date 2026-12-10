import api from '@/lib/axios';
import { metricsOverviewSchema, responseTimeExportSchema } from '../types/metrics';
import type { MetricsOverview, ResponseTimeExport } from '../types/metrics';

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
};

export default DashboardAPI;
