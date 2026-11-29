export type VehicleStatus = 'moving' | 'idle' | 'stopped'
export type VehicleType = 'sedan' | 'van' | 'bus' | 'emergency'

export type TelemetrySourceType = 'simulation' | 'gps' | 'telematics'

export const CONTROLLED_TEST_REPLAY_SOURCE_ID = 'roadpulse-controlled-test-replay'
export const CONTROLLED_TEST_REPLAY_PROVIDER_NAME = 'ROADPULSE controlled test-data replay'
export const CONTROLLED_TEST_REPLAY_SCENARIO_ID = 'roadpulse-controlled-test-replay'

export type TelemetryQualityFlag =
  | 'heading-unavailable'
  | 'gps-accuracy-unavailable'
  | 'route-enrichment-unavailable'
  | 'delayed'
  | 'out-of-order'
  | 'invalid-enrichment'
  | 'engine-enrichment-unavailable'
  | 'imported'

export type SimulationProvenance = {
  scenarioId: string
  seed: number
  tick: number
}

export type TelemetryProvenance = {
  sourceId: string
  providerName: string
  sourceType: TelemetrySourceType
  providerEventId: string
  ingestionTimestampMs: number
  gpsAccuracyMeters?: number
  qualityFlags: readonly TelemetryQualityFlag[]
  simulation?: SimulationProvenance
}

export type RoadSegmentEnrichment = {
  routeId: string
  segmentId: string
  segmentLengthKm: number
  segmentCenter: { latitude: number; longitude: number }
  baselineSpeedKph: number
  speedLimitKph: number
}

export type TelemetryEnrichment = {
  status?: VehicleStatus
  type?: VehicleType
  idleDurationMs?: number
  roadSegment?: RoadSegmentEnrichment
}

export type NormalizedTelemetryObservation = {
  tenantId?: string
  fleetId?: string
  vehicleId: string
  eventTimestampMs: number
  latitude: number
  longitude: number
  speedKph: number
  headingDegrees?: number
  provenance: TelemetryProvenance
  enrichment?: TelemetryEnrichment
}

export type TelemetryIngestionIssueCode =
  | 'INVALID_RECORD'
  | 'MISSING_VEHICLE_ID'
  | 'MISSING_SOURCE_ID'
  | 'MISSING_PROVIDER_NAME'
  | 'MISSING_PROVIDER_EVENT_ID'
  | 'INVALID_SOURCE_TYPE'
  | 'INVALID_TIMESTAMP'
  | 'FUTURE_TIMESTAMP'
  | 'STALE_OBSERVATION'
  | 'DUPLICATE_PROVIDER_EVENT'
  | 'OUT_OF_ORDER'
  | 'INVALID_LATITUDE'
  | 'INVALID_LONGITUDE'
  | 'INVALID_SPEED'
  | 'INVALID_HEADING'
  | 'INVALID_GPS_ACCURACY'
  | 'INVALID_QUALITY_FLAGS'
  | 'INVALID_SIMULATION_PROVENANCE'
  | 'INVALID_ENRICHMENT'
  | 'HEADING_UNAVAILABLE'
  | 'GPS_ACCURACY_UNAVAILABLE'
  | 'ROUTE_ENRICHMENT_UNAVAILABLE'
  | 'ENGINE_ENRICHMENT_UNAVAILABLE'

export type TelemetryIngestionIssue = {
  code: TelemetryIngestionIssueCode
  severity: 'info' | 'warning' | 'error'
  message: string
}

export type TelemetryDecisionStatus =
  | 'accepted'
  | 'accepted-delayed'
  | 'duplicate'
  | 'invalid'
  | 'future'
  | 'stale'
  | 'out-of-order'

export type TelemetryIngestionDecision = {
  status: TelemetryDecisionStatus
  vehicleId?: string
  sourceId?: string
  providerEventId?: string
  observation?: NormalizedTelemetryObservation
  realtimeEligible: boolean
  engineEligible: boolean
  issues: readonly TelemetryIngestionIssue[]
}

export type TelemetryIngestionReport = {
  receivedCount: number
  acceptedCount: number
  rejectedCount: number
  duplicateCount: number
  staleCount: number
  futureCount: number
  outOfOrderCount: number
  invalidCount: number
  delayedCount: number
  decisions: readonly TelemetryIngestionDecision[]
}
