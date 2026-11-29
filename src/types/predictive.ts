import type {
  BehaviorEventType,
  Coordinate,
  GeofenceZone,
  HazardCluster,
  HazardEvidenceType,
  HazardRiskCategory,
  TrafficSegment,
  VehicleTelemetry,
  ZoneSeverity,
} from './mobility'

export type HistoricalMobilityConfig = {
  retentionMs: number
  maximumObservations: number
  minimumObservations: number
  bucketDurationMs: number
  eventSnapDistanceMeters: number
}

export type HistoricalSegmentObservation = {
  timestamp: number
  segmentId: string
  routeId: string
  center: Coordinate
  vehicleCount: number
  averageSpeedKph: number
  baselineSpeedKph: number
  densityVehiclesPerKm: number
  isCongested: boolean
  trafficDataAvailable: boolean
  congestionDataAvailable: boolean
}

export type HistoricalBehaviorRecord = {
  id: string
  timestamp: number
  segmentId: string
  routeId: string
  vehicleId: string
  type: BehaviorEventType
  measuredValue: number
}

export type HistoricalHazardRecord = {
  id: string
  timestamp: number
  segmentId: string
  routeId: string
  vehicleId: string
  type: HazardEvidenceType
  severity: ZoneSeverity
}

export type HistoricalCongestionRecord = {
  id: string
  timestamp: number
  segmentId: string
  routeId: string
  severity: TrafficSegment['severity']
}

export type HistoricalSegmentSummary = {
  segmentId: string
  routeId: string
  center: Coordinate
  sampleCount: number
  distinctDayCount: number
  vehicleObservationCount: number
  trafficSampleCount: number
  averageSpeedKph: number
  averageBaselineSpeedKph: number
  averageDensityVehiclesPerKm: number
  congestionFrequency: number | null
  congestionEventCount: number
  behaviorEventCount: number
  behaviorEventsByType: Partial<Record<BehaviorEventType, number>>
  hazardObservationCount: number
  firstObservedAt: number
  lastObservedAt: number
  sufficient: boolean
}

export type HistoricalDataQuality = {
  acceptedObservations: number
  rejectedObservations: number
  missingSegments: number
  retentionMs: number
}

export type HistoricalMobilitySnapshot = {
  analyzedAt: number
  windowStart: number
  windowEnd: number
  summaries: readonly HistoricalSegmentSummary[]
  quality: HistoricalDataQuality
}

export type ForecastConfidence = 'low' | 'medium' | 'high'
export type CongestionLikelihood = 'unlikely' | 'watch' | 'likely' | 'insufficient-data'

export type TrafficForecast = {
  segmentId: string
  routeId: string
  location: Coordinate
  generatedAt: number
  horizonMinutes: number
  targetAt: number
  status: 'available' | 'insufficient-data'
  expectedSpeedKph: number | null
  baselineSpeedKph: number | null
  expectedDensityVehiclesPerKm: number | null
  baselineSource: 'time-of-day' | 'route-profile' | 'insufficient-data'
  congestionLikelihood: CongestionLikelihood
  estimatedCongestionDurationMinutes: number | null
  confidence: ForecastConfidence
  supportingObservations: number
  supportingBuckets: number
  explanation: string
  limitations: string
}

export type RoadRiskForecast = {
  segmentId: string
  routeId: string
  location: Coordinate
  generatedAt: number
  horizonMinutes: number
  status: 'available' | 'insufficient-data'
  historicalRiskScore: number | null
  predictedRiskScore: number | null
  riskCategory: HazardRiskCategory | 'insufficient-data'
  confidence: ForecastConfidence
  supportingObservations: number
  behaviorEventCount: number
  congestionFrequency: number | null
  repeatedHazardObservations: number
  activeHazardCount: number
  evidence: readonly string[]
  explanation: string
}

export type TemporalBucket = {
  key: number
  label: string
  sampleCount: number
  distinctDays: number
  averageSpeedKph: number | null
  averageDensityVehiclesPerKm: number | null
  congestionFrequency: number | null
  hazardObservations: number
  sufficient: boolean
}

export type TemporalAnalytics = {
  analyzedAt: number
  status: 'available' | 'insufficient-data'
  hourlyPatterns: readonly TemporalBucket[]
  dailyPatterns: readonly TemporalBucket[]
  weekdayVsWeekend: {
    status: 'available' | 'insufficient-data'
    weekdayAverageSpeedKph: number | null
    weekendAverageSpeedKph: number | null
    weekdayCongestionFrequency: number | null
    weekendCongestionFrequency: number | null
    weekdayDistinctDays: number
    weekendDistinctDays: number
  }
  peakHours: readonly number[]
  repeatedHazardHours: readonly number[]
  observedDays: number
  explanation: string
}

export type RouteRiskAssessment = {
  routeId: string
  routeName: string
  originKey: string
  destinationKey: string
  geometry: readonly Coordinate[]
  lengthKm: number
  estimatedTravelTimeMinutes: number
  travelTimeSource: 'historical-average' | 'route-profile'
  status: 'available' | 'insufficient-data'
  routeScore: number | null
  historicalRiskScore: number | null
  congestionExposure: number | null
  hazardExposureCount: number
  restrictedZoneCount: number
  confidence: ForecastConfidence
  explanation: string
  limitations: string
}

export type RouteComparison = {
  analyzedAt: number
  status: 'available' | 'insufficient-data'
  routes: readonly RouteRiskAssessment[]
  recommendedRouteId?: string
  explanation: string
}

export type PredictiveAlertType =
  | 'congestion-likely'
  | 'segment-risk-increasing'
  | 'vehicle-approaching-risk'
  | 'behavior-pattern-developing'

export type PredictiveAlert = {
  id: string
  type: PredictiveAlertType
  timestamp: number
  targetAt: number
  horizonMinutes: number
  segmentId: string
  routeId: string
  vehicleId?: string
  location: Coordinate
  riskScore: number
  confidence: ForecastConfidence
  severity: ZoneSeverity
  evidence: readonly string[]
  explanation: string
}

export type PredictionEvaluation = {
  status: 'available' | 'insufficient-data'
  matchedPredictionCount: number
  meanAbsoluteError: number | null
  rootMeanSquareError: number | null
  falsePositiveCount: number | null
  falseNegativeCount: number | null
  truePositiveCount: number | null
  trueNegativeCount: number | null
  limitation: string
}

export type PredictiveMobilitySnapshot = {
  analyzedAt: number
  historical: HistoricalMobilitySnapshot
  trafficForecasts: readonly TrafficForecast[]
  roadRiskForecasts: readonly RoadRiskForecast[]
  temporal: TemporalAnalytics
  routeComparison: RouteComparison
  alerts: readonly PredictiveAlert[]
  evaluation: PredictionEvaluation
}

export type RouteComparisonInputs = {
  summaries: readonly HistoricalSegmentSummary[]
  trafficForecasts: readonly TrafficForecast[]
  roadRisks: readonly RoadRiskForecast[]
  currentSegments: readonly TrafficSegment[]
  hazards: readonly HazardCluster[]
  zones: readonly GeofenceZone[]
  vehicles: readonly VehicleTelemetry[]
  analyzedAt: number
}
