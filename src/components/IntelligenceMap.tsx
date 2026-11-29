import { useEffect, useRef, useState } from 'react'
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl'
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { MAP_CENTER, OSM_RASTER_STYLE } from '../map/mapStyle'
import type { Coordinate, GeofenceZone, HazardCluster } from '../types/mobility'
import type { RoadRiskForecast } from '../types/predictive'
import 'maplibre-gl/dist/maplibre-gl.css'
import './IntelligenceMap.css'

type IntelligenceMapProps = {
  zones: readonly GeofenceZone[]
  hazards: readonly HazardCluster[]
  riskForecasts?: readonly RoadRiskForecast[]
  clickMode?: boolean
  selectedZoneId?: string
  onMapClick?: (coordinate: Coordinate) => void
  onSelectZone?: (zoneId: string) => void
}

const customMapStyleUrl = import.meta.env.VITE_MAP_STYLE_URL?.trim() || undefined

export function IntelligenceMap({
  zones,
  hazards,
  riskForecasts = [],
  clickMode = false,
  selectedZoneId,
  onMapClick,
  onSelectZone,
}: IntelligenceMapProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MapLibreMap | undefined>(undefined)
  const clickModeRef = useRef(clickMode)
  const onMapClickRef = useRef(onMapClick)
  const onSelectZoneRef = useRef(onSelectZone)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string>()
  const [warning, setWarning] = useState<string>()
  const [showZones, setShowZones] = useState(true)
  const [showHazards, setShowHazards] = useState(true)
  const [showRisk, setShowRisk] = useState(true)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    clickModeRef.current = clickMode
    onMapClickRef.current = onMapClick
    onSelectZoneRef.current = onSelectZone
  }, [clickMode, onMapClick, onSelectZone])

  useEffect(() => {
    if (!containerRef.current) return
    let active = true
    let map: MapLibreMap | undefined
    let resizeObserver: ResizeObserver | undefined
    let loadTimeout: number | undefined
    setError(undefined)
    setWarning(undefined)
    setReady(false)

    const initialize = async () => {
      try {
        const maplibre = await import('maplibre-gl')
        if (!active || !containerRef.current) return
        maplibre.setWorkerUrl(maplibreWorkerUrl)
        map = new maplibre.Map({
          container: containerRef.current,
          style: customMapStyleUrl || OSM_RASTER_STYLE,
          center: MAP_CENTER,
          zoom: 12,
          minZoom: 3,
          maxZoom: 19,
        })
        mapRef.current = map
        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(() => map?.resize())
          resizeObserver.observe(containerRef.current)
        }
        loadTimeout = window.setTimeout(() => {
          if (active && !map?.isStyleLoaded()) {
            setError('The OpenStreetMap basemap did not load. Check network access and try again.')
          }
        }, 15_000)
        map.once('load', () => {
          if (!active || !map) return
          if (loadTimeout !== undefined) window.clearTimeout(loadTimeout)
          map.addSource('intelligence-zones', { type: 'geojson', data: emptyFeatureCollection() })
          map.addSource('intelligence-hazards', { type: 'geojson', data: emptyFeatureCollection() })
          map.addSource('intelligence-predicted-risk', { type: 'geojson', data: emptyFeatureCollection() })
          map.addLayer({
            id: 'intelligence-zone-fill',
            type: 'fill',
            source: 'intelligence-zones',
            paint: {
              'fill-color': ['case', ['get', 'enabled'], ['coalesce', ['get', 'color'], '#e89455'], '#788087'],
              'fill-opacity': 0.15,
            },
          })
          map.addLayer({
            id: 'intelligence-zone-line',
            type: 'line',
            source: 'intelligence-zones',
            paint: {
              'line-color': ['case', ['get', 'enabled'], '#e89455', '#788087'],
              'line-width': 2,
              'line-dasharray': [2, 1.5],
            },
          })
          map.addLayer({
            id: 'intelligence-hazard-fill',
            type: 'fill',
            source: 'intelligence-hazards',
            filter: ['==', ['geometry-type'], 'Polygon'],
            paint: {
              'fill-color': ['match', ['get', 'risk'], 'high', '#ee6657', 'elevated', '#dd8755', '#d2a15f'],
              'fill-opacity': 0.18,
            },
          })
          map.addLayer({
            id: 'intelligence-hazard-line',
            type: 'line',
            source: 'intelligence-hazards',
            filter: ['==', ['geometry-type'], 'Polygon'],
            paint: {
              'line-color': ['match', ['get', 'risk'], 'high', '#ee6657', 'elevated', '#dd8755', '#d2a15f'],
              'line-width': 2,
            },
          })
          map.addLayer({
            id: 'intelligence-hazard-center',
            type: 'circle',
            source: 'intelligence-hazards',
            filter: ['==', ['geometry-type'], 'Point'],
            paint: {
              'circle-radius': 5,
              'circle-color': '#f17b68',
              'circle-stroke-color': '#fff0e8',
              'circle-stroke-width': 1.5,
            },
          })
          map.addLayer({
            id: 'intelligence-predicted-risk-points',
            type: 'circle',
            source: 'intelligence-predicted-risk',
            paint: {
              'circle-radius': ['step', ['get', 'score'], 5, 35, 7, 60, 9, 80, 11],
              'circle-color': ['step', ['get', 'score'], '#7cba9a', 35, '#e1b466', 60, '#e99653', 80, '#eb695c'],
              'circle-opacity': 0.88,
              'circle-stroke-color': '#17191b',
              'circle-stroke-width': 1.5,
            },
          })
          map.on('click', (event) => {
            if (clickModeRef.current) {
              onMapClickRef.current?.({ latitude: event.lngLat.lat, longitude: event.lngLat.lng })
            }
          })
          map.on('click', 'intelligence-zone-line', (event) => {
            const id = event.features?.[0]?.properties?.id
            if (typeof id === 'string') onSelectZoneRef.current?.(id)
          })
          map.on('mouseenter', 'intelligence-zone-line', () => { if (map) map.getCanvas().style.cursor = 'pointer' })
          map.on('mouseleave', 'intelligence-zone-line', () => { if (map) map.getCanvas().style.cursor = '' })
          setReady(true)
        })
        map.on('error', (event) => {
          if (active && event.error) {
            if (map?.isStyleLoaded()) {
              setWarning('Some map tiles or resources are unavailable. Check network access; zone and hazard records remain available.')
            } else {
              setError(customMapStyleUrl
                ? 'The configured map style could not be loaded. Check its URL and network access.'
                : 'The OpenStreetMap basemap did not load. Check network access and retry.')
            }
          }
        })
      } catch {
        if (active) setError('MapLibre could not start. Reload the page or check browser compatibility.')
      }
    }
    void initialize()
    return () => {
      active = false
      if (loadTimeout !== undefined) window.clearTimeout(loadTimeout)
      resizeObserver?.disconnect()
      map?.remove()
      mapRef.current = undefined
    }
  }, [attempt])

  useEffect(() => {
    if (!ready || !mapRef.current) return
    const source = mapRef.current.getSource('intelligence-zones') as GeoJSONSource | undefined
    source?.setData({
      type: 'FeatureCollection',
      features: zones.flatMap((zone) => {
        const polygon = zone.geometry.type === 'circle'
          ? circlePolygon(zone.geometry.center, zone.geometry.radiusMeters)
          : closeRing(zone.geometry.coordinates)
        return polygon.length >= 4 ? [{
          type: 'Feature' as const,
          properties: {
            id: zone.id,
            name: zone.name,
            enabled: zone.enabled,
            category: zone.category,
            color: zone.color ?? null,
            severity: zone.severity,
            isRestricted: zone.isRestricted ?? false,
          },
          geometry: { type: 'Polygon' as const, coordinates: [polygon.map((point) => [point.longitude, point.latitude])] },
        }] : []
      }),
    })
  }, [ready, zones])

  useEffect(() => {
    if (!ready || !mapRef.current) return
    mapRef.current.setPaintProperty('intelligence-zone-line', 'line-color', [
      'case',
      ['==', ['get', 'id'], selectedZoneId ?? ''],
      '#ffe1bd',
      ['get', 'enabled'],
      ['coalesce', ['get', 'color'], '#e89455'],
      '#788087',
    ])
    mapRef.current.setPaintProperty('intelligence-zone-line', 'line-width', [
      'case',
      ['==', ['get', 'id'], selectedZoneId ?? ''],
      3,
      2,
    ])
  }, [ready, selectedZoneId])

  useEffect(() => {
    if (!ready || !mapRef.current) return
    const source = mapRef.current.getSource('intelligence-hazards') as GeoJSONSource | undefined
    source?.setData({
      type: 'FeatureCollection',
      features: hazards.flatMap((hazard) => {
        const radius = Math.max(50, hazard.radiusMeters)
        const polygon = circlePolygon(hazard.center, radius)
        return [
          {
            type: 'Feature' as const,
            properties: { id: hazard.id, risk: hazard.riskCategory, status: hazard.status },
            geometry: { type: 'Polygon' as const, coordinates: [polygon.map((point) => [point.longitude, point.latitude])] },
          },
          {
            type: 'Feature' as const,
            properties: { id: hazard.id, risk: hazard.riskCategory, status: hazard.status },
            geometry: { type: 'Point' as const, coordinates: [hazard.center.longitude, hazard.center.latitude] },
          },
        ]
      }),
    })
  }, [hazards, ready])

  useEffect(() => {
    if (!ready || !mapRef.current) return
    const source = mapRef.current.getSource('intelligence-predicted-risk') as GeoJSONSource | undefined
    source?.setData({
      type: 'FeatureCollection',
      features: riskForecasts
        .filter((forecast) => forecast.status === 'available' && forecast.predictedRiskScore !== null)
        .map((forecast) => ({
          type: 'Feature' as const,
          properties: {
            id: forecast.segmentId,
            score: forecast.predictedRiskScore ?? 0,
            category: forecast.riskCategory,
            confidence: forecast.confidence,
          },
          geometry: {
            type: 'Point' as const,
            coordinates: [forecast.location.longitude, forecast.location.latitude],
          },
        })),
    })
  }, [ready, riskForecasts])

  useEffect(() => {
    if (!ready || !mapRef.current) return
    mapRef.current.setLayoutProperty('intelligence-zone-fill', 'visibility', showZones ? 'visible' : 'none')
    mapRef.current.setLayoutProperty('intelligence-zone-line', 'visibility', showZones ? 'visible' : 'none')
    mapRef.current.setLayoutProperty('intelligence-hazard-fill', 'visibility', showHazards ? 'visible' : 'none')
    mapRef.current.setLayoutProperty('intelligence-hazard-line', 'visibility', showHazards ? 'visible' : 'none')
    mapRef.current.setLayoutProperty('intelligence-hazard-center', 'visibility', showHazards ? 'visible' : 'none')
    mapRef.current.setLayoutProperty('intelligence-predicted-risk-points', 'visibility', showRisk ? 'visible' : 'none')
  }, [ready, showHazards, showRisk, showZones])

  return (
    <div className={`intelligence-map${clickMode ? ' intelligence-map--drawing' : ''}`}>
      <div className="intelligence-map-canvas" ref={containerRef} />
      {error && (
        <div className="intelligence-map-message" role="alert">
          <span>{error}</span>
          <button onClick={() => setAttempt((value) => value + 1)} type="button">Retry map</button>
        </div>
      )}
      {warning && !error && <div className="intelligence-map-warning" role="status">{warning}</div>}
      {!ready && !error && <div className="intelligence-map-message"><span className="loading-spinner" /> Loading {customMapStyleUrl ? 'configured map' : 'OpenStreetMap'}…</div>}
      {ready && (
        <div className="intelligence-map-layers" aria-label="Map overlays">
          <label><input checked={showZones} onChange={(event) => setShowZones(event.target.checked)} type="checkbox" /> Geofences</label>
          <label><input checked={showHazards} onChange={(event) => setShowHazards(event.target.checked)} type="checkbox" /> Suspected hazards</label>
          {riskForecasts.length > 0 && <label><input checked={showRisk} onChange={(event) => setShowRisk(event.target.checked)} type="checkbox" /> Predicted risk</label>}
        </div>
      )}
      {!customMapStyleUrl && <span className="intelligence-map-attribution">© OpenStreetMap contributors</span>}
    </div>
  )
}

function emptyFeatureCollection() {
  return { type: 'FeatureCollection' as const, features: [] }
}

function closeRing(coordinates: readonly Coordinate[]): Coordinate[] {
  if (coordinates.length < 3) return []
  const ring = coordinates.map((point) => ({ ...point }))
  const first = ring[0]
  const last = ring[ring.length - 1]
  if (first.latitude !== last.latitude || first.longitude !== last.longitude) ring.push({ ...first })
  return ring
}

function circlePolygon(center: Coordinate, radiusMeters: number): Coordinate[] {
  const points: Coordinate[] = []
  const earthRadius = 6_371_000
  const latitude = center.latitude * Math.PI / 180
  const longitude = center.longitude * Math.PI / 180
  const angularDistance = radiusMeters / earthRadius
  for (let index = 0; index <= 64; index += 1) {
    const bearing = 2 * Math.PI * index / 64
    const pointLatitude = Math.asin(
      Math.sin(latitude) * Math.cos(angularDistance) +
      Math.cos(latitude) * Math.sin(angularDistance) * Math.cos(bearing),
    )
    const pointLongitude = longitude + Math.atan2(
      Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(latitude),
      Math.cos(angularDistance) - Math.sin(latitude) * Math.sin(pointLatitude),
    )
    points.push({ latitude: pointLatitude * 180 / Math.PI, longitude: pointLongitude * 180 / Math.PI })
  }
  return points
}
