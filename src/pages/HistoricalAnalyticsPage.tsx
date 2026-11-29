import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Database,
  Gauge,
  LoaderCircle,
  MapPin,
  RefreshCw,
  ShieldAlert,
  Truck,
} from 'lucide-react'
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { HistoricalOperationalAnalyticsService } from '../analytics/historicalOperationalAnalytics'
import { createHistoricalAnalyticsQuery } from '../analytics/historicalAnalyticsDashboard'
import { supabase } from '../lib/supabase'
import { SupabaseTelemetryHistoryRepository } from '../telemetry/supabaseTelemetryHistory'
import type { HistoricalTelemetryPage } from '../telemetry/telemetryHistory'
import type { HistoricalOperationalAnalytics } from '../analytics/historicalOperationalAnalytics'
import './HistoricalAnalyticsPage.css'

type FleetRecord = {
  id: string
  name: string
}

type VehicleRecord = {
  id: string
  fleet_id: string
  external_id: string
  registration_number: string
  display_name: string | null
}

type PageData = {
  page: HistoricalTelemetryPage
  analytics: HistoricalOperationalAnalytics
}

type Props = {
  organizationId: string
}

const pageSizeOptions = [50, 100, 250]
const analyticsService = new HistoricalOperationalAnalyticsService()

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
    return error.message
  }
  return 'An unexpected historical analytics error occurred.'
}

function dateInputValue(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function initialDateRange(): { from: string; to: string } {
  const to = new Date()
  const from = new Date(to)
  from.setUTCDate(from.getUTCDate() - 6)
  return { from: dateInputValue(from), to: dateInputValue(to) }
}

async function loadOrganizationRecords(
  organizationId: string,
): Promise<{ fleets: FleetRecord[]; vehicles: VehicleRecord[] }> {
  if (!supabase) {
    throw new Error('Supabase is not configured. Set the frontend Supabase environment variables to load historical records.')
  }

  const [fleetResult, vehicleResult] = await Promise.all([
    supabase
      .from('fleets')
      .select('id, name')
      .eq('organization_id', organizationId)
      .order('name', { ascending: true }),
    supabase
      .from('vehicles')
      .select('id, fleet_id, external_id, registration_number, display_name')
      .eq('organization_id', organizationId)
      .order('registration_number', { ascending: true }),
  ])
  if (fleetResult.error) throw fleetResult.error
  if (vehicleResult.error) throw vehicleResult.error
  return { fleets: fleetResult.data, vehicles: vehicleResult.data }
}

export function HistoricalAnalyticsPage({ organizationId }: Props) {
  const [fleets, setFleets] = useState<FleetRecord[]>([])
  const [vehicles, setVehicles] = useState<VehicleRecord[]>([])
  const [referenceLoading, setReferenceLoading] = useState(true)
  const [referenceError, setReferenceError] = useState<string | null>(null)
  const [referenceRetry, setReferenceRetry] = useState(0)
  const [range, setRange] = useState(initialDateRange)
  const [fleetId, setFleetId] = useState('')
  const [vehicleId, setVehicleId] = useState('')
  const [pageNumber, setPageNumber] = useState(1)
  const [pageSize, setPageSize] = useState(100)
  const [requestRetry, setRequestRetry] = useState(0)
  const [pageData, setPageData] = useState<PageData | null>(null)
  const [queryLoading, setQueryLoading] = useState(true)
  const [requestError, setRequestError] = useState<string | null>(null)

  const visibleVehicles = useMemo(
    () => vehicles.filter((vehicle) => !fleetId || vehicle.fleet_id === fleetId),
    [fleetId, vehicles],
  )
  const vehicleFilterRecords = useMemo(
    () => vehicles.map((vehicle) => ({ externalId: vehicle.external_id, fleetId: vehicle.fleet_id })),
    [vehicles],
  )
  const preparedQuery = useMemo(() => {
    try {
      return {
        query: createHistoricalAnalyticsQuery(
          organizationId,
          range.from,
          range.to,
          vehicleFilterRecords,
          fleetId,
          vehicleId,
          pageNumber,
          pageSize,
        ),
        error: null,
      }
    } catch (error) {
      return { query: null, error: errorMessage(error) }
    }
  }, [
    fleetId,
    organizationId,
    pageNumber,
    pageSize,
    range.from,
    range.to,
    vehicleFilterRecords,
    vehicleId,
  ])

  useEffect(() => {
    let active = true
    void loadOrganizationRecords(organizationId)
      .then((records) => {
        if (!active) return
        setFleets(records.fleets)
        setVehicles(records.vehicles)
      })
      .catch((error: unknown) => {
        if (active) setReferenceError(errorMessage(error))
      })
      .finally(() => {
        if (active) setReferenceLoading(false)
      })
    return () => { active = false }
  }, [organizationId, referenceRetry])

  useEffect(() => {
    const query = preparedQuery.query
    if (referenceLoading || referenceError || !query) return
    let active = true
    const repository = new SupabaseTelemetryHistoryRepository(supabase)
    void repository.retrieve(query)
      .then((page) => {
        if (!active) return
        const analytics = analyticsService.analyze({
          organizationId,
          fromTimestampMs: query.fromTimestampMs,
          toTimestampMs: query.toTimestampMs,
          ...(query.vehicleIds === undefined ? {} : { vehicleIds: query.vehicleIds }),
          pages: [page],
        })
        setPageData({ page, analytics })
        setRequestError(null)
        setQueryLoading(false)
      })
      .catch((error: unknown) => {
        if (!active) return
        setRequestError(errorMessage(error))
        setQueryLoading(false)
      })
    return () => { active = false }
  }, [
    organizationId,
    preparedQuery,
    referenceError,
    referenceLoading,
    requestRetry,
  ])

  const startQuery = () => {
    setPageData(null)
    setRequestError(null)
    setQueryLoading(true)
  }

  const changeRange = (key: 'from' | 'to', value: string) => {
    startQuery()
    setRange((current) => ({ ...current, [key]: value }))
    setPageNumber(1)
  }

  const changeFleet = (value: string) => {
    startQuery()
    setFleetId(value)
    setVehicleId('')
    setPageNumber(1)
  }

  const changeVehicle = (value: string) => {
    startQuery()
    setVehicleId(value)
    setPageNumber(1)
  }

  const retryReferenceRecords = () => {
    setReferenceLoading(true)
    setReferenceError(null)
    startQuery()
    setReferenceRetry((value) => value + 1)
  }

  const queryError = preparedQuery.error ?? requestError
  const totalPages = pageData
    ? Math.max(1, Math.ceil(pageData.page.totalCount / pageData.page.pageSize))
    : 1
  const analytics = pageData?.analytics
  const currentPage = pageData?.page
  const meanObservedSpeed = analytics && analytics.observedFacts.observationCount > 0
    ? analytics.observedFacts.vehicles.reduce(
      (total, vehicle) => total + vehicle.meanObservedSpeedKph * vehicle.observationCount,
      0,
    ) / analytics.observedFacts.observationCount
    : null
  const maximumObservedSpeed = analytics && analytics.observedFacts.vehicles.length > 0
    ? Math.max(...analytics.observedFacts.vehicles.map((vehicle) => vehicle.maximumObservedSpeedKph))
    : null
  const resultCoverage = currentPage && currentPage.totalCount > 0
    ? Math.round((currentPage.retrievedCount / currentPage.totalCount) * 100)
    : 100
  const vehicleByExternalId = useMemo(
    () => new Map(vehicles.map((vehicle) => [vehicle.external_id, vehicle])),
    [vehicles],
  )

  return (
    <section className="historical-page">
      <header className="historical-heading">
        <div>
          <span className="historical-overline">FLEET OPERATIONS / RETAINED TELEMETRY</span>
          <h2>Historical analytics</h2>
          <p>Explore persisted observations for registered vehicles in this organization.</p>
        </div>
        <span className="historical-readonly-badge"><Database size={13} /> READ-ONLY HISTORY</span>
      </header>

      <section className="historical-filter-panel" aria-label="Historical analytics filters">
        <div className="historical-filter-heading">
          <div><CalendarDays size={15} /><strong>Query scope</strong></div>
          <span>Dates are interpreted in UTC</span>
        </div>
        <div className="historical-filter-grid">
          <label>
            <span>From date</span>
            <input aria-label="From date" type="date" value={range.from} onChange={(event) => changeRange('from', event.target.value)} />
          </label>
          <label>
            <span>To date</span>
            <input aria-label="To date" type="date" value={range.to} onChange={(event) => changeRange('to', event.target.value)} />
          </label>
          <label>
            <span>Fleet</span>
            <select aria-label="Fleet filter" value={fleetId} onChange={(event) => changeFleet(event.target.value)} disabled={referenceLoading}>
              <option value="">All fleets</option>
              {fleets.map((fleet) => <option key={fleet.id} value={fleet.id}>{fleet.name}</option>)}
            </select>
          </label>
          <label>
            <span>Registered vehicle</span>
            <select aria-label="Vehicle filter" value={vehicleId} onChange={(event) => changeVehicle(event.target.value)} disabled={referenceLoading}>
              <option value="">All vehicles</option>
              {visibleVehicles.map((vehicle) => (
                <option key={vehicle.id} value={vehicle.external_id}>
                  {vehicle.registration_number} {vehicle.display_name ? `· ${vehicle.display_name}` : ''}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Rows per page</span>
            <select
              aria-label="Rows per page"
              value={pageSize}
              onChange={(event) => { startQuery(); setPageSize(Number(event.target.value)); setPageNumber(1) }}
            >
              {pageSizeOptions.map((size) => <option key={size} value={size}>{size}</option>)}
            </select>
          </label>
        </div>
        {referenceError && (
          <div className="historical-error" role="alert">
            <AlertTriangle size={17} />
            <span><strong>Unable to load organization filters.</strong> {referenceError}</span>
            <button type="button" onClick={retryReferenceRecords}><RefreshCw size={13} /> Retry</button>
          </div>
        )}
      </section>

      {referenceLoading && (
        <div className="historical-state" role="status"><LoaderCircle size={19} className="historical-spinner" /> Loading organization fleets and vehicles…</div>
      )}
      {!referenceLoading && !referenceError && queryLoading && !queryError && (
        <div className="historical-state" role="status"><LoaderCircle size={19} className="historical-spinner" /> Retrieving organization telemetry…</div>
      )}
      {!referenceLoading && !referenceError && queryError && (
        <div className="historical-error historical-error--standalone" role="alert">
          <AlertTriangle size={18} />
          <span><strong>Historical query failed.</strong> {queryError}</span>
          <button type="button" onClick={() => { startQuery(); setRequestRetry((value) => value + 1) }}><RefreshCw size={13} /> Retry</button>
        </div>
      )}
      {!referenceLoading && !referenceError && !queryLoading && !queryError && currentPage && analytics && (
        <>
          {currentPage.totalCount === 0 ? (
            <div className="historical-empty" role="status">
              <div><Database size={20} /></div>
              <strong>No historical observations found</strong>
              <p>No persisted telemetry matches this organization, date range and filter selection. This does not indicate that vehicles were inactive.</p>
            </div>
          ) : (
            <>
              {!analytics.pagination.complete && (
                <div className="historical-incomplete" role="status">
                  <AlertTriangle size={16} />
                  <span>
                    <strong>Partial result set.</strong> Metrics and charts below describe the current page only
                    ({currentPage.retrievedCount.toLocaleString()} of {currentPage.totalCount.toLocaleString()} matching rows loaded).
                    Use pagination to inspect other pages; no full-range averages are inferred.
                  </span>
                </div>
              )}

              <div className="historical-metric-grid" aria-label="Historical telemetry summary">
                <Metric icon={<Database size={16} />} label="Valid observations" value={analytics.observedFacts.observationCount.toLocaleString()} detail={`of ${currentPage.totalCount.toLocaleString()} matching database rows`} />
                <Metric icon={<Gauge size={16} />} label="Mean observed speed" value={meanObservedSpeed === null ? '—' : `${meanObservedSpeed.toFixed(1)} km/h`} detail="Arithmetic mean of valid samples on this page" />
                <Metric icon={<Truck size={16} />} label="Maximum observed speed" value={maximumObservedSpeed === null ? '—' : `${maximumObservedSpeed.toFixed(1)} km/h`} detail="Highest valid sample on this page" />
                <Metric icon={<Clock3 size={16} />} label="Result-set coverage" value={`${resultCoverage}%`} detail={`${currentPage.retrievedCount.toLocaleString()} rows fetched · page ${currentPage.page} of ${totalPages}`} />
              </div>

              <div className="historical-section-heading">
                <div><h3>Observed operational activity</h3><p>Facts computed only from valid observations on the selected page.</p></div>
                <span>{analytics.observedFacts.observationCount.toLocaleString()} observations</span>
              </div>
              <div className="historical-activity-grid">
                <section className="historical-panel historical-chart-panel">
                  <PanelHeading title="Observation activity" detail="Observed samples per 15-minute bucket · no empty intervals are filled" />
                  {analytics.observedFacts.activityBuckets.length > 0 ? (
                    <div className="historical-chart">
                      <ResponsiveContainer width="100%" height="100%">
                        <ComposedChart data={analytics.observedFacts.activityBuckets} margin={{ top: 8, right: 12, bottom: 3, left: -18 }}>
                          <CartesianGrid stroke="#2b2c30" strokeDasharray="3 4" vertical={false} />
                          <XAxis dataKey="startAtMs" tickFormatter={formatTime} stroke="#777980" tickLine={false} axisLine={false} fontSize={10} minTickGap={28} />
                          <YAxis yAxisId="count" allowDecimals={false} stroke="#777980" tickLine={false} axisLine={false} fontSize={10} />
                          <YAxis yAxisId="vehicles" orientation="right" allowDecimals={false} stroke="#777980" tickLine={false} axisLine={false} fontSize={10} />
                          <Tooltip
                            labelFormatter={(value) => new Date(Number(value)).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'}
                            formatter={(value, name) => [String(value), String(name)]}
                            contentStyle={{ background: '#202124', border: '1px solid #38393d', borderRadius: 6, color: '#e5e3df', fontSize: 11 }}
                          />
                          <Legend wrapperStyle={{ color: '#9b9da2', fontSize: 10 }} />
                          <Bar yAxisId="count" dataKey="simulatedObservationCount" name="Simulation" stackId="observations" fill="#db9258" radius={[2, 2, 0, 0]} />
                          <Bar yAxisId="count" dataKey="realObservationCount" name="GPS / telematics" stackId="observations" fill="#7399ad" />
                          <Line yAxisId="vehicles" dataKey="vehiclesObserved" name="Vehicles observed" stroke="#a8c6b0" strokeWidth={2} dot={false} />
                        </ComposedChart>
                      </ResponsiveContainer>
                    </div>
                  ) : <ChartEmpty>No valid observations are available for this page.</ChartEmpty>}
                </section>

                <section className="historical-panel historical-quality-panel">
                  <PanelHeading title="Data quality" detail="Record quality is not a measure of vehicle activity" />
                  <QualityRow icon={<Clock3 size={14} />} label="Stale observations" value={analytics.dataQuality.staleObservationCount} detail="Historical samples flagged stale or delayed" />
                  <QualityRow icon={<RefreshCw size={14} />} label="Delayed / out of order" value={currentPage.delayedCount} detail="Retained with a warning; excluded from some estimates" />
                  <QualityRow icon={<AlertTriangle size={14} />} label="Invalid records" value={currentPage.invalidCount} detail="Could not be normalized for analytics" />
                  <QualityRow icon={<MapPin size={14} />} label="Observed gaps" value={analytics.dataQuality.observedGaps.length} detail="Long intervals between samples; not proof of missing readings" />
                  <QualityRow icon={<Clock3 size={14} />} label="Expected missing readings" value="Unknown" detail="No provider sampling schedule is stored" />
                  <div className="historical-quality-note">
                    <ShieldAlert size={14} />
                    <span>Exact missing-observation counts are unavailable because providers’ expected sampling schedules are not stored.</span>
                  </div>
                </section>
              </div>

              <section className="historical-panel historical-timeline-panel">
                <PanelHeading title="Vehicle activity timeline" detail="Bars show first-to-last observed sample span, not continuous operation" />
                {analytics.observedFacts.vehicles.length > 0 ? (
                  <div className="historical-timeline-list">
                    {analytics.observedFacts.vehicles.map((vehicle) => {
                      const record = vehicleByExternalId.get(vehicle.vehicleId)
                      const duration = Math.max(1, analytics.range.toTimestampMs - analytics.range.fromTimestampMs)
                      const left = Math.max(0, Math.min(100, ((vehicle.firstObservedAtMs - analytics.range.fromTimestampMs) / duration) * 100))
                      const width = Math.max(1, Math.min(100 - left, ((vehicle.lastObservedAtMs - vehicle.firstObservedAtMs) / duration) * 100))
                      return (
                        <div className="historical-timeline-row" key={vehicle.vehicleId}>
                          <div className="historical-timeline-vehicle">
                            <strong>{record?.registration_number ?? vehicle.vehicleId}</strong>
                            <span>{record?.display_name || 'Registered vehicle'} · {vehicle.observationCount} observations</span>
                          </div>
                          <div className="historical-track" aria-label={`${vehicle.observationCount} observations between ${formatDateTime(vehicle.firstObservedAtMs)} and ${formatDateTime(vehicle.lastObservedAtMs)}`}>
                            <span style={{ left: `${left}%`, width: `${width}%` }} />
                          </div>
                          <div className="historical-timeline-times">
                            <span>{formatDateTime(vehicle.firstObservedAtMs)}</span>
                            <span>{formatDateTime(vehicle.lastObservedAtMs)}</span>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : <ChartEmpty>No vehicle activity can be derived from this page.</ChartEmpty>}
              </section>

              <section className="historical-estimates">
                <div className="historical-section-heading">
                  <div><h3>Heuristic estimates</h3><p>Separated from observed facts; not confirmed operational events.</p></div>
                  <span>UNVALIDATED ESTIMATES</span>
                </div>
                <div className="historical-estimate-grid">
                  <div className="historical-estimate-card">
                    <div className="historical-estimate-icon"><MapPin size={15} /></div>
                    <span className="historical-estimate-label">Straight-line displacement</span>
                    <strong>{analytics.heuristicEstimates.straightLineDisplacements.filter((item) => item.meters !== null).length} vehicle estimates</strong>
                    <p>Lower-bound estimate only—not traveled road distance. GPS accuracy, source continuity and sample spacing limit eligible segments.</p>
                    {analytics.heuristicEstimates.straightLineDisplacements.some((item) => item.meters !== null) && (
                      <ul>
                        {analytics.heuristicEstimates.straightLineDisplacements.filter((item) => item.meters !== null).slice(0, 5).map((item) => (
                          <li key={item.vehicleId}>
                            <span>{vehicleByExternalId.get(item.vehicleId)?.registration_number ?? item.vehicleId}</span>
                            <b>{((item.meters ?? 0) / 1000).toFixed(2)} km lower bound</b>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <div className="historical-estimate-card">
                    <div className="historical-estimate-icon historical-estimate-icon--amber"><AlertTriangle size={15} /></div>
                    <span className="historical-estimate-label">Speed-delta event candidates</span>
                    <strong>{analytics.heuristicEstimates.speedDeltaEvents.length} heuristic candidates</strong>
                    <p>Speed-change threshold estimates only. Candidates are not confirmed braking events, driver violations, or disciplinary findings.</p>
                    {analytics.heuristicEstimates.speedDeltaEvents.length > 0 && (
                      <ul>
                        {analytics.heuristicEstimates.speedDeltaEvents.slice(0, 5).map((event) => (
                          <li key={`${event.fromDatabaseId}-${event.toDatabaseId}`}>
                            <span>{vehicleByExternalId.get(event.vehicleId)?.registration_number ?? event.vehicleId}</span>
                            <b>{event.type === 'harsh-braking-candidate' ? 'Braking candidate' : 'Acceleration candidate'}</b>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </section>

              {!analytics.pagination.complete && currentPage.totalCount > 0 && (
                <nav className="historical-pagination" aria-label="Historical observation pages">
                  <span>Showing page {currentPage.page} of {totalPages} · {currentPage.totalCount.toLocaleString()} matching rows</span>
                  <div>
                    <button type="button" onClick={() => { startQuery(); setPageNumber((value) => Math.max(1, value - 1)) }} disabled={pageNumber <= 1} aria-label="Previous page"><ChevronLeft size={16} /> Previous</button>
                    <button type="button" onClick={() => { startQuery(); setPageNumber((value) => Math.min(totalPages, value + 1)) }} disabled={pageNumber >= totalPages} aria-label="Next page">Next <ChevronRight size={16} /></button>
                  </div>
                </nav>
              )}
            </>
          )}
        </>
      )}
    </section>
  )
}

function Metric({ icon, label, value, detail }: { icon: React.ReactNode; label: string; value: string; detail: string }) {
  return (
    <article className="historical-metric">
      <div className="historical-metric-top"><span>{icon}</span><small>{label}</small></div>
      <strong>{value}</strong>
      <p>{detail}</p>
    </article>
  )
}

function PanelHeading({ title, detail }: { title: string; detail: string }) {
  return <header className="historical-panel-heading"><div><h4>{title}</h4><p>{detail}</p></div></header>
}

function QualityRow({ icon, label, value, detail }: { icon: React.ReactNode; label: string; value: number | string; detail: string }) {
  return (
    <div className="historical-quality-row">
      <span className="historical-quality-icon">{icon}</span>
      <div><strong>{label}</strong><small>{detail}</small></div>
      <b>{typeof value === 'number' ? value.toLocaleString() : value}</b>
    </div>
  )
}

function ChartEmpty({ children }: { children: string }) {
  return <div className="historical-chart-empty"><Database size={18} /><span>{children}</span></div>
}

function formatTime(value: number): string {
  return new Intl.DateTimeFormat('en', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(value)
}

function formatDateTime(value: number): string {
  return new Intl.DateTimeFormat('en', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(value)
}
