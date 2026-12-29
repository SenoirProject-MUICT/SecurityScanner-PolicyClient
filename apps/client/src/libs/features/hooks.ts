import { useQuery } from '@tanstack/react-query'
import { useAuth } from '@/stores/auth-store'
import { platformService, type FeatureKey } from '@/libs/platform'
import { platformQueryKeys } from '@/libs/platform/hooks'

export function useFeatures() {
  const { user } = useAuth()
  return useQuery({
    queryKey: platformQueryKeys.features(),
    queryFn: () => platformService.getFeatures(),
    enabled: Boolean(user),
    staleTime: 60_000,
    retry: false,
  })
}

/** Returns whether a feature flag is enabled. Defaults to true for existing flags while loading; thaiLanguage fails closed to false. */
export function useFeature(key: FeatureKey): boolean {
  const { data } = useFeatures()
  return data ? Boolean(data[key]) : key !== 'thaiLanguage'
}
