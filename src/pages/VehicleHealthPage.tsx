import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import {
  Activity,
  AlertTriangle,
  CircleAlert,
  ClipboardCheck,
  Fuel,
  Gauge,
  LoaderCircle,
  RefreshCw,
  Save,
  ShieldCheck,
  Thermometer,
  Wind,
} from 'lucide-react'
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import {
  DEFAULT_VEHICLE_HEALTH_THRESHOLDS,
  validateVehicleHealthThresholds,
  type HealthStatus,
  type VehicleHealthReadings,
  type VehicleHealthThresholds,
} from '../health/vehicleHealthEngine'
import { createSupabaseVehicleHealthService } from '../health/supabaseVehicleHealthStore'
import type {
  VehicleHealthAssessmentRecord,
  VehicleHealthVehicle,
} from '../health/vehicleHealthService'
import { VEHICLE_HEALTH_HISTORY_PAGE_SIZE } from '../health/vehicleHealthService'
import type { OrganizationRole } from '../organizations/organizationContext'
import './VehicleHealthPage.css'

type VehicleHealthPageProps = {
  organizationId: string
  userId: string
  role: OrganizationRole
}

type ThresholdForm = Record<ThresholdField, string>
type ThresholdField =
  | 'engineTemperatureWarningC'
  | 'engineTemperatureCriticalC'
  | 'engineRpmMin'
  | 'engineRpmMax'
  | 'tyrePressureMinKpa'
  | 'tyrePressureMaxKpa'
  | 'tyreUnevenDeltaKpa'
  | 'fuelLowPercent'
  | 'fuelDropPercentPerHour'
  | 'maxSpeedKph'
  | 'maxSpeedDeltaKphPerMinute'
  | 'staleAfterSeconds'

type TrendKind = 'score' | 'temperature' | 'fuel' | 'tyres'

const thresholdFields: { key: ThresholdField; label: string; unit: string; step: string }[] = [
  { key: 'engineTemperatureWarningC', label: 'Engine temperature warning', unit: '°C', step: '1' },
  { key: 'engineTemperatureCriticalC', label: 'Engine temperature critical', unit: '°C', step: '1' },
  { key: 'engineRpmMin', label: 'Engine RPM minimum', unit: 'rpm', step: '50' },
  { key: 'engineRpmMax', label: 'Engine RPM maximum', unit: 'rpm', step: '50' },
  { key: 'tyrePressureMinKpa', label: 'Tyre pressure minimum', unit: 'kPa', step: '1' },
  { key: 'tyrePressureMaxKpa', label: 'Tyre pressure maximum', unit: 'kPa', step: '1' },
  { key: 'tyreUnevenDeltaKpa', label: 'Uneven tyre difference', unit: 'kPa', step: '1' },
  { key: 'fuelLowPercent', label: 'Low fuel threshold', unit: '%', step: '1' },
  { key: 'fuelDropPercentPerHour', label: 'Potential fuel drop', unit: '%/hour', step: '1' },
  { key: 'maxSpeedKph', label: 'Speed monitoring threshold', unit: 'km/h', step: '1' },
  { key: 'maxSpeedDeltaKphPerMinute', label: 'Speed change threshold', unit: 'km/h/min', step: '1' },
  { key: 'staleAfterSeconds', label: 'Stale reading window', unit: 'seconds', step: '30' },
]

const tyrePositions = [
  { key: 'frontLeft', label: 'Front left' },
  { key: 'frontRight', label: 'Front right' },
  { key: 'rearLeft', label: 'Rear left' },
  { key: 'rearRight', label: 'Rear right' },
] as const

const emptyThresholdForm = toThresholdForm(DEFAULT_VEHICLE_HEALTH_THRESHOLDS)

function canManageHealth(role: OrganizationRole): boolean {
  return role === 'owner' || role === 'admin' || role === 'dispatcher'
}

function errorText(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
    return error.message
  }
  return 'An unexpected vehicle health error occurred.'
}

function toThresholdForm(thresholds: VehicleHealthThresholds): ThresholdForm {
  return Object.fromEntries(
    Object.entries(thresholds).map(([key, value]) => [key, value === null ? '' : String(value)]),
  ) as ThresholdForm
}

function fromThresholdForm(form: ThresholdForm): VehicleHealthThresholds {
  const parsed = {} as Record<ThresholdField, number | null>
  for (const field of thresholdFields) {
    if (form[field.key].trim() === '') {
      parsed[field.key] = field.key === 'staleAfterSeconds' ? 300 : null
      continue
    }
    const value = Number(form[field.key])
    if (!Number.isFinite(value)) throw new Error(`${field.label} must be a finite number.`)
    parsed[field.key] = value
  }
  return parsed as VehicleHealthThresholds
}

function numericValue(value: string, label: string): number | undefined {
  if (value.trim() === '') return undefined
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) throw new Error(`${label} must be a finite number.`)
  return parsed
}

function localDateTimeValue(timestamp = Date.now()): string {
  const date = new Date(timestamp)
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 16)
}

function readableStatus(status: HealthStatus): string {
  return status === 'unknown' ? 'Not rated' : status[0].toUpperCase() + status.slice(1)
}

function scoreLabel(score: number | null): string {
  return score === null ? '—' : `${score}`
}

function sourceLabel(source: VehicleHealthAssessmentRecord['assessment']['sourceType']): string {
  if (source === 'manual') return 'OPERATOR RECORDED'
  if (source === 'simulation') return 'SIMULATED · UNVERIFIED'
  return source.toUpperCase()
}

function assessmentTrendValue(record: VehicleHealthAssessmentRecord, kind: TrendKind): number | null {
  const measurements = record.assessment.measurements
  if (kind === 'score') return record.assessment.score
  if (kind === 'temperature') return measurements.engineTemperatureC
  if (kind === 'fuel') return measurements.fuelPercent
  const pressures = measurements.tyres.flatMap((tyre) =>
    tyre.pressureKpa === null ? [] : [tyre.pressureKpa])
  return pressures.length > 0
    ? pressures.reduce((sum, pressure) => sum + pressure, 0) / pressures.length
    : null
}

function trendLabel(kind: TrendKind): string {
  if (kind === 'score') return 'Health score (0–100)'
  if (kind === 'temperature') return 'Engine temperature (°C)'
  if (kind === 'fuel') return 'Fuel level (%)'
  return 'Average recorded tyre pressure (kPa)'
}

function formatNumber(value: number | null, unit: string): string {
  return value === null ? 'Not reported' : `${Number(value.toFixed(1))} ${unit}`
}

export function VehicleHealthPage({ organizationId, userId, role }: VehicleHealthPageProps) {
  const service = useMemo(() => createSupabaseVehicleHealthService(), [])
  const canManage = canManageHealth(role)
  const [vehicles, setVehicles] = useState<readonly VehicleHealthVehicle[]>([])
  const [latestByVehicle, setLatestByVehicle] = useState<Map<string, VehicleHealthAssessmentRecord>>(new Map())
  const [history, setHistory] = useState<readonly VehicleHealthAssessmentRecord[]>([])
  const [historyCount, setHistoryCount] = useState(0)
  const [historyPage, setHistoryPage] = useState(1)
  const [selectedVehicleId, setSelectedVehicleId] = useState('')
  const [fleetFilter, setFleetFilter] = useState('')
  const [thresholds, setThresholds] = useState<VehicleHealthThresholds>(DEFAULT_VEHICLE_HEALTH_THRESHOLDS)
  const [thresholdForm, setThresholdForm] = useState<ThresholdForm>(emptyThresholdForm)
  const [readingsForm, setReadingsForm] = useState({
    engineTemperature: '',
    engineTemperatureUnit: '',
    engineRpm: '',
    fuelLevel: '',
    speed: '',
    ignition: '',
    tyrePressureUnit: '',
    frontLeft: '',
    frontRight: '',
    rearLeft: '',
    rearRight: '',
    observedAt: localDateTimeValue(),
  })
  const [trendKind, setTrendKind] = useState<TrendKind>('score')
  const [isLoading, setIsLoading] = useState(true)
  const [isHistoryLoading, setIsHistoryLoading] = useState(false)
  const [isSavingThresholds, setIsSavingThresholds] = useState(false)
  const [isSavingAssessment, setIsSavingAssessment] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [thresholdError, setThresholdError] = useState<string | null>(null)
  const [assessmentError, setAssessmentError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const [historyRetry, setHistoryRetry] = useState(0)

  const visibleVehicles = useMemo(
    () => vehicles.filter((vehicle) => !fleetFilter || vehicle.fleetId === fleetFilter),
    [fleetFilter, vehicles],
  )
  const selectedVehicle = visibleVehicles.find((vehicle) => vehicle.id === selectedVehicleId) ?? null
  const latest = selectedVehicle ? latestByVehicle.get(selectedVehicle.id) ?? null : null
  const fleets = useMemo(() => {
    const unique = new Map<string, string>()
    for (const vehicle of vehicles) unique.set(vehicle.fleetId, vehicle.fleetName)
    return [...unique.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
  }, [vehicles])

  const reload = useCallback(async () => {
    try {
      const workspace = await service.loadWorkspace(organizationId)
      const latestRecords = await service.loadLatestAssessments(
        organizationId,
        workspace.vehicles.map((vehicle) => vehicle.id),
      )
      setLoadError(null)
      setVehicles(workspace.vehicles)
      setThresholds(workspace.thresholds)
      setThresholdForm(toThresholdForm(workspace.thresholds))
      setLatestByVehicle(new Map(latestRecords.map((record) => [record.vehicleId, record])))
      setSelectedVehicleId((current) =>
        workspace.vehicles.some((vehicle) => vehicle.id === current)
          ? current
          : workspace.vehicles[0]?.id ?? '',
      )
    } catch (error) {
      setLoadError(errorText(error))
    } finally {
      setIsLoading(false)
    }
  }, [organizationId, service])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => {
      if (active) void reload()
    })
    return () => { active = false }
  }, [reload, retry])

  useEffect(() => {
    if (!selectedVehicle) return
    let active = true
    void Promise.resolve().then(() => {
      if (!active) return null
      setIsHistoryLoading(true)
      setHistoryError(null)
      return service.loadHistory(organizationId, selectedVehicle.id, historyPage)
    })
      .then((result) => {
        if (!active || !result) return
        setHistory(result.records)
        setHistoryCount(result.totalCount)
      })
      .catch((error: unknown) => {
        if (active) setHistoryError(errorText(error))
      })
      .finally(() => {
        if (active) setIsHistoryLoading(false)
      })
    return () => { active = false }
  }, [historyPage, historyRetry, organizationId, selectedVehicle, service])

  const updateReading = (key: keyof typeof readingsForm, value: string) => {
    setReadingsForm((current) => ({ ...current, [key]: value }))
  }

  const updateThreshold = (key: ThresholdField, value: string) => {
    setThresholdForm((current) => ({ ...current, [key]: value }))
  }

  const saveThresholds = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setThresholdError(null)
    setNotice(null)
    if (!canManage) {
      setThresholdError('Your organization role can view health settings but cannot change them.')
      return
    }
    try {
      const nextThresholds = fromThresholdForm(thresholdForm)
      const validationError = validateVehicleHealthThresholds(nextThresholds)
      if (validationError) throw new Error(validationError)
      setIsSavingThresholds(true)
      await service.saveThresholds(organizationId, userId, nextThresholds)
      setThresholds(nextThresholds)
      setNotice('Organization health thresholds saved.')
    } catch (error) {
      setThresholdError(errorText(error))
    } finally {
      setIsSavingThresholds(false)
    }
  }

  const recordAssessment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setAssessmentError(null)
    setNotice(null)
    if (!canManage) {
      setAssessmentError('Your organization role does not allow recording health assessments.')
      return
    }
    if (!selectedVehicle) {
      setAssessmentError('Select a registered vehicle first.')
      return
    }
    try {
      const readings: VehicleHealthReadings = {}
      const temperature = numericValue(readingsForm.engineTemperature, 'Engine temperature')
      if (temperature !== undefined) {
        if (!readingsForm.engineTemperatureUnit) throw new Error('Select the engine temperature unit.')
        readings.engineTemperature = {
          value: temperature,
          unit: readingsForm.engineTemperatureUnit,
        }
      }
      const rpm = numericValue(readingsForm.engineRpm, 'Engine RPM')
      if (rpm !== undefined) readings.engineRpm = { value: rpm, unit: 'rpm' }
      const fuel = numericValue(readingsForm.fuelLevel, 'Fuel level')
      if (fuel !== undefined) readings.fuelLevel = { value: fuel, unit: '%' }
      const speed = numericValue(readingsForm.speed, 'Vehicle speed')
      if (speed !== undefined) readings.speed = { value: speed, unit: 'km/h' }
      if (readingsForm.ignition === 'on' || readingsForm.ignition === 'off') {
        readings.ignition = readingsForm.ignition
      }
      const pressureFields = tyrePositions
        .map(({ key }) => [key, numericValue(readingsForm[key], `${key} tyre pressure`)] as const)
        .filter((entry): entry is readonly [typeof tyrePositions[number]['key'], number] =>
          entry[1] !== undefined,
        )
      if (pressureFields.length > 0 && !readingsForm.tyrePressureUnit) {
        throw new Error('Select the reported tyre pressure unit.')
      }
      if (pressureFields.length > 0) {
        readings.tyrePressures = Object.fromEntries(
          pressureFields.map(([position, value]) => [
            position,
            { value, unit: readingsForm.tyrePressureUnit },
          ]),
        )
      }
      if (Object.keys(readings).length === 0) {
        throw new Error('Enter at least one actual sensor reading.')
      }
      const observedAtMs = new Date(readingsForm.observedAt).getTime()
      if (!Number.isFinite(observedAtMs)) throw new Error('Enter a valid observation date and time.')
      setIsSavingAssessment(true)
      const result = await service.recordManualAssessment({
        organizationId,
        vehicleId: selectedVehicle.id,
        userId,
        readings,
        thresholds,
        observedAtMs,
        assessedAtMs: Date.now(),
        speedHistory: history,
        fuelHistory: history,
      })
      if (result.status === 'duplicate') {
        setNotice('This source observation already has a saved assessment.')
      } else {
        setNotice('Manual health assessment saved. Recommendations are not diagnoses.')
      }
      setReadingsForm((current) => ({
        ...current,
        engineTemperature: '',
        engineRpm: '',
        fuelLevel: '',
        speed: '',
        ignition: '',
        frontLeft: '',
        frontRight: '',
        rearLeft: '',
        rearRight: '',
        observedAt: localDateTimeValue(),
      }))
      setHistoryPage(1)
      setHistoryRetry((current) => current + 1)
      await reload()
    } catch (error) {
      setAssessmentError(errorText(error))
    } finally {
      setIsSavingAssessment(false)
    }
  }

  const resetThresholds = () => {
    setThresholdForm(toThresholdForm(thresholds))
    setThresholdError(null)
  }

  const statusCounts = useMemo(() => {
    const counts: Record<HealthStatus | 'unassessed', number> = {
      excellent: 0,
      good: 0,
      warning: 0,
      critical: 0,
      severe: 0,
      unknown: 0,
      unassessed: 0,
    }
    for (const vehicle of visibleVehicles) {
      const assessment = latestByVehicle.get(vehicle.id)
      if (!assessment) counts.unassessed += 1
      else counts[assessment.assessment.status] += 1
    }
    return counts
  }, [latestByVehicle, visibleVehicles])
  const ratedScores = visibleVehicles.flatMap((vehicle) => {
    const assessment = latestByVehicle.get(vehicle.id)?.assessment
    return assessment && assessment.status !== 'unknown' && assessment.score !== null
      ? [assessment.score]
      : []
  })
  const averageScore = ratedScores.length > 0
    ? Math.round(ratedScores.reduce((sum, score) => sum + score, 0) / ratedScores.length)
    : null
  const historySeries = useMemo(
    () => [...history].reverse().map((record) => ({
      id: record.id,
      label: new Date(record.assessedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
      value: assessmentTrendValue(record, trendKind),
    })).filter((item) => item.value !== null),
    [history, trendKind],
  )
  const totalHistoryPages = Math.max(1, Math.ceil(historyCount / VEHICLE_HEALTH_HISTORY_PAGE_SIZE))

  return (
    <div className="vehicle-health-page">
      <header className="vehicle-health-heading">
        <div>
          <span className="vehicle-health-overline">FLEET INTELLIGENCE / VEHICLE CONDITION</span>
          <h2>Vehicle health</h2>
          <p>Review recorded condition signals, unit-aware sensor readings, and cautious maintenance recommendations.</p>
        </div>
        <div className={`vehicle-health-role${canManage ? '' : ' vehicle-health-role--readonly'}`}>
          <ShieldCheck size={14} /> {role} · {canManage ? 'record access' : 'read only'}
        </div>
      </header>

      {notice && <p className="vehicle-health-notice" role="status">{notice}</p>}

      <section className="vehicle-health-summary" aria-label="Fleet health overview">
        <article className="vehicle-health-summary-card">
          <div><Gauge size={16} /><span>Average recorded score</span></div>
          <strong>{averageScore === null ? '—' : `${averageScore}/100`}</strong>
          <small>{ratedScores.length} of {visibleVehicles.length} vehicles have a scored assessment</small>
        </article>
        <article className="vehicle-health-summary-card">
          <div><ClipboardCheck size={16} /><span>Recorded assessments</span></div>
          <strong>{visibleVehicles.filter((vehicle) => latestByVehicle.has(vehicle.id)).length}</strong>
          <small>Latest assessment per registered vehicle</small>
        </article>
        <article className="vehicle-health-summary-card">
          <div><CircleAlert size={16} /><span>Not rated / unassessed</span></div>
          <strong>{statusCounts.unknown + statusCounts.unassessed}</strong>
          <small>Missing or insufficient evidence is not a fault</small>
        </article>
        <article className="vehicle-health-summary-card">
          <div><Activity size={16} /><span>Fleet vehicles</span></div>
          <strong>{isLoading ? '—' : visibleVehicles.length}</strong>
          <small>{fleetFilter ? 'Filtered fleet' : `${fleets.length} registered fleets`}</small>
        </article>
      </section>

      <section className="vehicle-health-status-grid" aria-label="Vehicle health status counts">
        {(['excellent', 'good', 'warning', 'critical', 'severe', 'unknown'] as const).map((status) => (
          <div className={`vehicle-health-status-count vehicle-health-status-count--${status}`} key={status}>
            <span>{readableStatus(status)}</span>
            <strong>{statusCounts[status]}</strong>
          </div>
        ))}
      </section>

      {loadError ? (
        <section className="vehicle-health-state vehicle-health-error" role="alert">
          <CircleAlert size={18} />
          <div><strong>Vehicle health data could not be loaded</strong><p>{loadError}</p></div>
          <button type="button" onClick={() => {
            setIsLoading(true)
            setLoadError(null)
            setRetry((current) => current + 1)
          }}>
            <RefreshCw size={13} /> Retry
          </button>
        </section>
      ) : isLoading ? (
        <div className="vehicle-health-state" role="status"><LoaderCircle className="vehicle-health-spinner" size={17} /> Loading organization health records…</div>
      ) : (
        <>
          <section className="vehicle-health-filter-panel">
            <label htmlFor="health-fleet-filter">Fleet</label>
            <select
              id="health-fleet-filter"
              onChange={(event) => {
                const nextFleetId = event.target.value
                const firstVehicle = vehicles.find((vehicle) => !nextFleetId || vehicle.fleetId === nextFleetId)
                setFleetFilter(nextFleetId)
                setSelectedVehicleId(firstVehicle?.id ?? '')
                setHistory([])
                setHistoryCount(0)
                setHistoryPage(1)
                setIsHistoryLoading(false)
              }}
              value={fleetFilter}
            >
              <option value="">All organization fleets</option>
              {fleets.map((fleet) => <option key={fleet.id} value={fleet.id}>{fleet.name}</option>)}
            </select>
            <span>Assessments are organization-scoped and use operator-recorded inputs only.</span>
          </section>

          {visibleVehicles.length === 0 ? (
            <section className="vehicle-health-empty">
              <Wind size={23} />
              <strong>{vehicles.length === 0 ? 'No registered vehicles' : 'No vehicles in this fleet'}</strong>
              <p>{vehicles.length === 0
                ? 'Register vehicles in Fleet Management before recording health observations.'
                : 'Choose another fleet to see its vehicles.'}</p>
            </section>
          ) : (
            <div className="vehicle-health-layout">
              <section className="vehicle-health-list-panel">
                <div className="vehicle-health-panel-heading">
                  <div><span>ORGANIZATION RECORDS</span><h3>Fleet health</h3></div>
                  <small>{visibleVehicles.length} vehicles</small>
                </div>
                <div className="vehicle-health-vehicle-list">
                  {visibleVehicles.map((vehicle) => {
                    const record = latestByVehicle.get(vehicle.id)
                    const assessment = record?.assessment
                    return (
                      <button
                        aria-pressed={vehicle.id === selectedVehicle?.id}
                        className={`vehicle-health-vehicle-card${vehicle.id === selectedVehicle?.id ? ' vehicle-health-vehicle-card--selected' : ''}`}
                        key={vehicle.id}
                        onClick={() => {
                          setSelectedVehicleId(vehicle.id)
                          setHistory([])
                          setHistoryCount(0)
                          setHistoryPage(1)
                          setIsHistoryLoading(false)
                        }}
                        type="button"
                      >
                        <span className="vehicle-health-vehicle-icon"><Activity size={15} /></span>
                        <span className="vehicle-health-vehicle-copy">
                          <strong>{vehicle.registrationNumber}</strong>
                          <small>{vehicle.displayName || `${vehicle.vehicleType ?? 'Vehicle'} · ${vehicle.fleetName}`}</small>
                        </span>
                        <span className={`vehicle-health-badge vehicle-health-badge--${assessment?.status ?? 'unknown'}`}>
                          {assessment ? readableStatus(assessment.status) : 'No assessment'}
                        </span>
                        <strong className="vehicle-health-card-score">{scoreLabel(assessment?.score ?? null)}</strong>
                      </button>
                    )
                  })}
                </div>
              </section>

              {selectedVehicle ? (
                <section className="vehicle-health-detail">
                  <header className="vehicle-health-detail-heading">
                    <div>
                      <span>{selectedVehicle.fleetName} / {selectedVehicle.operationalStatus}</span>
                      <h3>{selectedVehicle.registrationNumber}</h3>
                      <p>{selectedVehicle.displayName || selectedVehicle.vehicleType || 'Registered vehicle'} · {selectedVehicle.externalId}</p>
                    </div>
                    <div className={`vehicle-health-badge vehicle-health-badge--${latest?.assessment.status ?? 'unknown'}`}>
                      {latest ? readableStatus(latest.assessment.status) : 'No assessment'}
                    </div>
                  </header>

                  {latest ? (
                    <>
                      <div className="vehicle-health-score-row">
                        <div className={`vehicle-health-score vehicle-health-score--${latest.assessment.status}`}>
                          <strong>{scoreLabel(latest.assessment.score)}</strong><span>/100</span>
                        </div>
                        <div>
                          <strong>{latest.assessment.confidence} confidence</strong>
                          <small>Observed {new Date(latest.observedAt).toLocaleString()} · assessed {new Date(latest.assessedAt).toLocaleString()}</small>
                        </div>
                        <span className="vehicle-health-source-label">{sourceLabel(latest.assessment.sourceType)}</span>
                      </div>
                      {latest.assessment.status === 'unknown' && (
                        <p className="vehicle-health-incomplete">
                          <AlertTriangle size={14} />
                          {latest.assessment.score === null
                            ? 'Overall condition is not rated because valid, configured measurements are unavailable. Unknown does not mean unhealthy.'
                            : `Partial signal score ${latest.assessment.score}/100; overall condition is not rated because coverage or freshness is insufficient.`}
                        </p>
                      )}

                      <div className="vehicle-health-sensor-grid">
                        <article className="vehicle-health-sensor-card">
                          <div><Thermometer size={14} /><span>Engine temperature</span></div>
                          <strong>{formatNumber(latest.assessment.measurements.engineTemperatureC, '°C')}</strong>
                          <small>RPM {formatNumber(latest.assessment.measurements.engineRpm, 'rpm')}</small>
                        </article>
                        <article className="vehicle-health-sensor-card">
                          <div><Fuel size={14} /><span>Fuel level</span></div>
                          <strong>{formatNumber(latest.assessment.measurements.fuelPercent, '%')}</strong>
                          <small>Ignition {latest.assessment.measurements.ignition ?? 'Not reported'}</small>
                        </article>
                        <article className="vehicle-health-sensor-card">
                          <div><Gauge size={14} /><span>Vehicle speed</span></div>
                          <strong>{formatNumber(latest.assessment.measurements.speedKph, 'km/h')}</strong>
                          <small>Reading units are retained in the assessment history</small>
                        </article>
                      </div>

                      <section className="vehicle-health-tyres" aria-label="Four tyre pressure readings">
                        <div className="vehicle-health-panel-heading">
                          <div><span>INDIVIDUAL SENSOR STATUS</span><h4>Tyre pressure</h4></div>
                          <small>Only reported values shown · no assumed target pressure</small>
                        </div>
                        <div className="vehicle-health-tyre-grid">
                          {latest.assessment.measurements.tyres.map((tyre) => (
                            <article className={`vehicle-health-tyre vehicle-health-tyre--${tyre.status}`} key={tyre.position}>
                              <span>{tyrePositions.find((position) => position.key === tyre.position)?.label}</span>
                              <strong>{formatNumber(tyre.value, tyre.unit ?? '')}</strong>
                              <small>{tyre.status === 'unknown' ? 'Not evaluated' : tyre.status}</small>
                            </article>
                          ))}
                        </div>
                      </section>

                      <section className="vehicle-health-trend-panel">
                        <div className="vehicle-health-panel-heading">
                          <div><span>ASSESSMENT HISTORY</span><h4>Condition trend</h4></div>
                          <select aria-label="Select health trend metric" onChange={(event) => setTrendKind(event.target.value as TrendKind)} value={trendKind}>
                            <option value="score">Health score</option>
                            <option value="temperature">Engine temperature</option>
                            <option value="fuel">Fuel level</option>
                            <option value="tyres">Average tyre pressure</option>
                          </select>
                        </div>
                        {isHistoryLoading ? (
                          <div className="vehicle-health-chart-state"><LoaderCircle className="vehicle-health-spinner" size={15} /> Loading history…</div>
                        ) : historyError ? (
                          <div className="vehicle-health-chart-state vehicle-health-chart-error" role="alert">{historyError}</div>
                        ) : historySeries.length < 2 ? (
                          <div className="vehicle-health-chart-state">A trend needs at least two recorded assessments containing this measurement.</div>
                        ) : (
                          <div className="vehicle-health-chart">
                            <ResponsiveContainer width="100%" height="100%">
                              <LineChart data={historySeries} margin={{ top: 8, right: 12, bottom: 1, left: -13 }}>
                                <CartesianGrid stroke="#2b2c30" strokeDasharray="3 4" />
                                <XAxis dataKey="label" tick={{ fill: '#85868a', fontSize: 8 }} axisLine={{ stroke: '#3a3b3e' }} tickLine={false} />
                                <YAxis width={45} tick={{ fill: '#85868a', fontSize: 8 }} axisLine={false} tickLine={false} />
                                <Tooltip
                                  contentStyle={{ background: '#202124', border: '1px solid #3a3b3f', borderRadius: 5, color: '#e3e1dc', fontSize: 9 }}
                                  labelStyle={{ color: '#a5a5a7' }}
                                  formatter={(value) => [`${value} · ${trendLabel(trendKind)}`, 'Recorded']}
                                />
                                <Line type="monotone" dataKey="value" stroke="#e49a62" strokeWidth={2} dot={{ r: 3, fill: '#e49a62', stroke: '#17181a' }} activeDot={{ r: 4 }} connectNulls={false} />
                              </LineChart>
                            </ResponsiveContainer>
                          </div>
                        )}
                        {historyError && (
                          <button className="vehicle-health-inline-retry" type="button" onClick={() => setHistoryRetry((current) => current + 1)}>
                            <RefreshCw size={12} /> Retry history
                          </button>
                        )}
                        {historyCount > VEHICLE_HEALTH_HISTORY_PAGE_SIZE && (
                          <div className="vehicle-health-pagination">
                            <span>{historyCount} assessments · page {historyPage} of {totalHistoryPages}</span>
                            <div>
                              <button type="button" disabled={historyPage <= 1 || isHistoryLoading} onClick={() => setHistoryPage((page) => page - 1)}>Previous</button>
                              <button type="button" disabled={historyPage >= totalHistoryPages || isHistoryLoading} onClick={() => setHistoryPage((page) => page + 1)}>Next</button>
                            </div>
                          </div>
                        )}
                      </section>

                      <section className="vehicle-health-issues">
                        <div className="vehicle-health-panel-heading">
                          <div><span>EXPLAINABLE OBSERVATIONS</span><h4>Issues & recommendations</h4></div>
                          <small>{latest.assessment.issues.length} signals</small>
                        </div>
                        {latest.assessment.issues.length === 0 ? (
                          <p className="vehicle-health-no-issues">No configured threshold was exceeded in the recorded measurements. This is not a full mechanical inspection.</p>
                        ) : (
                          <div className="vehicle-health-issue-list">
                            {latest.assessment.issues.map((issue, index) => (
                              <article className="vehicle-health-issue" key={`${issue.code}-${index}`}>
                                <span className={`vehicle-health-issue-dot vehicle-health-issue-dot--${issue.severity}`} />
                                <div><strong>{issue.message}</strong><small>{issue.confirmation} · {issue.category}</small></div>
                              </article>
                            ))}
                          </div>
                        )}
                        {latest.assessment.recommendations.length > 0 && (
                          <ul className="vehicle-health-recommendations">
                            {latest.assessment.recommendations.map((recommendation, index) => (
                              <li key={`${recommendation.issueCode}-${index}`}>
                                <strong>{recommendation.suggestedAction}</strong>
                                <span>Potential causes only: {recommendation.potentialCauses.join(' ')}</span>
                                <small>Not a diagnosis</small>
                              </li>
                            ))}
                          </ul>
                        )}
                      </section>
                    </>
                  ) : (
                    <div className="vehicle-health-no-assessment">
                      <Wind size={20} />
                      <strong>No health assessment recorded</strong>
                      <p>Sensor readings are not included in current GPS telemetry. Record an observed reading below; no sensor values are generated automatically.</p>
                    </div>
                  )}
                </section>
              ) : null}
            </div>
          )}

          <div className="vehicle-health-forms">
            <form className="vehicle-health-form" onSubmit={(event) => { void saveThresholds(event) }}>
              <div className="vehicle-health-form-heading">
                <div><span>ORGANIZATION CONFIGURATION</span><h3>Health thresholds</h3></div>
                <small>Unset thresholds do not trigger warnings</small>
              </div>
              <p>Thresholds use explicit canonical units. Confirm target values with the vehicle maker or fleet maintenance policy before enabling them.</p>
              <div className="vehicle-health-threshold-grid">
                {thresholdFields.map((field) => (
                  <label key={field.key}>
                    {field.label} <span>{field.unit}</span>
                    <input
                      disabled={!canManage}
                      max={field.key === 'staleAfterSeconds' ? 86400 : undefined}
                      min={field.key === 'staleAfterSeconds' ? 30 : 0}
                      onChange={(event) => updateThreshold(field.key, event.target.value)}
                      step={field.step}
                      type="number"
                      value={thresholdForm[field.key]}
                    />
                  </label>
                ))}
              </div>
              {thresholdError && <p className="vehicle-health-form-error" role="alert">{thresholdError}</p>}
              <div className="vehicle-health-form-actions">
                {canManage && (
                  <button className="vehicle-health-primary-button" disabled={isSavingThresholds} type="submit">
                    {isSavingThresholds ? <LoaderCircle size={14} className="vehicle-health-spinner" /> : <Save size={14} />}
                    {isSavingThresholds ? 'Saving…' : 'Save thresholds'}
                  </button>
                )}
                <button className="vehicle-health-secondary-button" onClick={resetThresholds} type="button">Reset unsaved changes</button>
              </div>
              {!canManage && <p className="vehicle-health-readonly-note">Your role can view organization thresholds but cannot change them.</p>}
            </form>

            <form className="vehicle-health-form" onSubmit={(event) => { void recordAssessment(event) }}>
              <div className="vehicle-health-form-heading">
                <div><span>MANUAL SENSOR RECORD</span><h3>Record an assessment</h3></div>
                <small>Operator-entered · not provider telemetry</small>
              </div>
              <p>Enter only observed values. Select the reported temperature and pressure units; missing values remain unknown.</p>
              <label className="vehicle-health-field">
                Vehicle
                <select
                  disabled={!canManage || visibleVehicles.length === 0}
                  onChange={(event) => {
                    setSelectedVehicleId(event.target.value)
                    setHistory([])
                    setHistoryCount(0)
                    setHistoryPage(1)
                    setIsHistoryLoading(false)
                  }}
                  value={selectedVehicle?.id ?? ''}
                >
                  {visibleVehicles.map((vehicle) => (
                    <option key={vehicle.id} value={vehicle.id}>{vehicle.registrationNumber} · {vehicle.fleetName}</option>
                  ))}
                </select>
              </label>
              <label className="vehicle-health-field">
                Observed at
                <input
                  disabled={!canManage}
                  onChange={(event) => updateReading('observedAt', event.target.value)}
                  type="datetime-local"
                  value={readingsForm.observedAt}
                />
              </label>
              <div className="vehicle-health-reading-grid">
                <label className="vehicle-health-field">
                  Engine temperature
                  <input disabled={!canManage} onChange={(event) => updateReading('engineTemperature', event.target.value)} step="any" type="number" value={readingsForm.engineTemperature} />
                </label>
                <label className="vehicle-health-field">
                  Temperature unit
                  <select disabled={!canManage} onChange={(event) => updateReading('engineTemperatureUnit', event.target.value)} value={readingsForm.engineTemperatureUnit}>
                    <option value="">Select unit</option><option value="°C">°C</option><option value="°F">°F</option>
                  </select>
                </label>
                <label className="vehicle-health-field">
                  Engine RPM <span>rpm</span>
                  <input disabled={!canManage} onChange={(event) => updateReading('engineRpm', event.target.value)} step="1" type="number" value={readingsForm.engineRpm} />
                </label>
                <label className="vehicle-health-field">
                  Fuel level <span>%</span>
                  <input disabled={!canManage} max="100" min="0" onChange={(event) => updateReading('fuelLevel', event.target.value)} step="any" type="number" value={readingsForm.fuelLevel} />
                </label>
                <label className="vehicle-health-field">
                  Speed <span>km/h</span>
                  <input disabled={!canManage} min="0" onChange={(event) => updateReading('speed', event.target.value)} step="any" type="number" value={readingsForm.speed} />
                </label>
                <label className="vehicle-health-field">
                  Ignition state
                  <select disabled={!canManage} onChange={(event) => updateReading('ignition', event.target.value)} value={readingsForm.ignition}>
                    <option value="">Not reported</option><option value="on">On</option><option value="off">Off</option>
                  </select>
                </label>
              </div>
              <div className="vehicle-health-tyre-input-heading">
                <div><Wind size={14} /><strong>Tyre pressures</strong></div>
                <select aria-label="Tyre pressure unit" disabled={!canManage} onChange={(event) => updateReading('tyrePressureUnit', event.target.value)} value={readingsForm.tyrePressureUnit}>
                  <option value="">Select reported unit</option><option value="kPa">kPa</option><option value="bar">bar</option><option value="psi">psi</option>
                </select>
              </div>
              <div className="vehicle-health-tyre-input-grid">
                {tyrePositions.map(({ key, label }) => (
                  <label className="vehicle-health-field" key={key}>
                    {label}
                    <input disabled={!canManage} min="0" onChange={(event) => updateReading(key, event.target.value)} step="any" type="number" value={readingsForm[key]} />
                  </label>
                ))}
              </div>
              {assessmentError && <p className="vehicle-health-form-error" role="alert">{assessmentError}</p>}
              {canManage ? (
                <button className="vehicle-health-primary-button" disabled={isSavingAssessment || visibleVehicles.length === 0} type="submit">
                  {isSavingAssessment ? <LoaderCircle size={14} className="vehicle-health-spinner" /> : <ClipboardCheck size={14} />}
                  {isSavingAssessment ? 'Saving assessment…' : 'Save assessment'}
                </button>
              ) : (
                <p className="vehicle-health-readonly-note">Your role can view health data but cannot record assessments.</p>
              )}
            </form>
          </div>
        </>
      )}
    </div>
  )
}
