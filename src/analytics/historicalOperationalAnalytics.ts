import { DEFAULT_BEHAVIOR_THRESHOLDS } from '../engine/behaviorDetection.ts'
import { distanceBetweenMeters } from '../engine/geofencing.ts'
import type { TelemetryQualityFlag, TelemetrySourceType } from '../types/telemetry.ts'
import type {
  HistoricalTelemetryItem,
  HistoricalTelemetryIssue,
  HistoricalTelemetryPage,
} from '../telemetry/telemetryHistory.ts'

export const DEFAULT_HISTORICAL_OPERATIONAL_ANALYTICS_CONFIG = {
  bucketDurationMs: 15 * 60_000,
  dataGapThresholdMs: 5 * 60_000,
  staleDelayThresholdMs: 5 * 60_000,
  maximumDistanceGapMs: 2 * 60_000,
  maximumDistanceAccuracyMeters: 25,
  maximumAccelerationGapMs: 30_000,
} as const

export type HistoricalOperationalAnalyticsConfig = {
  bucketDurationMs: number
  dataGapThresholdMs: number
  staleDelayThresholdMs: number
  maximumDistanceGapMs: number
  maximumDistanceAccuracyMeters: number
  maximumAccelerationGapMs: number
}

export type HistoricalOperationalAnalyticsRequest = {
  organizationId: string
  fromTimestampMs: number
  toTimestampMs: number
  vehicleIds?: readonly string[]
  pages: readonly HistoricalTelemetryPage[]
  config?: Partial<HistoricalOperationalAnalyticsConfig>
}

export type HistoricalVehicleActivity = {
  vehicleId: string
  observationCount: number
  firstObservedAtMs: number
  lastObservedAtMs: number
  meanObservedSpeedKph: number
  maximumObservedSpeedKph: number
  speedLimitExceedanceCount: number
}

export type HistoricalActivityBucket = {
  startAtMs: number
  endAtMs: number
  observationCount: number
  vehiclesObserved: number
  simulatedObservationCount: number
  realObservationCount: number
  meanObservedSpeedKph: number
  maximumObservedSpeedKph: number
}

export type HistoricalSpeedLimitExceedance = {
  vehicleId: string
  databaseId: number
  observedAtMs: number
  observedSpeedKph: number
  recordedSpeedLimitKph: number
  excessSpeedKph: number
  classification: 'observed-comparison'
}

export type HistoricalStraightLineDisplacement = {
  vehicleId: string
  meters: number | null
  acceptedSegments: number
  excludedSegments: number
  classification: 'straight-line-lower-bound-estimate'
}

export type HistoricalSpeedDeltaEstimate = {
  vehicleId: string
  fromDatabaseId: number
  toDatabaseId: number
  timestampMs: number
  estimatedAccelerationMps2: number
  thresholdMps2: number
  classification: 'heuristic-estimate'
  type: 'harsh-braking-candidate' | 'sudden-acceleration-candidate'
}

export type HistoricalObservationGap = {
  vehicleId: string
  afterAtMs: number
  beforeAtMs: number
  durationMs: number
  classification: 'observed-gap-not-proof-of-missing-activity'
}

export type HistoricalAnalyticsIssue = HistoricalTelemetryIssue | {
  page?: number
  code:
    | 'PAGE_ORGANIZATION_MISMATCH'
    | 'PAGE_METADATA_MISMATCH'
    | 'PAGE_QUERY_MISMATCH'
    | 'DUPLICATE_PAGE'
    | 'MISSING_PAGE'
    | 'INCOMPLETE_PAGE'
    | 'INVALID_ITEM'
    | 'ITEM_ORGANIZATION_MISMATCH'
    | 'ITEM_OUTSIDE_QUERY'
    | 'DUPLICATE_ITEM'
    recordId?: number
  severity: 'warning' | 'error'
  message: string
}

export type HistoricalAnalyticsLimitation = {
  code:
    | 'INCOMPLETE_PAGINATION'
    | 'NO_EXPECTED_SAMPLING_SCHEDULE'
    | 'ROUTE_DISTANCE_UNAVAILABLE'
    | 'DISTANCE_COVERAGE_LIMITED'
    | 'DRIVER_EVENT_ESTIMATES_UNCALIBRATED'
    | 'SPEED_LIMITS_UNAVAILABLE'
    | 'SPARSE_TELEMETRY'
    | 'NO_ROAD_CONDITION_FEED'
  message: string
}

export type HistoricalOperationalAnalytics = {
  organizationId: string
  range: {
    fromTimestampMs: number
    toTimestampMs: number
  }
  pagination: {
    pageCountReceived: number
    expectedPageCount: number | null
    totalRecords: number
    recordsRetrieved: number
    complete: boolean
  }
  observedFacts: {
    observationCount: number
    vehicles: readonly HistoricalVehicleActivity[]
    activityBuckets: readonly HistoricalActivityBucket[]
    speedLimitExceedances: readonly HistoricalSpeedLimitExceedance[]
  }
  heuristicEstimates: {
    straightLineDisplacements: readonly HistoricalStraightLineDisplacement[]
    speedDeltaEvents: readonly HistoricalSpeedDeltaEstimate[]
  }
  dataQuality: {
    invalidObservationCount: number
    delayedObservationCount: number
    staleObservationCount: number
    qualityFlagCounts: Partial<Record<TelemetryQualityFlag, number>>
    observedGaps: readonly HistoricalObservationGap[]
    limitations: readonly HistoricalAnalyticsLimitation[]
    issues: readonly HistoricalAnalyticsIssue[]
  }
}

type ValidatedRequest = {
  organizationId: string
  fromTimestampMs: number
  toTimestampMs: number
  vehicleIds?: readonly string[]
  config: HistoricalOperationalAnalyticsConfig
}

type ScopedObservation = {
  item: HistoricalTelemetryItem
  sourceType: TelemetrySourceType
  speedLimitKph?: number
}

export class HistoricalOperationalAnalyticsService {
  analyze(request: HistoricalOperationalAnalyticsRequest): HistoricalOperationalAnalytics {
    const query = validateRequest(request)
    const issues: HistoricalAnalyticsIssue[] = []
    const compatiblePages = selectCompatiblePages(request.pages, query, issues)
    const pagination = inspectPagination(compatiblePages, query.organizationId, issues)
    for (const page of compatiblePages) issues.push(...page.issues)
    const items = collectItems(compatiblePages, query, issues)
    const grouped = groupByVehicle(items)
    const vehicles = [...grouped.entries()]
      .map(([vehicleId, observations]) => summarizeVehicle(vehicleId, observations))
      .sort((left, right) => left.vehicleId.localeCompare(right.vehicleId))
    const activityBuckets = summarizeBuckets(items, query)
    const speedLimitExceedances = items.flatMap((entry) => {
      if (entry.speedLimitKph === undefined || entry.item.observation.speedKph <= entry.speedLimitKph) {
        return []
      }
      return [{
        vehicleId: entry.item.observation.vehicleId,
        databaseId: entry.item.databaseId,
        observedAtMs: entry.item.observation.eventTimestampMs,
        observedSpeedKph: entry.item.observation.speedKph,
        recordedSpeedLimitKph: entry.speedLimitKph,
        excessSpeedKph: entry.item.observation.speedKph - entry.speedLimitKph,
        classification: 'observed-comparison' as const,
      }]
    })
    const speedDeltaEvents = deriveSpeedDeltaEvents(grouped, query.config)
    const straightLineDisplacements = [...grouped.entries()]
      .map(([vehicleId, observations]) => deriveDisplacement(vehicleId, observations, query.config))
      .sort((left, right) => left.vehicleId.localeCompare(right.vehicleId))
    const observedGaps = [...grouped.entries()]
      .flatMap(([vehicleId, observations]) => findObservedGaps(vehicleId, observations, query.config))
      .sort((left, right) => left.afterAtMs - right.afterAtMs || left.vehicleId.localeCompare(right.vehicleId))

    const invalidObservationCount = countReportedInvalidObservations(
      compatiblePages,
      query.organizationId,
    ) +
      issues.filter((issue) =>
        issue.code === 'INVALID_ITEM' ||
          issue.code === 'ITEM_ORGANIZATION_MISMATCH',
      ).length
    const delayedObservationCount = items.filter(({ item }) => isDelayed(item)).length
    const staleObservationCount = items.filter(({ item }) =>
      isDelayed(item) ||
      (item.observation.provenance.sourceType !== 'simulation' &&
        item.delayMs > query.config.staleDelayThresholdMs),
    ).length
    const limitations = collectLimitations(
      pagination.complete,
      items,
      observedGaps,
      straightLineDisplacements,
      query.config,
    )
    const qualityFlagCounts: Partial<Record<TelemetryQualityFlag, number>> = {}
    for (const { item } of items) {
      for (const flag of item.observation.provenance.qualityFlags) {
          qualityFlagCounts[flag] = (qualityFlagCounts[flag] ?? 0) + 1
      }
    }

    return {
      organizationId: query.organizationId,
      range: {
        fromTimestampMs: query.fromTimestampMs,
        toTimestampMs: query.toTimestampMs,
      },
      pagination,
      observedFacts: {
        observationCount: items.length,
        vehicles,
        activityBuckets,
        speedLimitExceedances,
      },
      heuristicEstimates: {
        straightLineDisplacements,
        speedDeltaEvents,
      },
      dataQuality: {
        invalidObservationCount,
        delayedObservationCount,
        staleObservationCount,
        qualityFlagCounts,
        observedGaps,
        limitations,
        issues,
      },
    }
  }
}

function selectCompatiblePages(
  pages: readonly HistoricalTelemetryPage[],
  query: ValidatedRequest,
  issues: HistoricalAnalyticsIssue[],
): HistoricalTelemetryPage[] {
  const compatible: HistoricalTelemetryPage[] = []
  const seenPageNumbers = new Set<number>()
  for (const page of pages) {
    if (page.organizationId !== query.organizationId) {
      issues.push({
        page: page.page,
        code: 'PAGE_ORGANIZATION_MISMATCH',
        severity: 'error',
        message: 'A historical page belongs to a different organization and was excluded.',
      })
      continue
    }
    if (!page.query || !pageMatchesQuery(page, query)) {
      issues.push({
        page: page.page,
        code: 'PAGE_QUERY_MISMATCH',
        severity: 'error',
        message: 'A historical page was fetched for a different date or vehicle filter and was excluded.',
      })
      continue
    }
    if (
      !Number.isSafeInteger(page.page) || page.page < 1 ||
      !Number.isSafeInteger(page.pageSize) || page.pageSize < 1 ||
      !Number.isSafeInteger(page.totalCount) || page.totalCount < 0 ||
      !Number.isSafeInteger(page.retrievedCount) || page.retrievedCount < 0 ||
      !Number.isSafeInteger(page.validCount) || page.validCount < 0 ||
      !Number.isSafeInteger(page.invalidCount) || page.invalidCount < 0 ||
      page.validCount !== page.items.length ||
      page.retrievedCount !== page.validCount + page.invalidCount
    ) {
      issues.push({
        page: page.page,
        code: 'PAGE_METADATA_MISMATCH',
        severity: 'error',
        message: 'A historical page has inconsistent pagination or record counts and was excluded.',
      })
      continue
    }
    if (Number.isSafeInteger(page.page) && page.page >= 1 && seenPageNumbers.has(page.page)) {
      issues.push({
        page: page.page,
        code: 'DUPLICATE_PAGE',
        severity: 'warning',
        message: 'A duplicate page number was excluded from historical analytics.',
      })
      continue
    }
    if (Number.isSafeInteger(page.page) && page.page >= 1) seenPageNumbers.add(page.page)
    compatible.push(page)
  }
  return compatible
}

function pageMatchesQuery(
  page: HistoricalTelemetryPage,
  query: ValidatedRequest,
): boolean {
  if (
    page.query.fromTimestampMs !== query.fromTimestampMs ||
    page.query.toTimestampMs !== query.toTimestampMs
  ) {
    return false
  }
  const pageVehicleIds = page.query.vehicleIds
  if (pageVehicleIds === undefined || query.vehicleIds === undefined) {
    return pageVehicleIds === query.vehicleIds
  }
  const pageVehicles = [...new Set(pageVehicleIds)].sort()
  const requestedVehicles = [...new Set(query.vehicleIds)].sort()
  return pageVehicles.length === requestedVehicles.length &&
    pageVehicles.every((vehicleId, index) => vehicleId === requestedVehicles[index])
}

function validateRequest(request: HistoricalOperationalAnalyticsRequest): ValidatedRequest {
  const organizationId = request.organizationId.trim()
  if (!organizationId) throw new RangeError('Historical analytics requires an organization ID.')
  if (
    !isValidTimestamp(request.fromTimestampMs) ||
    !isValidTimestamp(request.toTimestampMs) ||
    request.toTimestampMs < request.fromTimestampMs
  ) {
    throw new RangeError('Historical analytics requires a valid non-negative date range.')
  }
  const vehicleIds = request.vehicleIds?.map((vehicleId) => vehicleId.trim())
  if (vehicleIds?.some((vehicleId) => !vehicleId)) {
    throw new RangeError('Historical analytics vehicle IDs must not be empty.')
  }
  const config = {
    ...DEFAULT_HISTORICAL_OPERATIONAL_ANALYTICS_CONFIG,
    ...request.config,
  }
  if (
    !Number.isSafeInteger(config.bucketDurationMs) || config.bucketDurationMs <= 0 ||
    !Number.isFinite(config.dataGapThresholdMs) || config.dataGapThresholdMs <= 0 ||
    !Number.isFinite(config.staleDelayThresholdMs) || config.staleDelayThresholdMs < 0 ||
    !Number.isFinite(config.maximumDistanceGapMs) || config.maximumDistanceGapMs <= 0 ||
    !Number.isFinite(config.maximumDistanceAccuracyMeters) || config.maximumDistanceAccuracyMeters <= 0 ||
    !Number.isFinite(config.maximumAccelerationGapMs) || config.maximumAccelerationGapMs <= 0
  ) {
    throw new RangeError('Historical analytics configuration contains an invalid threshold.')
  }
  return {
    organizationId,
    fromTimestampMs: request.fromTimestampMs,
    toTimestampMs: request.toTimestampMs,
    vehicleIds: vehicleIds === undefined ? undefined : [...new Set(vehicleIds)],
    config,
  }
}

function inspectPagination(
  pages: readonly HistoricalTelemetryPage[],
  organizationId: string,
  issues: HistoricalAnalyticsIssue[],
): HistoricalOperationalAnalytics['pagination'] {
  const scopedPages = pages.filter((page) => {
    if (page.organizationId === organizationId) return true
    issues.push({
      page: page.page,
      code: 'PAGE_ORGANIZATION_MISMATCH',
      severity: 'error',
      message: 'A historical page belongs to a different organization and was excluded.',
    })
    return false
  })
  const uniquePages = new Map<number, HistoricalTelemetryPage>()
  for (const page of scopedPages) {
    if (!Number.isSafeInteger(page.page) || page.page < 1 ||
      !Number.isSafeInteger(page.pageSize) || page.pageSize < 1 ||
      !Number.isSafeInteger(page.totalCount) || page.totalCount < 0 ||
      !Number.isSafeInteger(page.retrievedCount) || page.retrievedCount < 0
    ) {
      issues.push({
        page: page.page,
        code: 'PAGE_METADATA_MISMATCH',
        severity: 'error',
        message: 'Historical page metadata is invalid.',
      })
      continue
    }
    if (uniquePages.has(page.page)) {
      issues.push({
        page: page.page,
        code: 'DUPLICATE_PAGE',
        severity: 'warning',
        message: 'Duplicate page number was ignored for completeness checks.',
      })
      continue
    }
    uniquePages.set(page.page, page)
  }

  const validPages = [...uniquePages.values()]
  if (validPages.length === 0) {
    issues.push({
      code: 'MISSING_PAGE',
      severity: 'warning',
      message: 'No historical pages were supplied; completeness cannot be established.',
    })
    return {
      pageCountReceived: 0,
      expectedPageCount: null,
      totalRecords: 0,
      recordsRetrieved: 0,
      complete: false,
    }
  }

  const first = validPages[0]
  let metadataMatches = true
  for (const page of validPages.slice(1)) {
    if (page.pageSize !== first.pageSize || page.totalCount !== first.totalCount) {
      metadataMatches = false
      issues.push({
        page: page.page,
        code: 'PAGE_METADATA_MISMATCH',
        severity: 'error',
        message: 'Pages from different historical queries cannot be combined.',
      })
    }
  }

  const expectedPageCount = Math.max(1, Math.ceil(first.totalCount / first.pageSize))
  let complete = metadataMatches && validPages.length === expectedPageCount
  let recordsRetrieved = 0
  for (let pageNumber = 1; pageNumber <= expectedPageCount; pageNumber += 1) {
    const page = uniquePages.get(pageNumber)
    if (!page) {
      complete = false
      issues.push({
        page: pageNumber,
        code: 'MISSING_PAGE',
        severity: 'warning',
        message: 'A page required to cover the selected historical query was not supplied.',
      })
      continue
    }
    const expectedRows = first.totalCount === 0
      ? 0
      : Math.min(first.pageSize, first.totalCount - (pageNumber - 1) * first.pageSize)
    recordsRetrieved += page.retrievedCount
    if (page.retrievedCount !== expectedRows) {
      complete = false
      issues.push({
        page: pageNumber,
        code: 'INCOMPLETE_PAGE',
        severity: 'warning',
        message: `Page returned ${page.retrievedCount} of ${expectedRows} expected records.`,
      })
    }
  }
  if (!complete) {
    issues.push({
      code: 'MISSING_PAGE',
      severity: 'warning',
      message: 'Historical analytics may be partial because the complete page set was not supplied.',
    })
  }
  return {
    pageCountReceived: validPages.length,
    expectedPageCount,
    totalRecords: first.totalCount,
    recordsRetrieved,
    complete,
  }
}

function collectItems(
  pages: readonly HistoricalTelemetryPage[],
  query: ValidatedRequest,
  issues: HistoricalAnalyticsIssue[],
): ScopedObservation[] {
  const vehicleIds = query.vehicleIds === undefined ? undefined : new Set(query.vehicleIds)
  const seenDatabaseIds = new Set<number>()
  const result: ScopedObservation[] = []
  for (const page of pages) {
    if (page.organizationId !== query.organizationId) continue
    for (const item of page.items) {
      const observation = item.observation
      if (
        observation.tenantId !== query.organizationId ||
        !observation.vehicleId.trim()
      ) {
        issues.push({
          recordId: item.databaseId,
          code: 'ITEM_ORGANIZATION_MISMATCH',
          severity: 'error',
          message: 'Observation organization or vehicle identity does not match the query.',
        })
        continue
      }
      if (
        !Number.isSafeInteger(item.databaseId) ||
        item.databaseId <= 0 ||
        !Number.isFinite(observation.eventTimestampMs) ||
        observation.eventTimestampMs < query.fromTimestampMs ||
        observation.eventTimestampMs > query.toTimestampMs ||
        !Number.isFinite(observation.latitude) ||
        observation.latitude < -90 ||
        observation.latitude > 90 ||
        !Number.isFinite(observation.longitude) ||
        observation.longitude < -180 ||
        observation.longitude > 180 ||
        !Number.isFinite(observation.speedKph) ||
        observation.speedKph < 0 ||
        observation.speedKph > 300 ||
        !Number.isFinite(item.delayMs) ||
        !Number.isFinite(observation.provenance.ingestionTimestampMs) ||
        !observation.provenance.sourceId.trim() ||
        !['simulation', 'gps', 'telematics'].includes(observation.provenance.sourceType) ||
        !Array.isArray(observation.provenance.qualityFlags)
      ) {
        issues.push({
          recordId: item.databaseId,
          code: 'INVALID_ITEM',
          severity: 'error',
          message: 'Observation contains invalid coordinates, speed, time, identity, or delay metadata.',
        })
        continue
      }
      if (
        (vehicleIds !== undefined && !vehicleIds.has(observation.vehicleId))
      ) {
        issues.push({
          recordId: item.databaseId,
          code: 'ITEM_OUTSIDE_QUERY',
          severity: 'warning',
          message: 'Observation does not match the requested vehicle filter.',
        })
        continue
      }
      if (seenDatabaseIds.has(item.databaseId)) {
        issues.push({
          recordId: item.databaseId,
          code: 'DUPLICATE_ITEM',
          severity: 'warning',
          message: 'The same database observation appeared on multiple pages and was counted once.',
        })
        continue
      }
      seenDatabaseIds.add(item.databaseId)

      const speedLimitKph = readSpeedLimit(observation.enrichment?.roadSegment?.speedLimitKph)
      result.push({
        item,
        sourceType: observation.provenance.sourceType,
        speedLimitKph,
      })
    }
  }
  return result.sort((left, right) =>
    left.item.observation.eventTimestampMs - right.item.observation.eventTimestampMs ||
    left.item.observation.vehicleId.localeCompare(right.item.observation.vehicleId) ||
    left.item.databaseId - right.item.databaseId,
  )
}

function summarizeVehicle(
  vehicleId: string,
  observations: readonly ScopedObservation[],
): HistoricalVehicleActivity {
  const speeds = observations.map(({ item }) => item.observation.speedKph)
  return {
    vehicleId,
    observationCount: observations.length,
    firstObservedAtMs: observations[0].item.observation.eventTimestampMs,
    lastObservedAtMs: observations[observations.length - 1].item.observation.eventTimestampMs,
    meanObservedSpeedKph: mean(speeds),
    maximumObservedSpeedKph: Math.max(...speeds),
    speedLimitExceedanceCount: observations.filter(({ item, speedLimitKph }) =>
      speedLimitKph !== undefined && item.observation.speedKph > speedLimitKph,
    ).length,
  }
}

function summarizeBuckets(
  observations: readonly ScopedObservation[],
  query: ValidatedRequest,
): HistoricalActivityBucket[] {
  const buckets = new Map<number, ScopedObservation[]>()
  for (const entry of observations) {
    const relativeTime = entry.item.observation.eventTimestampMs - query.fromTimestampMs
    const startAtMs = query.fromTimestampMs +
      Math.floor(relativeTime / query.config.bucketDurationMs) * query.config.bucketDurationMs
    const group = buckets.get(startAtMs) ?? []
    group.push(entry)
    buckets.set(startAtMs, group)
  }
  return [...buckets.entries()]
    .map(([startAtMs, group]) => {
      const speeds = group.map(({ item }) => item.observation.speedKph)
      return {
        startAtMs,
        endAtMs: Math.min(startAtMs + query.config.bucketDurationMs, query.toTimestampMs),
        observationCount: group.length,
        vehiclesObserved: new Set(group.map(({ item }) => item.observation.vehicleId)).size,
        simulatedObservationCount: group.filter(({ sourceType }) => sourceType === 'simulation').length,
        realObservationCount: group.filter(({ sourceType }) => sourceType !== 'simulation').length,
        meanObservedSpeedKph: mean(speeds),
        maximumObservedSpeedKph: Math.max(...speeds),
      }
    })
    .sort((left, right) => left.startAtMs - right.startAtMs)
}

function deriveDisplacement(
  vehicleId: string,
  observations: readonly ScopedObservation[],
  config: HistoricalOperationalAnalyticsConfig,
): HistoricalStraightLineDisplacement {
  let meters = 0
  let acceptedSegments = 0
  let excludedSegments = 0
  for (let index = 1; index < observations.length; index += 1) {
    const previous = observations[index - 1]
    const current = observations[index]
    const gapMs = current.item.observation.eventTimestampMs - previous.item.observation.eventTimestampMs
    const accurate =
      isUsableGpsAccuracy(previous.item, config.maximumDistanceAccuracyMeters) &&
      isUsableGpsAccuracy(current.item, config.maximumDistanceAccuracyMeters)
    const sameSource =
      previous.item.observation.provenance.sourceId === current.item.observation.provenance.sourceId &&
      previous.sourceType === current.sourceType
    if (
      gapMs <= 0 ||
      gapMs > config.maximumDistanceGapMs ||
      !accurate ||
      !sameSource ||
      isDelayed(previous.item) ||
      isDelayed(current.item)
    ) {
      excludedSegments += 1
      continue
    }
    meters += distanceBetweenMeters(
      {
        latitude: previous.item.observation.latitude,
        longitude: previous.item.observation.longitude,
      },
      {
        latitude: current.item.observation.latitude,
        longitude: current.item.observation.longitude,
      },
    )
    acceptedSegments += 1
  }
  return {
    vehicleId,
    meters: acceptedSegments > 0 ? meters : null,
    acceptedSegments,
    excludedSegments,
    classification: 'straight-line-lower-bound-estimate',
  }
}

function deriveSpeedDeltaEvents(
  groups: ReadonlyMap<string, readonly ScopedObservation[]>,
  config: HistoricalOperationalAnalyticsConfig,
): HistoricalSpeedDeltaEstimate[] {
  const events: HistoricalSpeedDeltaEstimate[] = []
  for (const [vehicleId, observations] of groups) {
    for (let index = 1; index < observations.length; index += 1) {
      const previous = observations[index - 1]
      const current = observations[index]
      const elapsedMs = current.item.observation.eventTimestampMs - previous.item.observation.eventTimestampMs
      if (
        elapsedMs <= 0 ||
        elapsedMs > config.maximumAccelerationGapMs ||
        isDelayed(previous.item) ||
        isDelayed(current.item) ||
        previous.item.observation.provenance.sourceId !== current.item.observation.provenance.sourceId ||
        previous.sourceType !== current.sourceType
      ) {
        continue
      }
      const accelerationMps2 =
        ((current.item.observation.speedKph - previous.item.observation.speedKph) / 3.6) /
        (elapsedMs / 1000)
      if (accelerationMps2 <= DEFAULT_BEHAVIOR_THRESHOLDS.harshBrakingMps2) {
        events.push({
          vehicleId,
          fromDatabaseId: previous.item.databaseId,
          toDatabaseId: current.item.databaseId,
          timestampMs: current.item.observation.eventTimestampMs,
          estimatedAccelerationMps2: accelerationMps2,
          thresholdMps2: DEFAULT_BEHAVIOR_THRESHOLDS.harshBrakingMps2,
          classification: 'heuristic-estimate',
          type: 'harsh-braking-candidate',
        })
      } else if (accelerationMps2 >= DEFAULT_BEHAVIOR_THRESHOLDS.suddenAccelerationMps2) {
        events.push({
          vehicleId,
          fromDatabaseId: previous.item.databaseId,
          toDatabaseId: current.item.databaseId,
          timestampMs: current.item.observation.eventTimestampMs,
          estimatedAccelerationMps2: accelerationMps2,
          thresholdMps2: DEFAULT_BEHAVIOR_THRESHOLDS.suddenAccelerationMps2,
          classification: 'heuristic-estimate',
          type: 'sudden-acceleration-candidate',
        })
      }
    }
  }
  return events.sort((left, right) =>
    left.timestampMs - right.timestampMs ||
    left.vehicleId.localeCompare(right.vehicleId),
  )
}

function findObservedGaps(
  vehicleId: string,
  observations: readonly ScopedObservation[],
  config: HistoricalOperationalAnalyticsConfig,
): HistoricalObservationGap[] {
  const gaps: HistoricalObservationGap[] = []
  for (let index = 1; index < observations.length; index += 1) {
    const afterAtMs = observations[index - 1].item.observation.eventTimestampMs
    const beforeAtMs = observations[index].item.observation.eventTimestampMs
    const durationMs = beforeAtMs - afterAtMs
    if (durationMs > config.dataGapThresholdMs) {
      gaps.push({
        vehicleId,
        afterAtMs,
        beforeAtMs,
        durationMs,
        classification: 'observed-gap-not-proof-of-missing-activity',
      })
    }
  }
  return gaps
}

function collectLimitations(
  paginationComplete: boolean,
  observations: readonly ScopedObservation[],
  gaps: readonly HistoricalObservationGap[],
  distances: readonly HistoricalStraightLineDisplacement[],
  config: HistoricalOperationalAnalyticsConfig,
): HistoricalAnalyticsLimitation[] {
  const limitations: HistoricalAnalyticsLimitation[] = [
    {
      code: 'NO_EXPECTED_SAMPLING_SCHEDULE',
      message: 'No provider sampling schedule is stored, so observations cannot establish inactivity or an exact count of missing readings.',
    },
    {
      code: 'ROUTE_DISTANCE_UNAVAILABLE',
      message: 'No map-matched route is stored; straight-line displacement is a lower-bound estimate, not traveled road distance.',
    },
    {
      code: 'DRIVER_EVENT_ESTIMATES_UNCALIBRATED',
      message: 'Speed-delta braking and acceleration candidates are heuristic estimates using existing thresholds, not validated driver events.',
    },
    {
      code: 'NO_ROAD_CONDITION_FEED',
      message: 'Historical telemetry contains no verified road-condition feed; no road-clear or hazard-free conclusion is produced.',
    },
  ]
  if (!paginationComplete) {
    limitations.push({
      code: 'INCOMPLETE_PAGINATION',
      message: 'The supplied pages do not cover the complete matching database result set.',
    })
  }
  if (!observations.some(({ speedLimitKph }) => speedLimitKph !== undefined)) {
    limitations.push({
      code: 'SPEED_LIMITS_UNAVAILABLE',
      message: 'No observations include a recorded speed limit, so speeding comparisons cannot be derived.',
    })
  }
  if (distances.some((distance) => distance.excludedSegments > 0) ||
    (observations.length > 1 && distances.every((distance) => distance.acceptedSegments === 0))
  ) {
    limitations.push({
      code: 'DISTANCE_COVERAGE_LIMITED',
      message: `Displacement excludes pairs without accurate GPS fixes, a common source, or a gap no longer than ${config.maximumDistanceGapMs} ms.`,
    })
  }
  if (observations.length < 2 || gaps.length > 0) {
    limitations.push({
      code: 'SPARSE_TELEMETRY',
      message: `Telemetry is sparse or contains gaps over ${config.dataGapThresholdMs} ms; gap intervals are not evidence of inactivity.`,
    })
  }
  return limitations
}

function groupByVehicle(
  observations: readonly ScopedObservation[],
): Map<string, ScopedObservation[]> {
  const groups = new Map<string, ScopedObservation[]>()
  for (const entry of observations) {
    const vehicleId = entry.item.observation.vehicleId
    const group = groups.get(vehicleId) ?? []
    group.push(entry)
    groups.set(vehicleId, group)
  }
  return groups
}

function readSpeedLimit(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 300
    ? value
    : undefined
}

function countReportedInvalidObservations(
  pages: readonly HistoricalTelemetryPage[],
  organizationId: string,
): number {
  const seenPages = new Set<number>()
  let count = 0
  for (const page of pages) {
    if (page.organizationId !== organizationId || seenPages.has(page.page)) continue
    seenPages.add(page.page)
    count += page.invalidCount
  }
  return count
}

function isDelayed(item: HistoricalTelemetryItem): boolean {
  return item.delayed ||
    item.observation.provenance.qualityFlags.includes('delayed') ||
    item.observation.provenance.qualityFlags.includes('out-of-order')
}

function isUsableGpsAccuracy(
  item: HistoricalTelemetryItem,
  maximumAccuracyMeters: number,
): boolean {
  const accuracy = item.observation.provenance.gpsAccuracyMeters
  return typeof accuracy === 'number' &&
    Number.isFinite(accuracy) &&
    accuracy >= 0 &&
    accuracy <= maximumAccuracyMeters
}

function isValidTimestamp(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && Number.isFinite(new Date(value).getTime())
}

function mean(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0) / values.length
}
