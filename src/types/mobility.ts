import type {
  TelemetryIngestionReport,
  TelemetryProvenance,
  VehicleStatus,
  VehicleType,
} from './telemetry.ts'

export type { VehicleStatus, VehicleType } from './telemetry.ts'

export type Coordinate = {
  latitude: number
  longitude: number
}

export type ZoneCategory =
  | 'dangerous-road'
  | 'restricted-area'
  | 'school-zone'
  | 'emergency-zone'
  | 'depot'
  | 'customer-location'
  | 'hazard-zone'
  | 'speed-restricted'
  | 'custom'
  | 'custom-operational-boundary'
export type ZoneSeverity = 'low' | 'medium' | 'high' | 'critical'
export type GeofenceGeometry =
  | { type: 'circle'; center: Coordinate; radiusMeters: number }
  | { type: 'polygon'; coordinates: readonly Coordinate[] }

export type GeofenceZone = {
  id: string
  name: string
  category: ZoneCategory
  geometry: GeofenceGeometry
  severity: ZoneSeverity
  color?: string
  isRestricted?: boolean
  speedLimitKph?: number
  enabled: boolean
  dwellThresholdMs?: number
}

export type GeofenceZoneDraft = Omit<GeofenceZone, 'id'> & { id?: string }
export type GeofenceEventType = 'entered' | 'exited' | 'dwell' | 'restricted-entry' | 'speed-limit-violation'

export type GeofenceEvent = {
  id: string
  vehicleId: string
  zoneId: string
  zoneName: string
  type: GeofenceEventType
  timestamp: number
  location: Coordinate
  speedKph?: number
  speedLimitKph?: number
  severity: ZoneSeverity
  explanation: string
}

export type SimulationStatus = 'running' | 'paused'
export type BehaviorEventType =
  | 'speeding'
  | 'harsh-braking'
  | 'sudden-acceleration'
  | 'sharp-turn'
  | 'excessive-idling'

export type VehicleTelemetry = {
  id: string
  tenantId?: string
  fleetId?: string
  latitude: number
  longitude: number
  speedKph: number
  headingDegrees: number
  timestamp: number
  status: VehicleStatus
  type: VehicleType
  routeId: string
  segmentId: string
  segmentLengthKm: number
  segmentCenter: Coordinate
  baselineSpeedKph: number
  speedLimitKph: number
  idleDurationMs: number
  provenance?: TelemetryProvenance
}

export type BehaviorThresholds = {
  speedingKph: number
  harshBrakingMps2: number
  suddenAccelerationMps2: number
  sharpTurnDegreesPerSecond: number
  sharpTurnMinimumSpeedKph: number
  excessiveIdleMs: number
  cooldownMs: number
}

export type BehaviorEvent = {
  id: string
  vehicleId: string
  type: BehaviorEventType
  timestamp: number
  location: Coordinate
  measuredValue: number
  unit: 'km/h' | 'm/s²' | 'degrees/s' | 'seconds'
  threshold: number
  severity: 'low' | 'medium' | 'high'
  explanation: string
}

export type CongestionSeverity = 'clear' | 'moderate' | 'heavy' | 'insufficient-data'

export type TrafficSegment = {
  id: string
  routeId: string
  center: Coordinate
  lengthKm: number
  vehicleCount: number
  densityVehiclesPerKm: number
  averageSpeedKph: number
  baselineSpeedKph: number
  slowdownKph: number
  severity: CongestionSeverity
  isCongested: boolean
}

export type TrafficEvent = {
  id: string
  segmentId: string
  type: 'congestion-developing' | 'congestion-dissipating'
  timestamp: number
  severity: CongestionSeverity
  vehicleCount: number
  averageSpeedKph: number
  baselineSpeedKph: number
  explanation: string
}

export type TrafficAnalysis = {
  analyzedAt: number
  status: CongestionSeverity
  congestedSegmentCount: number
  segments: TrafficSegment[]
  events: TrafficEvent[]
}

export type TrafficHistoryPoint = {
  timestamp: number
  averageSpeedKph: number
  baselineSpeedKph: number
  vehicleCount: number
  congestedSegmentCount: number
}

export type HazardEvidenceType = BehaviorEventType | 'traffic-slowdown'
export type HazardEvidence = {
  id: string
  vehicleId: string
  type: HazardEvidenceType
  timestamp: number
  location: Coordinate
  severity: ZoneSeverity
  explanation: string
  source: 'behavior-rule' | 'traffic-analysis'
  measuredValue?: number
  unit?: string
}

export type HazardStatus = 'possible' | 'suspected'
export type HazardRiskCategory = 'low' | 'guarded' | 'elevated' | 'high'
export type HazardConfidence = 'low' | 'medium' | 'high'

export type HazardRiskFactors = {
  independentVehicles: number
  evidenceVolume: number
  severity: number
  evidenceDiversity: number
  geographicConcentration: number
  timeConsistency: number
  dataQuality: number
}

export type HazardCluster = {
  id: string
  center: Coordinate
  radiusMeters: number
  status: HazardStatus
  riskScore: number
  riskCategory: HazardRiskCategory
  confidence: HazardConfidence
  evidenceCount: number
  independentVehicleCount: number
  vehicleIds: readonly string[]
  eventTypes: readonly HazardEvidenceType[]
  firstSeen: number
  lastSeen: number
  evidence: readonly HazardEvidence[]
  riskFactors: HazardRiskFactors
  explanation: string
}

export type HazardApproachWarning = {
  id: string
  hazardId: string
  vehicleId: string
  timestamp: number
  location: Coordinate
  hazardLocation: Coordinate
  distanceMeters: number
  riskCategory: HazardRiskCategory
  severity: ZoneSeverity
  reason: string
}

export type HazardAnalysis = {
  analyzedAt: number
  clusters: readonly HazardCluster[]
  approachWarnings: readonly HazardApproachWarning[]
  evidenceCount: number
  rejectedEvidenceCount: number
}

export type MobilityAlertHistoryItem = {
  id: string
  timestamp: number
  category: 'behaviour' | 'traffic' | 'geofence' | 'hazard'
  title: string
  detail: string
  vehicleIds: readonly string[]
  location?: Coordinate
  severity: ZoneSeverity
}

export type SimulationConfig = {
  telemetrySourceId?: string
  seed: number
  vehicleCount: number
  intervalMs: number
  speedMultiplier: number
  startTimestampMs: number
  scenarioId: 'weekday-commute' | 'weekend-light'
  thresholds: BehaviorThresholds
}

export type SimulationSnapshot = {
  status: SimulationStatus
  speedMultiplier: number
  tick: number
  simulatedAt: number
  vehicles: readonly VehicleTelemetry[]
  events: readonly BehaviorEvent[]
  traffic: TrafficAnalysis
  trafficEvents: readonly TrafficEvent[]
  trafficHistory: readonly TrafficHistoryPoint[]
  telemetryIngestion?: TelemetryIngestionReport
}
