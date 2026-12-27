import { useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import { authQueryKeys } from './query-keys'
import { authService } from './index'
import type { Device, DevicePage } from './types'

type Pages = InfiniteData<DevicePage, string | null>

export function useDevices(userId: string) {
  return useInfiniteQuery({
    queryKey: authQueryKeys.devices(userId),
    queryFn: ({ pageParam }) => authService.listDevices(pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    // Another device can sign in at any time: look again each time Settings opens.
    staleTime: 0,
  })
}

/** Takes signed-out devices off the list at once, then asks the server what is left. */
export function useForgetDevices(userId: string) {
  const queryClient = useQueryClient()
  const queryKey = authQueryKeys.devices(userId)
  return async (keep: (device: Device) => boolean) => {
    // A read started before the sign-out would bring the device back.
    await queryClient.cancelQueries({ queryKey })
    queryClient.setQueryData<Pages>(queryKey, (data) => data && { ...data, pages: data.pages.map((page) => ({ ...page, items: page.items.filter(keep) })) })
    void queryClient.invalidateQueries({ queryKey })
  }
}

export function useSignOutDevice() {
  return useMutation({ mutationFn: (sessionId: string) => authService.signOutDevice(sessionId) })
}

export function useSignOutOtherDevices() {
  return useMutation({ mutationFn: () => authService.signOutOtherDevices() })
}
