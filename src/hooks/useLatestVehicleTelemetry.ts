import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  createSupabaseLatestVehicleTelemetryService,
} from '../telemetry/supabaseLatestVehicleTelemetry.ts'
import type {
  LatestVehicleTelemetryFeed,
  LatestVehicleTelemetryResult,
} from '../telemetry/latestVehicleTelemetry.ts'
import { startTelemetryPolling } from '../telemetry/telemetryPolling.ts'

export const LIVE_TELEMETRY_POLL_INTERVAL_MS = 30_000

export type LiveTelemetryState = {
  organizationId: string
  feed: LatestVehicleTelemetryFeed
  status: 'loading' | 'ready' | 'error'
  data: LatestVehicleTelemetryResult | null
  lastSuccessfulUpdateAt: number | null
  error?: string
}

const emptyState = (
  organizationId: string,
  feed: LatestVehicleTelemetryFeed,
): LiveTelemetryState => ({
  organizationId,
  feed,
  status: 'loading',
  data: null,
  lastSuccessfulUpdateAt: null,
})

export function useLatestVehicleTelemetry(
  organizationId: string,
  enabled: boolean,
  feed: LatestVehicleTelemetryFeed = 'real',
) {
  const service = useMemo(() => createSupabaseLatestVehicleTelemetryService(undefined, feed), [feed])
  const [state, setState] = useState<LiveTelemetryState>(() => emptyState(organizationId, feed))
  const [retryToken, setRetryToken] = useState(0)

  useEffect(() => {
    if (!enabled) return
    return startTelemetryPolling({
      load: () => service.loadLatest(organizationId),
      onSuccess: (data) => setState({
        organizationId,
        feed,
        status: 'ready',
        data,
        lastSuccessfulUpdateAt: Date.now(),
      }),
      onError: () => setState((current) => ({
        ...(
          current.organizationId === organizationId && current.feed === feed
            ? current
            : emptyState(organizationId, feed)
        ),
        feed,
        status: 'error',
        error: 'Telemetry could not be refreshed. Check your connection and retry.',
      })),
      intervalMs: LIVE_TELEMETRY_POLL_INTERVAL_MS,
    })
  }, [enabled, feed, organizationId, retryToken, service])

  const retry = useCallback(() => setRetryToken((current) => current + 1), [])
  const visibleState = state.organizationId === organizationId && state.feed === feed
    ? state
    : emptyState(organizationId, feed)
  return { ...visibleState, retry }
}
