import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { BriefcaseBusiness, CarFront, CircleAlert, LoaderCircle, MapPin, Plus, Route as RouteIcon, UserRound } from 'lucide-react'
import { supabase } from '../lib/supabase'
import type { OrganizationRole } from '../organizations/organizationContext'
import { calculateOSRMRoutes, RoutingUnavailableError, type RoutingAlternative, type RoutingResult } from '../services/osrmRouting'
import './DispatchOperationsPage.css'

type VehicleRecord = {
  id: string
  fleet_id: string | null
  external_id: string
  registration_number: string
  display_name: string | null
  operational_status: 'active' | 'maintenance' | 'inactive'
  vehicle_type: string
}

type DriverRecord = {
  id: string
  external_id: string
  name: string
  license_status: 'valid' | 'expiring' | 'expired' | 'unknown'
  availability: 'available' | 'assigned' | 'unavailable'
}

type RouteRecord = {
  id: string
  name: string
  origin_name: string
  origin_latitude: number
  origin_longitude: number
  destination_name: string
  destination_latitude: number
  destination_longitude: number
  geometry: unknown
  distance_meters: number
  duration_seconds: number
  routing_provider: string
  alternatives: unknown
  restricted_zone_ids: string[]
  created_at: string
}

type DispatchJobRecord = {
  id: string
  title: string
  route_id: string
  vehicle_id: string
  driver_id: string
  status: 'scheduled' | 'assigned' | 'active' | 'completed' | 'cancelled'
  scheduled_at: string | null
  assigned_at: string | null
  started_at: string | null
  completed_at: string | null
  progress_percent: number
  deviation_detected: boolean
  exception_note: string | null
  created_at: string
}

type DispatchJobEventRecord = {
  id: number
  dispatch_job_id: string
  event_type: 'created' | 'assigned' | 'started' | 'progress_updated' | 'deviation_detected' | 'completed' | 'cancelled' | 'exception'
  message: string
  metadata: Record<string, unknown>
  created_at: string
}

type ActiveHazardRecord = {
  id: string
  title: string
  severity: string
  route_id: string | null
  dispatch_job_id: string | null
}

type RouteRestriction = {
  geofence_id: string
  name: string
  category: string
  severity: string
  color: string
  intersection_geometry: unknown
}

type RouteCheckState = {
  status: 'idle' | 'loading' | 'ready' | 'error'
  restrictions: RouteRestriction[]
  error?: string
}

type GeofenceRestrictionReference = {
  id: string
  name: string
  category: string
  applies_to_vehicle_id: string | null
  applies_to_fleet_id: string | null
  is_restricted: boolean
  enabled: boolean
  archived_at: string | null
}

type StopDraft = {
  name: string
  latitude: string
  longitude: string
  windowStart: string
  windowEnd: string
}

async function checkRouteRestrictions(
  organizationId: string,
  geometry: unknown,
  vehicleId: string | null,
  plannedAt: string | null,
): Promise<RouteRestriction[]> {
  if (!supabase) throw new Error('Supabase is not configured; route restrictions cannot be verified.')
  if (!geometry || typeof geometry !== 'object') throw new Error('The saved route has no usable geometry.')
  const { data, error } = await supabase.rpc('check_geofence_route_intersections', {
    p_organization_id: organizationId,
    p_route_geojson: geometry,
    p_vehicle_id: vehicleId,
    p_at: plannedAt ?? new Date().toISOString(),
  })
  if (error) throw error
  return (data ?? []) as RouteRestriction[]
}

function lineStringForRoute(coordinates: readonly { latitude: number; longitude: number }[]) {
  return {
    type: 'LineString',
    coordinates: coordinates.map((point) => [point.longitude, point.latitude]),
  }
}

function isoIfValid(localDateTime: string): string | null {
  if (!localDateTime) return null
  const date = new Date(localDateTime)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

function canDispatch(role: OrganizationRole): boolean {
  return role === 'owner' || role === 'admin' || role === 'dispatcher'
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
    return error.message
  }
  return 'The dispatch request could not be completed.'
}

function RouteRestrictionSummary({
  check,
  onRetry,
}: {
  check: RouteCheckState
  onRetry: () => void
}) {
  if (check.status === 'idle') return null
  if (check.status === 'loading') {
    return <div className="dispatch-route-check dispatch-route-check--loading"><LoaderCircle className="dispatch-spinner" size={14} />Checking configured route restrictions…</div>
  }
  if (check.status === 'error') {
    return (
      <div className="dispatch-route-check dispatch-route-check--error" role="alert">
        <CircleAlert size={14} />
        <span>Restriction check unavailable. Do not treat this route as clear. {check.error}</span>
        <button onClick={onRetry} type="button">Retry</button>
      </div>
    )
  }
  if (check.restrictions.length === 0) {
    return <div className="dispatch-route-check dispatch-route-check--clear" role="status">No configured active restriction intersection was found at the checked time. This is not a road-safety or closure guarantee.</div>
  }
  return (
    <div className="dispatch-route-check dispatch-route-check--warning" role="status">
      <strong>{check.restrictions.length} configured restriction intersection{check.restrictions.length === 1 ? '' : 's'}</strong>
      {check.restrictions.map((restriction) => (
        <span key={restriction.geofence_id}>{restriction.category.replaceAll('-', ' ')} · {restriction.name} · {restriction.severity}</span>
      ))}
      <small>Route geometry was checked; no route avoidance or automatic rerouting is applied.</small>
    </div>
  )
}

export function DispatchOperationsPage({
  organizationId,
  role,
  onOpenLiveMap,
}: {
  organizationId: string
  role: OrganizationRole
  onOpenLiveMap: () => void
}) {
  const [vehicles, setVehicles] = useState<VehicleRecord[]>([])
  const [drivers, setDrivers] = useState<DriverRecord[]>([])
  const [routes, setRoutes] = useState<RouteRecord[]>([])
  const [jobs, setJobs] = useState<DispatchJobRecord[]>([])
  const [jobEvents, setJobEvents] = useState<DispatchJobEventRecord[]>([])
  const [activeHazards, setActiveHazards] = useState<ActiveHazardRecord[]>([])
  const [geofenceRestrictions, setGeofenceRestrictions] = useState<GeofenceRestrictionReference[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [routing, setRouting] = useState(false)
  const [savingRoute, setSavingRoute] = useState(false)
  const [savingJob, setSavingJob] = useState(false)
  const [savingDriver, setSavingDriver] = useState(false)

  const [routeName, setRouteName] = useState('')
  const [originName, setOriginName] = useState('')
  const [originLat, setOriginLat] = useState('')
  const [originLng, setOriginLng] = useState('')
  const [destinationName, setDestinationName] = useState('')
  const [destinationLat, setDestinationLat] = useState('')
  const [destinationLng, setDestinationLng] = useState('')
  const [stopDrafts, setStopDrafts] = useState<StopDraft[]>([])
  const [routingResult, setRoutingResult] = useState<RoutingResult>()
  const [selectedAlternative, setSelectedAlternative] = useState(0)
  const [routeRestrictionCheck, setRouteRestrictionCheck] = useState<RouteCheckState>({
    status: 'idle',
    restrictions: [],
  })
  const [routeRestrictionRetry, setRouteRestrictionRetry] = useState(0)
  const [jobRouteRestrictionCheck, setJobRouteRestrictionCheck] = useState<RouteCheckState>({
    status: 'idle',
    restrictions: [],
  })
  const [jobRouteRestrictionRetry, setJobRouteRestrictionRetry] = useState(0)
  const [restrictionAcknowledged, setRestrictionAcknowledged] = useState(false)

  const [driverName, setDriverName] = useState('')
  const [driverExternalId, setDriverExternalId] = useState('')
  const [jobTitle, setJobTitle] = useState('')
  const [jobRouteId, setJobRouteId] = useState('')
  const [jobVehicleId, setJobVehicleId] = useState('')
  const [jobDriverId, setJobDriverId] = useState('')
  const [scheduledAt, setScheduledAt] = useState('')

  const manage = canDispatch(role)
  const availableVehicles = useMemo(
    () => vehicles.filter((vehicle) => vehicle.operational_status === 'active'),
    [vehicles],
  )
  const availableDrivers = useMemo(
    () => drivers.filter((driver) => driver.availability === 'available' &&
      driver.license_status !== 'expired' && driver.license_status !== 'unknown'),
    [drivers],
  )
  const routeRestrictionNames = (route: RouteRecord | undefined, vehicleId: string) => {
    if (!route) return []
    const assignedVehicle = vehicles.find((vehicle) => vehicle.id === vehicleId)
    return geofenceRestrictions.filter((zone) =>
      route.restricted_zone_ids?.includes(zone.id) &&
      zone.is_restricted &&
      zone.enabled &&
      !zone.archived_at &&
      (!zone.applies_to_vehicle_id || zone.applies_to_vehicle_id === vehicleId) &&
      (!zone.applies_to_fleet_id || zone.applies_to_fleet_id === assignedVehicle?.fleet_id),
    )
  }

  const reload = useCallback(async () => {
    if (!supabase) {
      setError('Supabase is not configured.')
      setLoading(false)
      return
    }
    setLoading(true)
    setError(undefined)
    const [vehicleResult, driverResult, routeResult, jobResult, eventResult, hazardResult, geofenceResult] = await Promise.all([
      supabase.from('vehicles').select('id, fleet_id, external_id, registration_number, display_name, operational_status, vehicle_type').eq('organization_id', organizationId).order('registration_number'),
      supabase.from('drivers').select('id, external_id, name, license_status, availability').eq('organization_id', organizationId).order('name'),
      supabase.from('transport_routes').select('id, name, origin_name, origin_latitude, origin_longitude, destination_name, destination_latitude, destination_longitude, geometry, distance_meters, duration_seconds, routing_provider, alternatives, restricted_zone_ids, created_at').eq('organization_id', organizationId).order('created_at', { ascending: false }),
      supabase.from('dispatch_jobs').select('id, title, route_id, vehicle_id, driver_id, status, scheduled_at, assigned_at, started_at, completed_at, progress_percent, deviation_detected, exception_note, created_at').eq('organization_id', organizationId).order('created_at', { ascending: false }),
      supabase.from('dispatch_job_events').select('id, dispatch_job_id, event_type, message, metadata, created_at').eq('organization_id', organizationId).order('created_at', { ascending: false }).limit(100),
      supabase.from('road_hazards').select('id,title,severity,route_id,dispatch_job_id').eq('organization_id', organizationId).eq('status', 'active').order('observed_at', { ascending: false }).limit(100),
      supabase.from('geofences_with_geojson').select('id,name,category,applies_to_vehicle_id,applies_to_fleet_id,is_restricted,enabled,archived_at').eq('organization_id', organizationId),
    ])
    const loadError = vehicleResult.error ?? driverResult.error ?? routeResult.error ?? jobResult.error ?? eventResult.error ?? hazardResult.error ?? geofenceResult.error
    if (loadError) setError(errorMessage(loadError))
    else {
      setVehicles((vehicleResult.data ?? []) as VehicleRecord[])
      setDrivers((driverResult.data ?? []) as DriverRecord[])
      setRoutes((routeResult.data ?? []) as RouteRecord[])
      setJobs((jobResult.data ?? []) as DispatchJobRecord[])
      setJobEvents((eventResult.data ?? []) as DispatchJobEventRecord[])
      setActiveHazards((hazardResult.data ?? []) as ActiveHazardRecord[])
      setGeofenceRestrictions((geofenceResult.data ?? []) as GeofenceRestrictionReference[])
    }
    setLoading(false)
  }, [organizationId])

  useEffect(() => {
    const timer = window.setTimeout(() => { void reload() }, 0)
    return () => window.clearTimeout(timer)
  }, [reload])

  useEffect(() => {
    if (!routingResult) return
    const active = { current: true }
    const selected = selectedAlternative === 0
      ? routingResult.geometry
      : routingResult.alternatives[selectedAlternative - 1]?.geometry
    if (!selected) {
      void Promise.resolve().then(() => {
        if (active.current) {
          setRouteRestrictionCheck({ status: 'error', restrictions: [], error: 'The selected route alternative is unavailable.' })
        }
      })
      return
    }
    void checkRouteRestrictions(
      organizationId,
      lineStringForRoute(selected),
      jobVehicleId || null,
      new Date().toISOString(),
    ).then((restrictions) => {
      if (active.current) setRouteRestrictionCheck({ status: 'ready', restrictions })
    }).catch((caught: unknown) => {
      if (active.current) {
        setRouteRestrictionCheck({ status: 'error', restrictions: [], error: errorMessage(caught) })
      }
    })
    return () => { active.current = false }
  }, [organizationId, routingResult, selectedAlternative, jobVehicleId, routeRestrictionRetry])

  useEffect(() => {
    if (!jobRouteId) return
    const active = { current: true }
    const route = routes.find((candidate) => candidate.id === jobRouteId)
    if (!route) {
      void Promise.resolve().then(() => {
        if (active.current) {
          setJobRouteRestrictionCheck({ status: 'error', restrictions: [], error: 'The selected saved route is unavailable.' })
        }
      })
      return () => { active.current = false }
    }
    const plannedAt = isoIfValid(scheduledAt)
    void checkRouteRestrictions(organizationId, route.geometry, jobVehicleId || null, plannedAt)
      .then((restrictions) => {
        if (active.current) setJobRouteRestrictionCheck({ status: 'ready', restrictions })
      }).catch((caught: unknown) => {
        if (active.current) {
          setJobRouteRestrictionCheck({ status: 'error', restrictions: [], error: errorMessage(caught) })
        }
      })
    return () => { active.current = false }
  }, [organizationId, jobRouteId, jobVehicleId, scheduledAt, routes, jobRouteRestrictionRetry])

  const addStop = () => setStopDrafts((current) => [
    ...current,
    { name: '', latitude: '', longitude: '', windowStart: '', windowEnd: '' },
  ])

  const updateStop = <K extends keyof StopDraft>(index: number, key: K, value: StopDraft[K]) => {
    setStopDrafts((current) => current.map((stop, stopIndex) =>
      stopIndex === index ? { ...stop, [key]: value } : stop,
    ))
  }

  const calculateRoute = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(undefined)
    setNotice(undefined)
    setRoutingResult(undefined)
    setRouteRestrictionCheck({ status: 'idle', restrictions: [] })
    const latitude = Number(originLat)
    const longitude = Number(originLng)
    const destinationLatitude = Number(destinationLat)
    const destinationLongitude = Number(destinationLng)
    if (!originName.trim() || !destinationName.trim()) {
      setError('Enter origin and destination names.')
      return
    }
    if (![latitude, longitude, destinationLatitude, destinationLongitude].every(Number.isFinite)) {
      setError('Enter valid origin and destination coordinates.')
      return
    }

    const points = [
      { latitude, longitude },
      ...stopDrafts.map((stop) => ({
        latitude: Number(stop.latitude),
        longitude: Number(stop.longitude),
      })),
      { latitude: destinationLatitude, longitude: destinationLongitude },
    ]
    if (stopDrafts.some((stop, index) =>
      !stop.name.trim() ||
      !Number.isFinite(points[index + 1].latitude) ||
      !Number.isFinite(points[index + 1].longitude),
    )) {
      setError('Complete every stop name and coordinate.')
      return
    }

    setRouting(true)
    try {
      const result = await calculateOSRMRoutes(points)
      setRoutingResult(result)
      setSelectedAlternative(0)
      setRouteRestrictionCheck({ status: 'loading', restrictions: [] })
      setNotice('A genuine OSRM route was calculated. Alternatives are shown only when the provider returns them.')
    } catch (caught) {
      setError(caught instanceof RoutingUnavailableError
        ? caught.message
        : errorMessage(caught))
    } finally {
      setRouting(false)
    }
  }

  const saveRoute = async () => {
    if (!supabase || !manage || !routingResult) return
    if (!routeName.trim()) {
      setError('Enter a route name before saving.')
      return
    }
    if (routeRestrictionCheck.status !== 'ready') {
      setError(routeRestrictionCheck.status === 'error'
        ? `Route restrictions could not be verified: ${routeRestrictionCheck.error ?? 'unknown error'}.`
        : 'Wait for the route restriction check to finish before saving.')
      return
    }
    setSavingRoute(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const selected = selectedAlternative === 0
        ? {
            geometry: routingResult.geometry,
            distanceMeters: routingResult.distanceMeters,
            durationSeconds: routingResult.durationSeconds,
          }
        : {
            geometry: routingResult.alternatives[selectedAlternative - 1].geometry,
            distanceMeters: routingResult.alternatives[selectedAlternative - 1].distanceMeters,
            durationSeconds: routingResult.alternatives[selectedAlternative - 1].durationSeconds,
          }
      const { data: savedRoute, error: routeError } = await supabase
        .from('transport_routes')
        .insert({
          organization_id: organizationId,
          name: routeName.trim(),
          origin_name: originName.trim(),
          origin_latitude: Number(originLat),
          origin_longitude: Number(originLng),
          destination_name: destinationName.trim(),
          destination_latitude: Number(destinationLat),
          destination_longitude: Number(destinationLng),
          geometry: {
            type: 'LineString',
            coordinates: selected.geometry.map((point) => [point.longitude, point.latitude]),
          },
          distance_meters: selected.distanceMeters,
          duration_seconds: selected.durationSeconds,
          routing_provider: routingResult.provider,
          alternatives: routingResult.alternatives,
          restricted_zone_ids: routeRestrictionCheck.restrictions.map((item) => item.geofence_id),
          created_by: (await supabase.auth.getUser()).data.user?.id,
        })
        .select('id')
        .single()
      if (routeError) throw routeError
      if (stopDrafts.length > 0) {
        const stopRows = stopDrafts.map((stop, index) => ({
          organization_id: organizationId,
          route_id: savedRoute.id,
          sequence_number: index + 1,
          name: stop.name.trim(),
          latitude: Number(stop.latitude),
          longitude: Number(stop.longitude),
          stop_window_start: stop.windowStart ? new Date(stop.windowStart).toISOString() : null,
          stop_window_end: stop.windowEnd ? new Date(stop.windowEnd).toISOString() : null,
        }))
        const { error: stopError } = await supabase.from('route_stops').insert(stopRows)
        if (stopError) throw stopError
      }
      setNotice(routeRestrictionCheck.restrictions.length
        ? `Route saved. ${routeRestrictionCheck.restrictions.length} active restriction intersection(s) are recorded for dispatcher review.`
        : 'Route saved. No active configured restrictions intersected it at the check time; this is not a road-safety or closure guarantee.')
      await reload()
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setSavingRoute(false)
    }
  }

  const createDriver = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!supabase || !manage) return
    if (!driverName.trim() || !driverExternalId.trim()) {
      setError('Enter the driver name and identifier.')
      return
    }
    setSavingDriver(true)
    setError(undefined)
    try {
      const { error: insertError } = await supabase.from('drivers').insert({
        organization_id: organizationId,
        external_id: driverExternalId.trim(),
        name: driverName.trim(),
        license_status: 'valid',
        availability: 'available',
      })
      if (insertError) throw insertError
      setDriverName('')
      setDriverExternalId('')
      setNotice('Driver registered and available.')
      await reload()
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setSavingDriver(false)
    }
  }

  const createJob = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!supabase || !manage) return
    if (!jobTitle.trim() || !jobRouteId || !jobVehicleId || !jobDriverId) {
      setError('Complete the job title, route, vehicle and driver fields.')
      return
    }
    if (scheduledAt && !isoIfValid(scheduledAt)) {
      setError('Enter a valid scheduled time before assigning this dispatch.')
      return
    }
    setSavingJob(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const selectedRoute = routes.find((route) => route.id === jobRouteId)
      if (!selectedRoute) throw new Error('The selected route is not available in this organization.')
      const routeRestrictions = await checkRouteRestrictions(
        organizationId,
        selectedRoute.geometry,
        jobVehicleId,
        isoIfValid(scheduledAt),
      )
      setJobRouteRestrictionCheck({ status: 'ready', restrictions: routeRestrictions })
      if (routeRestrictions.length > 0 && !restrictionAcknowledged) {
        throw new Error('Review and acknowledge the active route restriction warnings before creating this dispatch.')
      }
      const { error: routeUpdateError } = await supabase.from('transport_routes')
        .update({ restricted_zone_ids: routeRestrictions.map((item) => item.geofence_id) })
        .eq('organization_id', organizationId)
        .eq('id', selectedRoute.id)
      if (routeUpdateError) throw routeUpdateError
      const { data: userData } = await supabase.auth.getUser()
      const { error: insertError } = await supabase.from('dispatch_jobs').insert({
        organization_id: organizationId,
        route_id: jobRouteId,
        vehicle_id: jobVehicleId,
        driver_id: jobDriverId,
        title: jobTitle.trim(),
        status: scheduledAt ? 'scheduled' : 'assigned',
        scheduled_at: scheduledAt ? new Date(scheduledAt).toISOString() : null,
        assigned_at: new Date().toISOString(),
        created_by: userData.user?.id,
      })
      if (insertError) throw insertError
      setJobTitle('')
      setJobRouteId('')
      setJobVehicleId('')
      setJobDriverId('')
      setScheduledAt('')
      setRestrictionAcknowledged(false)
      setNotice(routeRestrictions.length
        ? `Transportation job created. ${routeRestrictions.length} intersecting restriction(s) were reviewed and remain visible in dispatch history.`
        : 'Transportation job created. No configured restriction intersection was found at the checked time; this is not a road-safety or closure guarantee.')
      await reload()
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setSavingJob(false)
    }
  }

  const transitionJob = async (job: DispatchJobRecord, status: DispatchJobRecord['status'], progress?: number) => {
    if (!supabase || !manage) return
    setError(undefined)
    try {
      const now = new Date().toISOString()
      const updates: Record<string, unknown> = {
        status,
        updated_at: now,
        ...(progress !== undefined ? { progress_percent: progress } : {}),
        ...(status === 'active' ? { started_at: now } : {}),
        ...(status === 'completed' ? { completed_at: now, progress_percent: 100 } : {}),
        ...(status === 'cancelled' ? { cancelled_at: now } : {}),
      }
      const { error: updateError } = await supabase
        .from('dispatch_jobs')
        .update(updates)
        .eq('id', job.id)
        .eq('organization_id', organizationId)
      if (updateError) throw updateError
      setNotice(`Dispatch job changed to ${status}.`)
      await reload()
    } catch (caught) {
      setError(errorMessage(caught))
    }
  }

  return (
    <div className="dispatch-page">
      <header className="dispatch-heading">
        <div>
          <span>OPERATIONS / DISPATCH</span>
          <h2>Route planning & dispatch</h2>
          <p>Plan a route, assign available resources, and monitor operational progress.</p>
        </div>
        <button className="dispatch-map-button" onClick={onOpenLiveMap} type="button">
          <MapPin size={15} /> Open Live Map
        </button>
      </header>

      {error && <div className="dispatch-alert dispatch-alert--error" role="alert"><CircleAlert size={16} />{error}</div>}
      {notice && <div className="dispatch-alert dispatch-alert--success" role="status">{notice}</div>}

      {loading ? (
        <div className="dispatch-state"><LoaderCircle className="dispatch-spinner" size={18} />Loading dispatch records…</div>
      ) : (
        <div className="dispatch-grid">
          <section className="dispatch-section" aria-labelledby="route-planning-title">
            <div className="dispatch-section-heading">
              <RouteIcon size={18} />
              <div><span>ROUTING</span><h3 id="route-planning-title">Plan a route</h3></div>
            </div>
            <form className="dispatch-route-form" onSubmit={calculateRoute}>
              <label>Route name<input value={routeName} onChange={(event) => setRouteName(event.target.value)} placeholder="North depot morning run" /></label>
              <div className="dispatch-form-grid">
                <label>Origin name<input value={originName} onChange={(event) => setOriginName(event.target.value)} placeholder="North depot" /></label>
                <label>Latitude<input type="number" step="any" value={originLat} onChange={(event) => setOriginLat(event.target.value)} placeholder="37.7850" /></label>
                <label>Longitude<input type="number" step="any" value={originLng} onChange={(event) => setOriginLng(event.target.value)} placeholder="-122.4090" /></label>
              </div>
              <div className="dispatch-form-grid">
                <label>Destination name<input value={destinationName} onChange={(event) => setDestinationName(event.target.value)} placeholder="Central delivery hub" /></label>
                <label>Latitude<input type="number" step="any" value={destinationLat} onChange={(event) => setDestinationLat(event.target.value)} placeholder="37.7750" /></label>
                <label>Longitude<input type="number" step="any" value={destinationLng} onChange={(event) => setDestinationLng(event.target.value)} placeholder="-122.4190" /></label>
              </div>
              <div className="dispatch-stops-heading">
                <span>Additional stops</span>
                <button type="button" onClick={addStop}><Plus size={14} /> Add stop</button>
              </div>
              {stopDrafts.map((stop, index) => (
                <div className="dispatch-stop-row" key={index}>
                  <label>Stop name<input value={stop.name} onChange={(event) => updateStop(index, 'name', event.target.value)} /></label>
                  <label>Latitude<input type="number" step="any" value={stop.latitude} onChange={(event) => updateStop(index, 'latitude', event.target.value)} /></label>
                  <label>Longitude<input type="number" step="any" value={stop.longitude} onChange={(event) => updateStop(index, 'longitude', event.target.value)} /></label>
                  <button type="button" onClick={() => setStopDrafts((current) => current.filter((_, stopIndex) => stopIndex !== index))}>Remove</button>
                </div>
              ))}
              <button className="dispatch-primary" disabled={routing} type="submit">
                {routing ? <LoaderCircle className="dispatch-spinner" size={15} /> : <RouteIcon size={15} />}
                {routing ? 'Calculating route…' : 'Calculate genuine route'}
              </button>
            </form>

            {routingResult && (
              <div className="dispatch-route-result">
                <strong>{routingResult.provider}</strong>
                <span>{(routingResult.distanceMeters / 1000).toFixed(2)} km · {Math.ceil(routingResult.durationSeconds / 60)} min</span>
                <div className="dispatch-alternatives" role="group" aria-label="Route alternatives">
                  <button className={selectedAlternative === 0 ? 'selected' : ''} onClick={() => {
                    setSelectedAlternative(0)
                    setRouteRestrictionCheck({ status: 'loading', restrictions: [] })
                  }} type="button">
                    Primary · {(routingResult.distanceMeters / 1000).toFixed(2)} km
                  </button>
                  {routingResult.alternatives.map((alternative: RoutingAlternative, index: number) => (
                    <button
                      className={selectedAlternative === index + 1 ? 'selected' : ''}
                      key={`${alternative.name}-${index}`}
                      onClick={() => {
                        setSelectedAlternative(index + 1)
                        setRouteRestrictionCheck({ status: 'loading', restrictions: [] })
                      }}
                      type="button"
                    >
                      {alternative.name} · {(alternative.distanceMeters / 1000).toFixed(2)} km
                    </button>
                  ))}
                </div>
                <p>Live traffic and road closure status are unavailable. This route is road geometry and travel-time estimation only.</p>
                <RouteRestrictionSummary check={routeRestrictionCheck}
                  onRetry={() => {
                    setRouteRestrictionCheck({ status: 'loading', restrictions: [] })
                    setRouteRestrictionRetry((value) => value + 1)
                  }} />
                <button className="dispatch-primary" disabled={savingRoute || routeRestrictionCheck.status === 'loading' || routeRestrictionCheck.status === 'error'} onClick={() => void saveRoute()} type="button">
                  {savingRoute ? <LoaderCircle className="dispatch-spinner" size={15} /> : null}
                  Save selected route
                </button>
              </div>
            )}
          </section>

          <div className="dispatch-secondary">
            <section className="dispatch-section" aria-labelledby="driver-title">
              <div className="dispatch-section-heading">
                <UserRound size={18} />
                <div><span>PEOPLE</span><h3 id="driver-title">Register a driver</h3></div>
              </div>
              <form className="dispatch-small-form" onSubmit={createDriver}>
                <label>Name<input value={driverName} onChange={(event) => setDriverName(event.target.value)} /></label>
                <label>Driver ID<input value={driverExternalId} onChange={(event) => setDriverExternalId(event.target.value)} /></label>
                <button className="dispatch-primary" disabled={savingDriver} type="submit">
                  {savingDriver ? <LoaderCircle className="dispatch-spinner" size={15} /> : <Plus size={15} />}
                  Register driver
                </button>
              </form>
            </section>

            <section className="dispatch-section" aria-labelledby="job-title">
              <div className="dispatch-section-heading">
                <BriefcaseBusiness size={18} />
                <div><span>OPERATIONS</span><h3 id="job-title">Create dispatch job</h3></div>
              </div>
              <form className="dispatch-small-form" onSubmit={createJob}>
                <label>Job title<input value={jobTitle} onChange={(event) => setJobTitle(event.target.value)} /></label>
                <label>Route<select value={jobRouteId} onChange={(event) => {
                  setJobRouteId(event.target.value)
                  setJobRouteRestrictionCheck(event.target.value
                    ? { status: 'loading', restrictions: [] }
                    : { status: 'idle', restrictions: [] })
                  setRestrictionAcknowledged(false)
                }}><option value="">Choose route</option>{routes.map((route) => <option key={route.id} value={route.id}>{route.name}</option>)}</select></label>
                {jobRouteId && (
                  <>
                    <RouteRestrictionSummary check={jobRouteRestrictionCheck}
                      onRetry={() => {
                        setJobRouteRestrictionCheck({ status: 'loading', restrictions: [] })
                        setJobRouteRestrictionRetry((value) => value + 1)
                      }} />
                    {jobRouteRestrictionCheck.status === 'ready' && jobRouteRestrictionCheck.restrictions.length > 0 && (
                      <label className="dispatch-restriction-acknowledgement">
                        <input checked={restrictionAcknowledged} onChange={(event) => setRestrictionAcknowledged(event.target.checked)} type="checkbox" />
                        I reviewed these active restriction intersections. This does not imply the route avoids them.
                      </label>
                    )}
                  </>
                )}
                {jobRouteId && (
                  <div className="dispatch-hazard-context" role="status">
                    <strong>Linked active hazards</strong>
                    {activeHazards.filter((hazard) => hazard.route_id === jobRouteId).length
                      ? activeHazards.filter((hazard) => hazard.route_id === jobRouteId).map((hazard) => (
                        <span key={hazard.id}>{hazard.severity.toUpperCase()} · {hazard.title}</span>
                      ))
                      : <span>No active hazard records are linked to this route.</span>}
                    <small>Only explicitly linked records are shown. Nearby hazards and automatic route avoidance are not inferred.</small>
                  </div>
                )}
                <label>Vehicle<select value={jobVehicleId} onChange={(event) => {
                  setJobVehicleId(event.target.value)
                  setJobRouteRestrictionCheck(jobRouteId
                    ? { status: 'loading', restrictions: [] }
                    : { status: 'idle', restrictions: [] })
                  setRestrictionAcknowledged(false)
                }}><option value="">Choose active vehicle</option>{availableVehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.registration_number}</option>)}</select></label>
                <label>Driver<select value={jobDriverId} onChange={(event) => setJobDriverId(event.target.value)}><option value="">Choose available driver</option>{availableDrivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.name}</option>)}</select></label>
                <label>Scheduled time<input type="datetime-local" value={scheduledAt} onChange={(event) => {
                  setScheduledAt(event.target.value)
                  setJobRouteRestrictionCheck(jobRouteId
                    ? { status: 'loading', restrictions: [] }
                    : { status: 'idle', restrictions: [] })
                  setRestrictionAcknowledged(false)
                }} /></label>
                <button className="dispatch-primary" disabled={savingJob || jobRouteRestrictionCheck.status === 'loading' || jobRouteRestrictionCheck.status === 'error' || (jobRouteRestrictionCheck.restrictions.length > 0 && !restrictionAcknowledged)} type="submit">
                  {savingJob ? <LoaderCircle className="dispatch-spinner" size={15} /> : <CarFront size={15} />}
                  Create job
                </button>
              </form>
            </section>
          </div>

          <section className="dispatch-section dispatch-history" aria-labelledby="dispatch-history-title">
            <div className="dispatch-section-heading">
              <BriefcaseBusiness size={18} />
              <div><span>TRIPS</span><h3 id="dispatch-history-title">Dispatch history</h3></div>
            </div>
            {jobs.length === 0 ? (
              <div className="dispatch-state">No transportation jobs have been created.</div>
            ) : (
              <div className="dispatch-job-list">
                {jobs.map((job) => {
                  const route = routes.find((item) => item.id === job.route_id)
                  const vehicle = vehicles.find((item) => item.id === job.vehicle_id)
                  const driver = drivers.find((item) => item.id === job.driver_id)
                  const linkedHazards = activeHazards.filter((hazard) =>
                    hazard.route_id === job.route_id || hazard.dispatch_job_id === job.id,
                  )
                  const linkedRestrictions = routeRestrictionNames(route, job.vehicle_id)
                  return (
                    <article className="dispatch-job-row" key={job.id}>
                      <div className="dispatch-job-main">
                        <strong>{job.title}</strong>
                        <span>{route?.name ?? 'Unknown route'} · {vehicle?.registration_number ?? 'Unknown vehicle'} · {driver?.name ?? 'Unknown driver'}</span>
                        {linkedHazards.length > 0 && (
                          <div className="dispatch-hazard-context" role="status">
                            <strong>Active linked hazards</strong>
                            {linkedHazards.map((hazard) => (
                              <span key={hazard.id}>{hazard.severity.toUpperCase()} · {hazard.title}</span>
                            ))}
                            <small>No automatic rerouting is applied.</small>
                          </div>
                        )}
                        {linkedRestrictions.length > 0 && (
                          <div className="dispatch-route-restrictions" role="status">
                            <strong>Configured restriction intersections</strong>
                            {linkedRestrictions.map((zone) => (
                              <span key={zone.id}>{zone.category.replaceAll('-', ' ')} · {zone.name}</span>
                            ))}
                            <small>Recorded when this dispatch was planned. The route has not been automatically altered.</small>
                          </div>
                        )}
                      </div>
                      <span className={`dispatch-status dispatch-status--${job.status}`}>{job.status}</span>
                      {manage && job.status !== 'completed' && job.status !== 'cancelled' && (
                        <div className="dispatch-job-actions">
                          {(job.status === 'scheduled' || job.status === 'assigned') && <button onClick={() => void transitionJob(job, 'active')} type="button">Start</button>}
                          {job.status === 'active' && <button onClick={() => void transitionJob(job, 'active', 50)} type="button">Mark 50%</button>}
                          <button onClick={() => void transitionJob(job, 'completed')} type="button">Complete</button>
                          <button className="dispatch-cancel" onClick={() => void transitionJob(job, 'cancelled')} type="button">Cancel</button>
                        </div>
                      )}
                      {jobEvents.some((event) => event.dispatch_job_id === job.id) && (
                        <div className="dispatch-event-history">
                          <strong>Event history</strong>
                          {jobEvents
                            .filter((event) => event.dispatch_job_id === job.id)
                            .map((event) => (
                              <div className="dispatch-event-row" key={event.id}>
                                <span>{event.event_type.replaceAll('_', ' ')}</span>
                                <p>{event.message}</p>
                                <time dateTime={event.created_at}>{new Date(event.created_at).toLocaleString()}</time>
                              </div>
                            ))}
                        </div>
                      )}
                    </article>
                  )
                })}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  )
}
