import assert from 'node:assert/strict'
import test from 'node:test'
import {
  HistoricalOperationalAnalyticsService,
  type HistoricalOperationalAnalyticsRequest,
} from '../src/analytics/historicalOperationalAnalytics.ts'
import type {
  HistoricalTelemetryItem,
  HistoricalTelemetryPage,
} from '../src/telemetry/telemetryHistory.ts'
import type { NormalizedTelemetryObservation } from '../src/types/telemetry.ts'

const organizationId = 'organization-1'
const range = { fromTimestampMs: 0, toTimestampMs: 3_600_000 }

function item(options: {
  databaseId?: number
  vehicleId?: string
  timestampMs?: number
  speedKph?: number
  latitude?: number
  longitude?: number
  accuracyMeters?: number
  sourceType?: 'simulation' | 'gps' | 'telematics'
  sourceId?: string
  delayed?: boolean
  delayMs?: number
  qualityFlags?: readonly ('heading-unavailable' | 'gps-accuracy-unavailable' | 'route-enrichment-unavailable' | 'delayed' | 'out-of-order' | 'invalid-enrichment' | 'engine-enrichment-unavailable')[]
  speedLimitKph?: number
  tenantId?: string
} = {}): HistoricalTelemetryItem {
  const timestampMs = options.timestampMs ?? 1_000
  const sourceType = options.sourceType ?? 'gps'
  const observation: NormalizedTelemetryObservation = {
    tenantId: options.tenantId ?? organizationId,
    vehicleId: options.vehicleId ?? 'RP-0001',
    eventTimestampMs: timestampMs,
    latitude: options.latitude ?? 0,
    longitude: options.longitude ?? 0,
    speedKph: options.speedKph ?? 40,
    provenance: {
      sourceId: options.sourceId ?? 'provider-1',
      providerName: 'Test provider',
      sourceType,
      providerEventId: `event-${options.databaseId ?? 1}`,
      ingestionTimestampMs: timestampMs + (options.delayMs ?? 1_000),
      gpsAccuracyMeters: options.accuracyMeters,
      qualityFlags: options.qualityFlags ?? [],
      ...(sourceType === 'simulation'
        ? { simulation: { scenarioId: 'test-scenario', seed: 7, tick: 1 } }
        : {}),
    },
    ...(options.speedLimitKph === undefined
      ? {}
      : {
          enrichment: {
            roadSegment: {
              routeId: 'route-observed',
              segmentId: 'segment-observed',
              segmentLengthKm: 1,
              segmentCenter: { latitude: 0, longitude: 0 },
              baselineSpeedKph: 40,
              speedLimitKph: options.speedLimitKph,
            },
          },
        }),
  }
  return {
    databaseId: options.databaseId ?? 1,
    observation,
    delayed: options.delayed ?? false,
    delayMs: options.delayMs ?? 1_000,
  }
}

function page(
  items: readonly HistoricalTelemetryItem[],
  overrides: Partial<HistoricalTelemetryPage> = {},
): HistoricalTelemetryPage {
  return {
    organizationId,
    query: {
      fromTimestampMs: range.fromTimestampMs,
      toTimestampMs: range.toTimestampMs,
    },
    page: 1,
    pageSize: items.length || 10,
    totalCount: items.length,
    hasNextPage: false,
    retrievedCount: items.length,
    validCount: items.length,
    invalidCount: 0,
    delayedCount: items.filter((entry) => entry.delayed).length,
    items,
    issues: [],
    ...overrides,
  }
}

function request(
  pages: readonly HistoricalTelemetryPage[],
  overrides: Partial<HistoricalOperationalAnalyticsRequest> = {},
): HistoricalOperationalAnalyticsRequest {
  return {
    organizationId,
    ...range,
    pages,
    ...overrides,
  }
}

test('reports observed speed and time-bucketed activity without zero-filling gaps', () => {
  const records = [
    item({ databaseId: 1, timestampMs: 60_000, speedKph: 40, sourceType: 'simulation' }),
    item({ databaseId: 2, vehicleId: 'RP-0002', timestampMs: 120_000, speedKph: 60 }),
    item({ databaseId: 3, timestampMs: 1_000_000, speedKph: 80, speedLimitKph: 70 }),
  ]
  const result = new HistoricalOperationalAnalyticsService().analyze(request([
    page(records, { pageSize: 3, totalCount: 3 }),
  ]))

  assert.equal(result.observedFacts.observationCount, 3)
  assert.equal(result.observedFacts.vehicles.length, 2)
  assert.deepEqual(result.observedFacts.vehicles[0], {
    vehicleId: 'RP-0001',
    observationCount: 2,
    firstObservedAtMs: 60_000,
    lastObservedAtMs: 1_000_000,
    meanObservedSpeedKph: 60,
    maximumObservedSpeedKph: 80,
    speedLimitExceedanceCount: 1,
  })
  assert.equal(result.observedFacts.speedLimitExceedances.length, 1)
  assert.equal(result.observedFacts.speedLimitExceedances[0]?.classification, 'observed-comparison')
  assert.equal(result.observedFacts.activityBuckets.length, 2)
  assert.equal(result.observedFacts.activityBuckets[0]?.simulatedObservationCount, 1)
  assert.equal(result.observedFacts.activityBuckets[0]?.realObservationCount, 1)
  assert.equal(result.observedFacts.activityBuckets[1]?.observationCount, 1)
  assert.equal(result.dataQuality.observedGaps.length, 1)
  assert.equal(
    result.dataQuality.observedGaps[0]?.classification,
    'observed-gap-not-proof-of-missing-activity',
  )
})

test('represents an empty result set without inventing vehicle inactivity or activity buckets', () => {
  const result = new HistoricalOperationalAnalyticsService().analyze(request([
    page([], { pageSize: 10, totalCount: 0 }),
  ]))

  assert.equal(result.pagination.complete, true)
  assert.equal(result.observedFacts.observationCount, 0)
  assert.deepEqual(result.observedFacts.vehicles, [])
  assert.deepEqual(result.observedFacts.activityBuckets, [])
  assert.deepEqual(result.heuristicEstimates.speedDeltaEvents, [])
  assert.deepEqual(result.dataQuality.observedGaps, [])
  assert.ok(result.dataQuality.limitations.some(
    (limitation) => limitation.code === 'NO_EXPECTED_SAMPLING_SCHEDULE',
  ))
})

test('derives only short-gap straight-line displacement with adequate GPS accuracy', () => {
  const records = [
    item({ databaseId: 1, timestampMs: 1_000, longitude: 0, latitude: 0, accuracyMeters: 5 }),
    item({ databaseId: 2, timestampMs: 61_000, longitude: 0.001, latitude: 0, accuracyMeters: 8 }),
    item({ databaseId: 3, timestampMs: 121_000, longitude: 0.002, latitude: 0 }),
    item({ databaseId: 4, timestampMs: 600_000, longitude: 0.003, latitude: 0, accuracyMeters: 5 }),
  ]
  const result = new HistoricalOperationalAnalyticsService().analyze(request([
    page(records, { pageSize: 4, totalCount: 4 }),
  ]))
  const distance = result.heuristicEstimates.straightLineDisplacements[0]

  assert.equal(distance?.acceptedSegments, 1)
  assert.equal(distance?.excludedSegments, 2)
  assert.ok(distance?.meters !== null && distance.meters > 100 && distance.meters < 120)
  assert.equal(distance?.classification, 'straight-line-lower-bound-estimate')
  assert.ok(result.dataQuality.limitations.some((limitation) => limitation.code === 'ROUTE_DISTANCE_UNAVAILABLE'))
})

test('identifies speed-delta candidates only for close, same-source, non-delayed samples', () => {
  const records = [
    item({ databaseId: 1, timestampMs: 1_000, speedKph: 100 }),
    item({ databaseId: 2, timestampMs: 2_000, speedKph: 0 }),
    item({ databaseId: 3, timestampMs: 3_000, speedKph: 20 }),
    item({ databaseId: 4, timestampMs: 40_000, speedKph: 100 }),
    item({ databaseId: 5, timestampMs: 41_000, speedKph: 0, delayed: true }),
    item({ databaseId: 6, timestampMs: 42_000, speedKph: 100, sourceId: 'other-provider' }),
  ]
  const result = new HistoricalOperationalAnalyticsService().analyze(request([
    page(records, { pageSize: 6, totalCount: 6 }),
  ]))

  assert.deepEqual(
    result.heuristicEstimates.speedDeltaEvents.map((event) => event.type),
    ['harsh-braking-candidate', 'sudden-acceleration-candidate'],
  )
  assert.ok(result.heuristicEstimates.speedDeltaEvents.every(
    (event) => event.classification === 'heuristic-estimate',
  ))
  assert.ok(result.dataQuality.limitations.some(
    (limitation) => limitation.code === 'DRIVER_EVENT_ESTIMATES_UNCALIBRATED',
  ))
})

test('reports incomplete pagination, sparse data, and stale records as limitations', () => {
  const records = [
    item({ databaseId: 1, timestampMs: 10_000, delayed: true, delayMs: 600_000 }),
    item({ databaseId: 2, timestampMs: 900_000, accuracyMeters: undefined }),
  ]
  const result = new HistoricalOperationalAnalyticsService().analyze(request([
    page(records, {
      page: 1,
      pageSize: 1,
      totalCount: 3,
      retrievedCount: 1,
      validCount: 1,
      delayedCount: 1,
      items: records.slice(0, 1),
    }),
  ]))

  assert.equal(result.pagination.complete, false)
  assert.equal(result.pagination.expectedPageCount, 3)
  assert.equal(result.pagination.recordsRetrieved, 1)
  assert.equal(result.dataQuality.delayedObservationCount, 1)
  assert.equal(result.dataQuality.staleObservationCount, 1)
  assert.ok(result.dataQuality.issues.some((issue) => issue.code === 'MISSING_PAGE'))
  assert.ok(result.dataQuality.limitations.some((limitation) => limitation.code === 'INCOMPLETE_PAGINATION'))
  assert.ok(result.dataQuality.limitations.some(
    (limitation) => limitation.code === 'NO_EXPECTED_SAMPLING_SCHEDULE',
  ))
})

test('excludes foreign organizations and records outside requested vehicle/date filters', () => {
  const validPage = page([
    item({ databaseId: 1, timestampMs: 100_000 }),
    item({ databaseId: 2, timestampMs: 200_000, tenantId: 'organization-2' }),
    item({ databaseId: 3, timestampMs: 2_000_000 }),
    item({ databaseId: 4, vehicleId: 'RP-0002', timestampMs: 100_000 }),
  ], {
    query: {
      fromTimestampMs: 0,
      toTimestampMs: 1_000_000,
      vehicleIds: ['RP-0001'],
    },
    pageSize: 4,
    totalCount: 4,
  })
  const foreignPage = page(
    [item({ databaseId: 5, tenantId: 'organization-2' })],
    { organizationId: 'organization-2' },
  )
  const result = new HistoricalOperationalAnalyticsService().analyze(request(
    [validPage, foreignPage],
    {
      toTimestampMs: 1_000_000,
      vehicleIds: ['RP-0001'],
    },
  ))

  assert.equal(result.observedFacts.observationCount, 1)
  assert.equal(result.observedFacts.vehicles[0]?.vehicleId, 'RP-0001')
  assert.ok(result.dataQuality.issues.some((issue) => issue.code === 'PAGE_ORGANIZATION_MISMATCH'))
  assert.ok(result.dataQuality.issues.some((issue) => issue.code === 'ITEM_ORGANIZATION_MISMATCH'))
  assert.ok(result.dataQuality.issues.some((issue) => issue.code === 'ITEM_OUTSIDE_QUERY'))
})

test('excludes pages fetched for a different date or vehicle query', () => {
  const mismatchedPage = page([item()], {
    query: {
      fromTimestampMs: 0,
      toTimestampMs: 2_000,
      vehicleIds: ['RP-0001'],
    },
  })
  const result = new HistoricalOperationalAnalyticsService().analyze(request(
    [mismatchedPage],
    { vehicleIds: ['RP-0002'] },
  ))

  assert.equal(result.observedFacts.observationCount, 0)
  assert.equal(result.pagination.complete, false)
  assert.ok(result.dataQuality.issues.some((issue) => issue.code === 'PAGE_QUERY_MISMATCH'))
})

test('deduplicates overlapping pages and never claims missing samples mean inactivity', () => {
  const observed = item({ databaseId: 1, timestampMs: 50_000 })
  const first = page([observed], {
    page: 1,
    pageSize: 1,
    totalCount: 2,
    hasNextPage: true,
  })
  const second = page([observed], {
    page: 2,
    pageSize: 1,
    totalCount: 2,
  })
  const result = new HistoricalOperationalAnalyticsService().analyze(request([first, second]))

  assert.equal(result.pagination.complete, true)
  assert.equal(result.observedFacts.observationCount, 1)
  assert.ok(result.dataQuality.issues.some((issue) => issue.code === 'DUPLICATE_ITEM'))
  assert.ok(result.dataQuality.limitations.some(
    (limitation) => limitation.code === 'NO_EXPECTED_SAMPLING_SCHEDULE',
  ))
  assert.equal(
    result.dataQuality.observedGaps.some(
      (gap) => gap.classification !== 'observed-gap-not-proof-of-missing-activity',
    ),
    false,
  )
})

test('does not derive distance or behavior candidates from sparse or incomplete samples', () => {
  const records = [
    item({ databaseId: 1, timestampMs: 1_000, speedKph: 10 }),
    item({ databaseId: 2, timestampMs: 400_000, speedKph: 250 }),
  ]
  const result = new HistoricalOperationalAnalyticsService().analyze(request([
    page(records, { pageSize: 2, totalCount: 2 }),
  ]))

  assert.equal(result.heuristicEstimates.straightLineDisplacements[0]?.meters, null)
  assert.equal(result.heuristicEstimates.speedDeltaEvents.length, 0)
  assert.equal(result.observedFacts.speedLimitExceedances.length, 0)
  assert.ok(result.dataQuality.limitations.some((limitation) => limitation.code === 'SPEED_LIMITS_UNAVAILABLE'))
  assert.ok(result.dataQuality.limitations.some((limitation) => limitation.code === 'SPARSE_TELEMETRY'))
})

test('rejects invalid query ranges and invalid analytics thresholds', () => {
  const service = new HistoricalOperationalAnalyticsService()
  assert.throws(() => service.analyze(request([], { fromTimestampMs: 100, toTimestampMs: 0 })), RangeError)
  assert.throws(() => service.analyze(request([], { config: { bucketDurationMs: 0 } })), RangeError)
})
