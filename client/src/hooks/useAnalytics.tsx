import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '@/lib/queryClient';
import type { Period } from '@root/lib/analyticsClicks';

export type { Period };

export interface AnalyticsData {
  totalProducts: number;
  totalClicks: number;
  topProducts: { product_id: string; product_name: string; click_count: number }[];
  /** ISO time of the latest reset, only when it is what limits this period's count. */
  clicksSince: string | null;
  lastReset: {
    reset_at: string;
    clicks_before: number;
    /** What "Batalkan reset terakhir" falls back to; null = from the first click. */
    previous_reset_at: string | null;
  } | null;
}

export function useAnalytics(period: Period = 'all') {
  return useQuery<AnalyticsData>({
    queryKey: ['analytics', period],
    queryFn: async () => {
      const res = await fetch(`/api/analytics?period=${period}`, { credentials: 'include' });
      if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
      return res.json();
    },
  });
}

// Both change products.clicks too (the storefront's "Populer" sort), so the
// product lists are refetched along with the analytics.
function useInvalidateClickData() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: ['analytics'] });
    queryClient.invalidateQueries({ queryKey: ['products'] });
  };
}

export function useResetClicks() {
  const invalidate = useInvalidateClickData();
  return useMutation({
    mutationFn: async () => {
      const res = await apiRequest('POST', '/api/analytics/reset-clicks');
      return res.json() as Promise<{ ok: true; reset_at: string; clicks_before: number }>;
    },
    onSuccess: invalidate,
  });
}

export function useUndoClickReset() {
  const invalidate = useInvalidateClickData();
  return useMutation({
    mutationFn: async () => {
      const res = await apiRequest('DELETE', '/api/analytics/reset-clicks');
      return res.json() as Promise<{ ok: true }>;
    },
    onSuccess: invalidate,
  });
}
