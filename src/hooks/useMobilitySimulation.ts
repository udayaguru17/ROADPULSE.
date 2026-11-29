import { useCallback, useEffect, useRef, useState } from 'react'
import { GeofencingEngine } from '../engine/geofencing'
import { HazardIntelligenceEngine } from '../engine/hazardIntelligence'
import { HistoricalMobilityEngine } from '../engine/historicalMobility'
import { PredictiveAlertEngine } from '../engine/predictiveAlerts'
import { evaluateTrafficPredictions } from '../engine/predictionEvaluation'
import { RoadRiskForecastEngine } from '../engine/roadRiskForecast'
import { RouteComparisonEngine } from '../engine/routeComparison'
import { MobilitySimulation } from '../engine/simulation'
import { TemporalIntelligenceEngine } from '../engine/temporalIntelligence'
import { TrafficForecastEngine } from '../engine/trafficForecast'
import type {
  GeofenceEvent,
  GeofenceZone,
  HazardAnalysis,
  MobilityAlertHistoryItem,
  SimulationSnapshot,
  ZoneSeverity,
} from '../types/mobility'
import type { PredictiveMobilitySnapshot } from '../types/predictive'

const ALERT_HISTORY_LIMIT = 500

export function useMobilitySimulation() {
  const [simulation] = useState(() => new MobilitySimulation())
  const [geofencing] = useState(() => new GeofencingEngine())
  const [hazardEngine] = useState(() => new HazardIntelligenceEngine())
  const [historyEngine] = useState(() => new HistoricalMobilityEngine())
  const [trafficForecastEngine] = useState(() => new TrafficForecastEngine({
    bucketDurationMs: 15_000,
    minimumBuckets: 3,
    minimumObservations: 8,
  }))
  const [roadRiskForecastEngine] = useState(() => new RoadRiskForecastEngine())
  const [temporalEngine] = useState(() => new TemporalIntelligenceEngine())
  const [routeComparisonEngine] = useState(() => new RouteComparisonEngine())
  const [predictiveAlertEngine] = useState(() => new PredictiveAlertEngine())
  const [snapshot, setSnapshot] = useState(() => simulation.getSnapshot())
  const [zones, setZones] = useState<GeofenceZone[]>(() => geofencing.getZones())
  const zonesRef = useRef(zones)
  const lastPredictiveTick = useRef(-1)
  const lastForecastCollectionAt = useRef(-1)
  const forecastHistory = useRef<PredictiveMobilitySnapshot['trafficForecasts'][number][]>([])
  const [geofenceEvents, setGeofenceEvents] = useState<GeofenceEvent[]>([])
  const [hazardAnalysis, setHazardAnalysis] = useState<HazardAnalysis>(() => hazardEngine.getSnapshot())
  const [alertHistory, setAlertHistory] = useState<MobilityAlertHistoryItem[]>([])
  const [predictiveSnapshot, setPredictiveSnapshot] = useState<PredictiveMobilitySnapshot>(() => {
    const initial = simulation.getSnapshot()
    const analysis = hazardEngine.getSnapshot()
    return buildPredictiveSnapshot(
      initial,
      analysis,
      geofencing.getZones(),
      historyEngine,
      trafficForecastEngine,
      roadRiskForecastEngine,
      temporalEngine,
      routeComparisonEngine,
      predictiveAlertEngine,
      false,
    )
  })
  const historyById = useRef(new Map<string, MobilityAlertHistoryItem>())

  const processSnapshot = useCallback((nextSnapshot: SimulationSnapshot) => {
    setSnapshot(nextSnapshot)
    const newGeofenceEvents = geofencing.processTelemetry(nextSnapshot.vehicles)
    setGeofenceEvents(geofencing.getEvents())
    const analysis = hazardEngine.analyze(
      nextSnapshot.events,
      nextSnapshot.vehicles,
      nextSnapshot.traffic.segments,
      nextSnapshot.simulatedAt,
    )
    setHazardAnalysis(analysis)
    historyEngine.ingestSnapshot(nextSnapshot, analysis)
    if (nextSnapshot.tick === 0 || nextSnapshot.tick - lastPredictiveTick.current >= 5) {
      lastPredictiveTick.current = nextSnapshot.tick
      const nextPredictive = buildPredictiveSnapshot(
        nextSnapshot,
        analysis,
        zonesRef.current,
        historyEngine,
        trafficForecastEngine,
        roadRiskForecastEngine,
        temporalEngine,
        routeComparisonEngine,
        predictiveAlertEngine,
      )
      if (lastForecastCollectionAt.current < 0 ||
        nextSnapshot.simulatedAt - lastForecastCollectionAt.current >= 60_000) {
        forecastHistory.current.push(...nextPredictive.trafficForecasts
          .filter((forecast) => forecast.status === 'available'))
        if (forecastHistory.current.length > 5_000) {
          forecastHistory.current.splice(0, forecastHistory.current.length - 5_000)
        }
        lastForecastCollectionAt.current = nextSnapshot.simulatedAt
      }
      setPredictiveSnapshot({
        ...nextPredictive,
        evaluation: evaluateTrafficPredictions(
          forecastHistory.current,
          historyEngine.getObservations(nextSnapshot.simulatedAt),
          { toleranceMs: 120_000, minimumMatches: 3 },
        ),
      })
    }

    const addHistoryItem = (item: MobilityAlertHistoryItem) => {
      if (!historyById.current.has(item.id)) historyById.current.set(item.id, item)
    }
    for (const event of nextSnapshot.events) {
      addHistoryItem({
        id: event.id,
        timestamp: event.timestamp,
        category: 'behaviour',
        title: event.type.replace(/-/g, ' '),
        detail: event.explanation,
        vehicleIds: [event.vehicleId],
        location: event.location,
        severity: event.severity,
      })
    }
    for (const event of nextSnapshot.trafficEvents) {
      addHistoryItem({
        id: event.id,
        timestamp: event.timestamp,
        category: 'traffic',
        title: event.type.replace(/-/g, ' '),
        detail: event.explanation,
        vehicleIds: [],
        severity: event.severity === 'heavy' ? 'high' : event.severity === 'moderate' ? 'medium' : 'low',
      })
    }
    for (const event of newGeofenceEvents) {
      addHistoryItem(toGeofenceHistoryItem(event))
    }
    for (const cluster of analysis.clusters) {
      addHistoryItem({
        id: `hazard-${cluster.id}`,
        timestamp: cluster.lastSeen,
        category: 'hazard',
        title: `${cluster.status} hazard pattern`,
        detail: cluster.explanation,
        vehicleIds: cluster.vehicleIds,
        location: cluster.center,
        severity: cluster.riskCategory === 'high'
          ? 'critical'
          : cluster.riskCategory === 'elevated'
            ? 'high'
            : cluster.riskCategory === 'guarded'
              ? 'medium'
              : 'low',
      })
    }
    for (const warning of analysis.approachWarnings) {
      addHistoryItem({
        id: warning.id,
        timestamp: warning.timestamp,
        category: 'hazard',
        title: 'Approaching suspected hazard area',
        detail: warning.reason,
        vehicleIds: [warning.vehicleId],
        location: warning.location,
        severity: warning.severity,
      })
    }

    const orderedHistory = [...historyById.current.values()]
      .sort((left, right) => left.timestamp - right.timestamp)
    if (orderedHistory.length > ALERT_HISTORY_LIMIT) {
      for (const item of orderedHistory.slice(0, orderedHistory.length - ALERT_HISTORY_LIMIT)) {
        historyById.current.delete(item.id)
      }
    }
    setAlertHistory([...historyById.current.values()].sort((left, right) => right.timestamp - left.timestamp))
  }, [
    geofencing,
    hazardEngine,
    historyEngine,
    predictiveAlertEngine,
    roadRiskForecastEngine,
    routeComparisonEngine,
    temporalEngine,
    trafficForecastEngine,
  ])

  useEffect(() => {
    const unsubscribe = simulation.subscribe(processSnapshot)
    simulation.start()
    return () => {
      unsubscribe()
      simulation.pause()
    }
  }, [processSnapshot, simulation])

  const reset = useCallback(() => {
    geofencing.resetTracking()
    hazardEngine.reset()
    historyEngine.reset()
    predictiveAlertEngine.reset()
    historyById.current.clear()
    forecastHistory.current = []
    lastForecastCollectionAt.current = -1
    lastPredictiveTick.current = -1
    setGeofenceEvents([])
    setHazardAnalysis(hazardEngine.getSnapshot())
    setAlertHistory([])
    simulation.reset()
  }, [geofencing, hazardEngine, historyEngine, predictiveAlertEngine, simulation])

  const createZone = useCallback((draft: Parameters<GeofencingEngine['createZone']>[0]) => {
    const zone = geofencing.createZone(draft)
    const updatedZones = geofencing.getZones()
    zonesRef.current = updatedZones
    setZones(updatedZones)
    return zone
  }, [geofencing])

  const updateZone = useCallback((zoneId: string, updates: Parameters<GeofencingEngine['updateZone']>[1]) => {
    const zone = geofencing.updateZone(zoneId, updates)
    const updatedZones = geofencing.getZones()
    zonesRef.current = updatedZones
    setZones(updatedZones)
    return zone
  }, [geofencing])

  const deleteZone = useCallback((zoneId: string) => {
    const removed = geofencing.deleteZone(zoneId)
    const updatedZones = geofencing.getZones()
    zonesRef.current = updatedZones
    setZones(updatedZones)
    return removed
  }, [geofencing])

  const setZoneEnabled = useCallback((zoneId: string, enabled: boolean) => {
    const zone = geofencing.setZoneEnabled(zoneId, enabled)
    const updatedZones = geofencing.getZones()
    zonesRef.current = updatedZones
    setZones(updatedZones)
    return zone
  }, [geofencing])

  return {
    snapshot,
    zones,
    geofenceEvents,
    hazardAnalysis,
    alertHistory,
    predictiveSnapshot,
    start: () => simulation.start(),
    pause: () => simulation.pause(),
    resume: () => simulation.resume(),
    reset,
    setSpeedMultiplier: (value: number) => simulation.setSpeedMultiplier(value),
    createZone,
    updateZone,
    deleteZone,
    setZoneEnabled,
  }

  function buildPredictiveSnapshot(
    simulation: SimulationSnapshot,
    hazards: HazardAnalysis,
    zones: readonly GeofenceZone[],
    historyEngine: HistoricalMobilityEngine,
    trafficForecastEngine: TrafficForecastEngine,
    roadRiskForecastEngine: RoadRiskForecastEngine,
    temporalEngine: TemporalIntelligenceEngine,
    routeComparisonEngine: RouteComparisonEngine,
    predictiveAlertEngine: PredictiveAlertEngine,
    generateAlerts = true,
  ): PredictiveMobilitySnapshot {
    const analyzedAt = simulation.simulatedAt
    const historical = historyEngine.getSnapshot(analyzedAt)
    const trafficForecasts = trafficForecastEngine.forecast(historyEngine, analyzedAt)
    const roadRiskForecasts = roadRiskForecastEngine.forecast(
      historyEngine,
      trafficForecasts,
      hazards.clusters,
      analyzedAt,
    )
    const temporal = temporalEngine.analyze(historyEngine, analyzedAt)
    const routeComparison = routeComparisonEngine.compare({
      summaries: historical.summaries,
      trafficForecasts,
      roadRisks: roadRiskForecasts,
      currentSegments: simulation.traffic.segments,
      hazards: hazards.clusters,
      zones,
      vehicles: simulation.vehicles,
      analyzedAt,
    })
    if (generateAlerts) {
      predictiveAlertEngine.generate(
        trafficForecasts,
        roadRiskForecasts,
        simulation.vehicles,
        analyzedAt,
      )
    }
    return {
      analyzedAt,
      historical,
      trafficForecasts,
      roadRiskForecasts,
      temporal,
      routeComparison,
      alerts: predictiveAlertEngine.getAlerts(),
      evaluation: evaluateTrafficPredictions(
        trafficForecasts,
        historyEngine.getObservations(analyzedAt),
      ),
    }
  }
}

function toGeofenceHistoryItem(event: GeofenceEvent): MobilityAlertHistoryItem {
  return {
    id: event.id,
    timestamp: event.timestamp,
    category: 'geofence',
    title: `${event.type.replace(/-/g, ' ')} · ${event.zoneName}`,
    detail: event.explanation,
    vehicleIds: [event.vehicleId],
    location: event.location,
    severity: mapSeverity(event.severity),
  }
}

function mapSeverity(severity: ZoneSeverity): MobilityAlertHistoryItem['severity'] {
  return severity
}
