import type { HistoricalTelemetryQuery } from '../telemetry/telemetryHistory.ts'

export type HistoricalAnalyticsVehicleFilter = {
  externalId: string
  fleetId: string
}

export function parseHistoricalDateRange(
  fromDate: string,
  toDate: string,
): { fromTimestampMs: number; toTimestampMs: number } {
  const fromTimestampMs = parseUtcDate(fromDate, false)
  const toTimestampMs = parseUtcDate(toDate, true)
  if (toTimestampMs < fromTimestampMs) {
    throw new RangeError('The end date must be on or after the start date.')
  }
  return { fromTimestampMs, toTimestampMs }
}

export function resolveHistoricalVehicleIds(
  vehicles: readonly HistoricalAnalyticsVehicleFilter[],
  fleetId: string,
  vehicleId: string,
): readonly string[] | undefined {
  if (vehicleId) {
    const vehicle = vehicles.find((candidate) =>
      candidate.externalId === vehicleId &&
      (!fleetId || candidate.fleetId === fleetId),
    )
    return vehicle ? [vehicle.externalId] : []
  }
  if (!fleetId) return undefined
  return vehicles
    .filter((vehicle) => vehicle.fleetId === fleetId)
    .map((vehicle) => vehicle.externalId)
}

export function createHistoricalAnalyticsQuery(
  organizationId: string,
  fromDate: string,
  toDate: string,
  vehicles: readonly HistoricalAnalyticsVehicleFilter[],
  fleetId: string,
  vehicleId: string,
  page: number,
  pageSize: number,
): HistoricalTelemetryQuery {
  const range = parseHistoricalDateRange(fromDate, toDate)
  const vehicleIds = resolveHistoricalVehicleIds(vehicles, fleetId, vehicleId)
  return {
    organizationId,
    ...range,
    ...(vehicleIds === undefined ? {} : { vehicleIds }),
    page,
    pageSize,
  }
}

function parseUtcDate(value: string, endOfDay: boolean): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new RangeError('Select a valid start and end date.')
  }
  const timestamp = Date.parse(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`)
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== value) {
    throw new RangeError('Select a valid start and end date.')
  }
  return timestamp
}
