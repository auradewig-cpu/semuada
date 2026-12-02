import { useMutation } from '@tanstack/react-query';
import { apiRequest } from '@/lib/queryClient';

export interface GeneratedCaption {
  caption: string;
  hashtags: string[];
  warnings: string[];
  /** True when every attempt was still too close to an earlier caption. */
  stillSimilar: boolean;
}

// One caption + five hashtags, different from what this product has already
// been posted with (see app/api/content-generator/caption/route.ts).
export function useGenerateCaption() {
  return useMutation({
    mutationFn: async (payload: { productId: string; currentCaption: string; currentHashtags: string[] }) => {
      const res = await apiRequest('POST', '/api/content-generator/caption', payload);
      return res.json() as Promise<GeneratedCaption>;
    },
  });
}
