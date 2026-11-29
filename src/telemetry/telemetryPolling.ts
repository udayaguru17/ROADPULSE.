export type TelemetryPollScheduler = {
  schedule(callback: () => void, delayMs: number): number
  cancel(handle: number): void
}

export type TelemetryPollingOptions<T> = {
  load: () => Promise<T>
  onSuccess: (value: T) => void
  onError: (error: unknown) => void
  intervalMs: number
  scheduler?: TelemetryPollScheduler
}

const browserScheduler: TelemetryPollScheduler = {
  schedule: (callback, delayMs) => window.setTimeout(callback, delayMs),
  cancel: (handle) => window.clearTimeout(handle),
}

export function startTelemetryPolling<T>({
  load,
  onSuccess,
  onError,
  intervalMs,
  scheduler = browserScheduler,
}: TelemetryPollingOptions<T>): () => void {
  if (!Number.isFinite(intervalMs) || intervalMs < 1_000) {
    throw new RangeError('Telemetry polling interval must be at least one second.')
  }

  let active = true
  let requestInFlight = false
  let timer: number | undefined

  const poll = async () => {
    if (!active || requestInFlight) return
    requestInFlight = true
    try {
      const value = await load()
      if (active) onSuccess(value)
    } catch (error) {
      if (active) onError(error)
    } finally {
      requestInFlight = false
      if (active) timer = scheduler.schedule(() => { void poll() }, intervalMs)
    }
  }

  void poll()
  return () => {
    active = false
    if (timer !== undefined) scheduler.cancel(timer)
  }
}
