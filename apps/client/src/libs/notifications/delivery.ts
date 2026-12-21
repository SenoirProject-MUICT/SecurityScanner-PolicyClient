/**
 * How "something changed" reaches the client. Version 1 polls, so there is nothing to subscribe
 * to: the queries refetch on their own timer and on window focus. A realtime delivery later
 * subscribes to the notifications table for this user and calls onSignal on each change; only this
 * file changes then.
 */
export type NotificationsDelivery = {
  subscribe(userId: string, onSignal: () => void): () => void
}

export const pollingDelivery: NotificationsDelivery = {
  subscribe: () => () => undefined,
}

export const notificationsDelivery: NotificationsDelivery = pollingDelivery
