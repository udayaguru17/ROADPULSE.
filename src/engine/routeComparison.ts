import { distanceBetweenKm } from './routes.ts'
import { distanceBetweenMeters, isPointInsideZone } from './geofencing.ts'
import { ROAD_ROUTES, routeCoordinates } from './routes.ts'
import type { Coordinate, TrafficSegment } from '../types/mobility.ts'
import type {
  ForecastConfidence,
  HistoricalSegmentSummary,
  RoadRiskForecast,
  RouteComparison,
  RouteComparisonInputs,
  RouteRiskAssessment,
  TrafficForecast,
} from '../types/predictive.ts'

export type RouteCandidate = {
  id: string
  name: string
  routeId: string
  originKey: string
  destinationKey: string
  geometry: readonly Coordinate[]
  typicalSpeedKph: number
}

export function defaultRouteCandidates(): RouteCandidate[] {
  return ROAD_ROUTES.map((route) => {
    const geometry = routeCoordinates(route.id)
    return {
      id: route.id,
      name: route.name,
      routeId: route.id,
      originKey: coordinateKey(geometry[0]),
      destinationKey: coordinateKey(geometry[geometry.length - 1]),
      geometry,
      typicalSpeedKph: route.typicalSpeedKph,
    }
  })
}

export class RouteComparisonEngine {
  compare(inputs: RouteComparisonInputs, candidates: readonly RouteCandidate[] = defaultRouteCandidates()): RouteComparison {
    if (!Number.isFinite(inputs.analyzedAt) || inputs.analyzedAt < 0) {
      throw new RangeError('Route comparison time must be a non-negative finite timestamp.')
    }
    const summariesByRoute = groupSummaries(inputs.summaries)
    const forecastsByRoute = groupForecasts(inputs.trafficForecasts)
    const risksByRoute = groupRisks(inputs.roadRisks)
    const assessmentData = candidates
      .filter(isValidCandidate)
      .map((candidate) => buildAssessment(candidate, inputs, summariesByRoute, forecastsByRoute, risksByRoute))

    const comparableGroups = groupByEndpoints(assessmentData)
      .filter((group) => group.length >= 2 && group.every((assessment) => assessment.status === 'available'))
    const comparableIds = new Set(comparableGroups.flatMap((group) => group.map((assessment) => assessment.routeId)))
    const scoredRoutes = assessmentData.map((assessment) => comparableIds.has(assessment.routeId)
      ? assessment
      : { ...assessment, routeScore: null })
    const bestGroup = comparableGroups[0]
    let recommendedRouteId: string | undefined
    if (bestGroup) {
      const scoredGroup = scoreComparableRoutes(bestGroup)
      const scoresById = new Map(scoredGroup.map((assessment) => [assessment.routeId, assessment]))
      for (let index = 0; index < scoredRoutes.length; index += 1) {
        const scored = scoresById.get(scoredRoutes[index].routeId)
        if (scored) scoredRoutes[index] = scored
      }
      recommendedRouteId = scoredGroup
        .filter((assessment) => assessment.restrictedZoneCount === 0)
        .sort((left, right) => (right.routeScore ?? -1) - (left.routeScore ?? -1))[0]?.routeId
    }
    const status = bestGroup ? 'available' : 'insufficient-data'
    return {
      analyzedAt: inputs.analyzedAt,
      status,
      routes: scoredRoutes,
      recommendedRouteId,
      explanation: status === 'available'
        ? 'Scores compare only routes with matching configured origin and destination keys. The score balances estimated time, congestion, historical risk, suspected hazards, restrictions, and data availability; it is not live navigation advice.'
        : 'INSUFFICIENT DATA: no pair of history-supported route geometries shares a configured origin and destination. Available route assessments use cached road-following geometry but are separate corridors, not valid trip alternatives.',
    }
  }
}

function buildAssessment(
  candidate: RouteCandidate,
  inputs: RouteComparisonInputs,
  summariesByRoute: Map<string, HistoricalSegmentSummary[]>,
  forecastsByRoute: Map<string, TrafficForecast[]>,
  risksByRoute: Map<string, RoadRiskForecast[]>,
): RouteRiskAssessment {
  const summaries = summariesByRoute.get(candidate.routeId) ?? []
  const supportedSummaries = summaries.filter((summary) => summary.sufficient)
  const forecasts = forecastsByRoute.get(candidate.routeId) ?? []
  const risks = (risksByRoute.get(candidate.routeId) ?? [])
    .filter((risk) => risk.status === 'available' && risk.historicalRiskScore !== null)
  const routeGeometry = candidate.geometry.map((point) => ({ ...point }))
  const lengthKm = polylineLengthKm(routeGeometry)
  const historicalSpeed = weightedAverage(
    supportedSummaries.map((summary) => [summary.averageSpeedKph, summary.vehicleObservationCount] as const),
  )
  const hasHistoricalSpeed = historicalSpeed !== undefined && historicalSpeed > 0
  const estimatedSpeed = hasHistoricalSpeed ? historicalSpeed : candidate.typicalSpeedKph
  const estimatedTravelTimeMinutes = lengthKm / estimatedSpeed * 60
  const historicalCongestionRows = supportedSummaries
    .filter((summary) => summary.congestionFrequency !== null)
  const historicalCongestionExposure = historicalCongestionRows.length
    ? weightedAverage(historicalCongestionRows.map((summary) => [
        summary.congestionFrequency ?? 0,
        Math.max(1, summary.trafficSampleCount),
      ] as const)) ?? null
    : routeCurrentCongestion(candidate.routeId, inputs.currentSegments)
  const forecastCongestionRates = forecasts
    .filter((forecast) => forecast.status === 'available')
    .map((forecast) => forecast.congestionLikelihood === 'likely' ? 1 : forecast.congestionLikelihood === 'watch' ? 0.5 : 0)
  const forecastCongestionExposure = forecastCongestionRates.length ? average(forecastCongestionRates) : null
  const congestionExposure = historicalCongestionExposure !== null &&
    historicalCongestionExposure !== undefined &&
    forecastCongestionExposure !== null
    ? 0.7 * historicalCongestionExposure + 0.3 * forecastCongestionExposure
    : historicalCongestionExposure
  const historicalRiskScore = weightedAverage(
    risks.map((risk) => [risk.historicalRiskScore ?? 0, Math.max(1, risk.supportingObservations)] as const),
  )
  const sampledGeometry = samplePolyline(routeGeometry, 20)
  const nearbyHazards = inputs.hazards.filter((hazard) =>
    sampledGeometry.some((point) =>
      distanceBetweenMeters(point, hazard.center) <= Math.max(100, hazard.radiusMeters + 80),
    ),
  )
  const restrictedZones = inputs.zones.filter((zone) =>
    zone.enabled && zone.category === 'restricted-area' &&
    sampledGeometry.some((point) => isPointInsideZone(point, zone.geometry)),
  )
  const sufficient = supportedSummaries.length > 0 && historicalRiskScore !== undefined &&
    congestionExposure !== null && congestionExposure !== undefined
  const confidence: ForecastConfidence = sufficient && supportedSummaries.length >= 5 &&
    supportedSummaries.every((summary) => summary.distinctDayCount >= 2)
    ? 'medium'
    : 'low'
  const totalVehicleObservations = supportedSummaries.reduce((sum, item) => sum + item.vehicleObservationCount, 0)
  const dataCoverage = Math.min(1, supportedSummaries.length / Math.max(1, summaries.length))
  const riskExposure = historicalRiskScore ?? null
  const explanation = sufficient
    ? `${supportedSummaries.length} road segments have sufficient retained history. Estimated ${estimatedTravelTimeMinutes.toFixed(1)} min uses ${hasHistoricalSpeed ? 'historical average speed' : 'route profile baseline'}; congestion exposure is ${Math.round((congestionExposure ?? 0) * 100)}%, historical risk ${Math.round(riskExposure ?? 0)}/100, ${nearbyHazards.length} unverified nearby cluster(s), and ${restrictedZones.length} restricted-zone intersection(s).`
    : `INSUFFICIENT DATA: ${supportedSummaries.length} road segments have sufficient history for a route score. Travel time is a ${hasHistoricalSpeed ? 'historical estimate' : 'route-profile estimate'}, not live navigation.`
  const limitations = 'Cached OSRM geometry follows roads. Route alternatives are comparable only when their origin/destination keys match; current built-in corridors do not share an origin-destination pair.'

  return {
    routeId: candidate.id,
    routeName: candidate.name,
    originKey: candidate.originKey,
    destinationKey: candidate.destinationKey,
    geometry: routeGeometry,
    lengthKm,
    estimatedTravelTimeMinutes,
    travelTimeSource: hasHistoricalSpeed ? 'historical-average' : 'route-profile',
    status: sufficient ? 'available' : 'insufficient-data',
    routeScore: null,
    historicalRiskScore: riskExposure === null ? null : Math.round(riskExposure),
    congestionExposure: congestionExposure ?? null,
    hazardExposureCount: nearbyHazards.length,
    restrictedZoneCount: restrictedZones.length,
    confidence,
    explanation: `${explanation} ${totalVehicleObservations} vehicle observations contribute; data coverage ${Math.round(dataCoverage * 100)}%.`,
    limitations,
  }
}

function scoreComparableRoutes(routes: readonly RouteRiskAssessment[]): RouteRiskAssessment[] {
  const minimumTime = Math.min(...routes.map((route) => route.estimatedTravelTimeMinutes))
  const maximumTime = Math.max(...routes.map((route) => route.estimatedTravelTimeMinutes))
  return routes.map((route) => {
    const travelPenalty = maximumTime === minimumTime
      ? 0
      : (route.estimatedTravelTimeMinutes - minimumTime) / (maximumTime - minimumTime)
    const congestionPenalty = route.congestionExposure ?? 0
    const historicalRiskPenalty = (route.historicalRiskScore ?? 0) / 100
    const hazardPenalty = Math.min(1, route.hazardExposureCount / 3)
    const restrictionPenalty = route.restrictedZoneCount > 0 ? 1 : 0
    const missingDataPenalty = route.confidence === 'low' ? 0.1 : 0
    const penalties =
      travelPenalty * 0.25 +
      congestionPenalty * 0.25 +
      historicalRiskPenalty * 0.25 +
      hazardPenalty * 0.15 +
      restrictionPenalty * 0.1 +
      missingDataPenalty
    const routeScore = route.restrictedZoneCount ? 0 : Math.max(0, Math.round(100 * (1 - penalties)))
    return { ...route, routeScore }
  })
}

function groupSummaries(items: readonly HistoricalSegmentSummary[]): Map<string, HistoricalSegmentSummary[]> {
  return groupByRoute(items)
}

function groupForecasts(items: readonly TrafficForecast[]): Map<string, TrafficForecast[]> {
  return groupByRoute(items)
}

function groupRisks(items: readonly RoadRiskForecast[]): Map<string, RoadRiskForecast[]> {
  return groupByRoute(items)
}

function groupByRoute<T extends { routeId: string }>(items: readonly T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const group = groups.get(item.routeId) ?? []
    group.push(item)
    groups.set(item.routeId, group)
  }
  return groups
}

function groupByEndpoints(routes: readonly RouteRiskAssessment[]): RouteRiskAssessment[][] {
  const candidates = new Map<string, RouteRiskAssessment[]>()
  for (const route of routes) {
    const key = `${route.originKey}\u0000${route.destinationKey}`
    const group = candidates.get(key) ?? []
    group.push(route)
    candidates.set(key, group)
  }
  return [...candidates.values()].filter((group) => group.length >= 2)
}

function routeCurrentCongestion(routeId: string, segments: readonly TrafficSegment[]): number | null {
  const current = segments.filter((segment) => segment.routeId === routeId && segment.severity !== 'insufficient-data')
  return current.length ? current.filter((segment) => segment.isCongested).length / current.length : null
}

function isValidCandidate(candidate: RouteCandidate): boolean {
  return Boolean(candidate && typeof candidate === 'object') &&
    typeof candidate.id === 'string' && candidate.id.length > 0 &&
    typeof candidate.routeId === 'string' && candidate.routeId.length > 0 &&
    typeof candidate.name === 'string' &&
    typeof candidate.originKey === 'string' && candidate.originKey.length > 0 &&
    typeof candidate.destinationKey === 'string' && candidate.destinationKey.length > 0 &&
    Number.isFinite(candidate.typicalSpeedKph) && candidate.typicalSpeedKph > 0 &&
    Array.isArray(candidate.geometry) && candidate.geometry.length > 1 && candidate.geometry.every(isValidCoordinate)
}

function isValidCoordinate(point: Coordinate): boolean {
  return Boolean(point && typeof point === 'object') &&
    Number.isFinite(point.latitude) && Math.abs(point.latitude) <= 90 &&
    Number.isFinite(point.longitude) && Math.abs(point.longitude) <= 180
}

function polylineLengthKm(coordinates: readonly Coordinate[]): number {
  if (coordinates.length < 2) return 0
  return coordinates.slice(1).reduce(
    (total, point, index) => total + distanceBetweenKm(coordinates[index], point),
    0,
  )
}

function samplePolyline(coordinates: readonly Coordinate[], maxSpacingMeters: number): Coordinate[] {
  const sampled: Coordinate[] = []
  for (let index = 1; index < coordinates.length; index += 1) {
    const start = coordinates[index - 1]
    const end = coordinates[index]
    const distanceMeters = distanceBetweenKm(start, end) * 1000
    const steps = Math.max(1, Math.ceil(distanceMeters / maxSpacingMeters))
    for (let step = 0; step < steps; step += 1) {
      const ratio = step / steps
      sampled.push({
        latitude: start.latitude + (end.latitude - start.latitude) * ratio,
        longitude: start.longitude + (end.longitude - start.longitude) * ratio,
      })
    }
  }
  sampled.push({ ...coordinates[coordinates.length - 1] })
  return sampled
}

function weightedAverage(values: readonly (readonly [number, number])[]): number | undefined {
  const weightSum = values.reduce((total, [, weight]) => total + weight, 0)
  return weightSum > 0
    ? values.reduce((total, [value, weight]) => total + value * weight, 0) / weightSum
    : undefined
}

function average(values: readonly number[]): number {
  return values.length ? values.reduce((total, value) => total + value, 0) / values.length : 0
}

function coordinateKey(point: Coordinate): string {
  return `${point.latitude.toFixed(5)},${point.longitude.toFixed(5)}`
}
