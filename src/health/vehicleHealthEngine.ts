export type HealthStatus = 'excellent' | 'good' | 'warning' | 'critical' | 'severe' | 'unknown'
export type HealthConfidence = 'high' | 'medium' | 'low' | 'unknown'
export type HealthSourceType = 'manual' | 'simulation' | 'gps' | 'telematics'
export type TyrePosition = 'frontLeft' | 'frontRight' | 'rearLeft' | 'rearRight'

export type HealthMeasurement = {
  value: number
  unit: string
}

export type VehicleHealthReadings = {
  engineTemperature?: HealthMeasurement
  engineRpm?: HealthMeasurement
  fuelLevel?: HealthMeasurement
  speed?: HealthMeasurement
  ignition?: 'on' | 'off'
  tyrePressures?: Partial<Record<TyrePosition, HealthMeasurement>>
}

export type VehicleHealthThresholds = {
  engineTemperatureWarningC: number | null
  engineTemperatureCriticalC: number | null
  engineRpmMin: number | null
  engineRpmMax: number | null
  tyrePressureMinKpa: number | null
  tyrePressureMaxKpa: number | null
  tyreUnevenDeltaKpa: number | null
  fuelLowPercent: number | null
  fuelDropPercentPerHour: number | null
  maxSpeedKph: number | null
  maxSpeedDeltaKphPerMinute: number | null
  staleAfterSeconds: number
}

export const DEFAULT_VEHICLE_HEALTH_THRESHOLDS: VehicleHealthThresholds = {
  engineTemperatureWarningC: null,
  engineTemperatureCriticalC: null,
  engineRpmMin: null,
  engineRpmMax: null,
  tyrePressureMinKpa: null,
  tyrePressureMaxKpa: null,
  tyreUnevenDeltaKpa: null,
  fuelLowPercent: null,
  fuelDropPercentPerHour: null,
  maxSpeedKph: null,
  maxSpeedDeltaKphPerMinute: null,
  staleAfterSeconds: 300,
}

export type HealthIssue = {
  code: string
  category: 'engine' | 'tyres' | 'fuel' | 'motion' | 'ignition' | 'data-quality'
  severity: 'info' | 'warning' | 'critical'
  confirmation: 'observed' | 'suspected' | 'unverified'
  message: string
  observedValue?: number
  unit?: string
  thresholdValue?: number
}

export type HealthRecommendation = {
  issueCode: string
  observedProblem: string
  potentialCauses: string[]
  suggestedAction: string
  diagnosis: 'not-diagnosed'
}

export type TyreAssessment = {
  position: TyrePosition
  value: number | null
  unit: string | null
  pressureKpa: number | null
  status: 'normal' | 'low' | 'high' | 'unknown' | 'suspicious'
}

export type VehicleHealthAssessment = {
  score: number | null
  status: HealthStatus
  confidence: HealthConfidence
  sourceType: HealthSourceType
  assessedAtMs: number
  observedAtMs: number
  coverageGroups: readonly string[]
  dataQuality: {
    status: 'good' | 'partial' | 'stale' | 'suspicious' | 'simulated'
    stale: boolean
    validMetricCount: number
    missingMetrics: readonly string[]
    qualityFlags: readonly string[]
  }
  measurements: {
    engineTemperatureC: number | null
    engineRpm: number | null
    fuelPercent: number | null
    speedKph: number | null
    ignition: 'on' | 'off' | null
    tyres: readonly TyreAssessment[]
  }
  issues: readonly HealthIssue[]
  recommendations: readonly HealthRecommendation[]
}

export type VehicleHealthInput = {
  readings: VehicleHealthReadings
  thresholds: VehicleHealthThresholds
  assessedAtMs: number
  observedAtMs: number
  sourceType: HealthSourceType
  qualityFlags?: readonly string[]
  speedHistory?: readonly { timestampMs: number; speedKph: number }[]
  fuelHistory?: readonly { timestampMs: number; fuelPercent: number }[]
}

const TYRE_POSITIONS: readonly TyrePosition[] = [
  'frontLeft',
  'frontRight',
  'rearLeft',
  'rearRight',
]

const SUSPICIOUS_SENSOR_FLAGS = new Set([
  'invalid',
  'suspicious',
  'invalid-sensor-reading',
  'sensor-integrity-failure',
])

export function evaluateVehicleHealth(input: VehicleHealthInput): VehicleHealthAssessment {
  validateThresholds(input.thresholds)

  const issues: HealthIssue[] = []
  const qualityFlags = [...new Set(input.qualityFlags ?? [])]
  const stale = input.assessedAtMs - input.observedAtMs > input.thresholds.staleAfterSeconds * 1000
  const futureObservation = input.observedAtMs > input.assessedAtMs + 30_000
  const suspiciousSource = qualityFlags.some((flag) => SUSPICIOUS_SENSOR_FLAGS.has(flag))
  const isSimulated = input.sourceType === 'simulation'
  const groupPenalties = new Map<string, number>()
  const coverageGroups = new Set<string>()
  const missingMetrics: string[] = []
  const metricValues = {
    engineTemperatureC: readTemperature(input.readings.engineTemperature),
    engineRpm: readRpm(input.readings.engineRpm),
    fuelPercent: readFuel(input.readings.fuelLevel),
    speedKph: readSpeed(input.readings.speed),
  }

  const assessMeasurement = (
    metric: string,
    result: number | null,
    unit: string,
    supplied: boolean,
    rawValue?: number,
  ) => {
    if (!supplied) {
      missingMetrics.push(metric)
      return false
    }
    if (result === null) {
      issues.push({
        code: `unknown-unit-${metric}`,
        category: 'data-quality',
        severity: 'warning',
        confirmation: 'unverified',
        message: `${metricLabel(metric)} has an unknown unit and was excluded.`,
        unit,
      })
      missingMetrics.push(metric)
      return false
    }
    if (!Number.isFinite(result)) {
      issues.push({
        code: `suspicious-${metric}`,
        category: 'data-quality',
        severity: 'warning',
        confirmation: 'unverified',
        message: `${metricLabel(metric)} is outside a broad plausibility range and was excluded from scoring.`,
        ...(rawValue === undefined || !Number.isFinite(rawValue) ? {} : { observedValue: rawValue }),
        unit,
      })
      return false
    }
    if (suspiciousSource) {
      issues.push({
        code: `untrusted-${metric}`,
        category: 'data-quality',
        severity: 'warning',
        confirmation: 'unverified',
        message: `${metricLabel(metric)} was excluded because its source is marked suspicious.`,
        observedValue: result,
        unit,
      })
      return false
    }
    return true
  }

  const temperatureValid = assessMeasurement(
    'engine-temperature',
    metricValues.engineTemperatureC,
    input.readings.engineTemperature?.unit ?? '°C',
    input.readings.engineTemperature !== undefined,
    input.readings.engineTemperature?.value,
  )
  const rpmValid = assessMeasurement(
    'engine-rpm',
    metricValues.engineRpm,
    input.readings.engineRpm?.unit ?? 'rpm',
    input.readings.engineRpm !== undefined,
    input.readings.engineRpm?.value,
  )
  const fuelValid = assessMeasurement(
    'fuel-level',
    metricValues.fuelPercent,
    input.readings.fuelLevel?.unit ?? '%',
    input.readings.fuelLevel !== undefined,
    input.readings.fuelLevel?.value,
  )
  const speedValid = assessMeasurement(
    'vehicle-speed',
    metricValues.speedKph,
    input.readings.speed?.unit ?? 'km/h',
    input.readings.speed !== undefined,
    input.readings.speed?.value,
  )

  const temperatureWarning = input.thresholds.engineTemperatureWarningC ??
    input.thresholds.engineTemperatureCriticalC
  if (temperatureWarning !== null) {
    if (temperatureValid) {
      coverageGroups.add('engine')
      const temperature = metricValues.engineTemperatureC!
      if (temperature > temperatureWarning) {
        const critical = input.thresholds.engineTemperatureCriticalC !== null &&
          temperature >= input.thresholds.engineTemperatureCriticalC
        addIssue(issues, {
          code: 'high-engine-temperature',
          category: 'engine',
          severity: critical ? 'critical' : 'warning',
          confirmation: isSimulated ? 'unverified' : 'observed',
          message: `Recorded engine temperature ${temperature.toFixed(1)} °C exceeds the configured warning threshold.`,
          observedValue: temperature,
          unit: '°C',
          thresholdValue: critical
            ? input.thresholds.engineTemperatureCriticalC ?? undefined
            : temperatureWarning,
        })
        groupPenalties.set('engine', Math.max(groupPenalties.get('engine') ?? 0, critical ? 35 : 25))
      }
    } else if (input.readings.engineTemperature) {
      missingMetrics.push('engine-temperature-threshold')
    }
  } else if (input.readings.engineTemperature) {
    missingMetrics.push('engine-temperature-threshold')
  }

  if (input.thresholds.engineRpmMin !== null && input.thresholds.engineRpmMax !== null) {
    if (rpmValid) {
      coverageGroups.add('engine')
      const rpm = metricValues.engineRpm!
      const ignitionOffAtIdle = input.readings.ignition === 'off' && rpm < input.thresholds.engineRpmMin
      if (!ignitionOffAtIdle && (rpm < input.thresholds.engineRpmMin || rpm > input.thresholds.engineRpmMax)) {
        addIssue(issues, {
          code: 'unusual-engine-rpm',
          category: 'engine',
          severity: 'warning',
          confirmation: isSimulated ? 'unverified' : 'observed',
          message: `Recorded engine speed ${rpm.toFixed(0)} rpm is outside the configured operating range.`,
          observedValue: rpm,
          unit: 'rpm',
          thresholdValue: rpm < input.thresholds.engineRpmMin
            ? input.thresholds.engineRpmMin
            : input.thresholds.engineRpmMax,
        })
        groupPenalties.set('engine', Math.max(groupPenalties.get('engine') ?? 0, 20))
      }
    } else if (input.readings.engineRpm) {
      missingMetrics.push('engine-rpm-threshold')
    }
  } else if (input.readings.engineRpm) {
    missingMetrics.push('engine-rpm-threshold')
  }

  const tyres = assessTyres(input.readings.tyrePressures, input.thresholds, {
    issues,
    groupPenalties,
    coverageGroups,
    isSimulated,
    suspiciousSource,
    missingMetrics,
  })

  if (input.thresholds.fuelLowPercent !== null) {
    if (fuelValid) {
      coverageGroups.add('fuel')
      const fuel = metricValues.fuelPercent!
      if (fuel < input.thresholds.fuelLowPercent) {
        addIssue(issues, {
          code: 'low-fuel-level',
          category: 'fuel',
          severity: 'warning',
          confirmation: isSimulated ? 'unverified' : 'observed',
          message: `Recorded fuel level ${fuel.toFixed(1)}% is below the configured low-fuel threshold.`,
          observedValue: fuel,
          unit: '%',
          thresholdValue: input.thresholds.fuelLowPercent,
        })
        groupPenalties.set('fuel', 20)
      }
    } else if (input.readings.fuelLevel) {
      missingMetrics.push('fuel-threshold')
    }
  } else if (input.readings.fuelLevel) {
    missingMetrics.push('fuel-threshold')
  }

  const fuelTrendEvaluated = assessFuelTrend(
    input.fuelHistory,
    input.thresholds,
    issues,
    groupPenalties,
    coverageGroups,
    isSimulated,
  )
  const speedTrendEvaluated = assessSpeed(input, speedValid, issues, groupPenalties, coverageGroups, isSimulated)
  const tyrePressureCount = tyres.filter((tyre) => tyre.pressureKpa !== null).length
  const tyreEvaluationValid = tyrePressureCount > 0 && (
    (input.thresholds.tyrePressureMinKpa !== null && input.thresholds.tyrePressureMaxKpa !== null) ||
    (input.thresholds.tyreUnevenDeltaKpa !== null && tyrePressureCount >= 2)
  )

  if (input.readings.ignition === 'off' && speedValid && metricValues.speedKph! > 1) {
    issues.push({
      code: 'ignition-speed-inconsistency',
      category: 'ignition',
      severity: 'warning',
      confirmation: 'suspected',
      message: 'Ignition is recorded as off while vehicle speed is above 1 km/h; verify both signals.',
      observedValue: metricValues.speedKph!,
      unit: 'km/h',
    })
  }

  const validMetricCount = [
    temperatureValid && (
      input.thresholds.engineTemperatureWarningC !== null ||
      input.thresholds.engineTemperatureCriticalC !== null
    ),
    rpmValid && input.thresholds.engineRpmMin !== null && input.thresholds.engineRpmMax !== null,
    fuelValid && input.thresholds.fuelLowPercent !== null,
    speedValid && (
      input.thresholds.maxSpeedKph !== null ||
      input.thresholds.maxSpeedDeltaKphPerMinute !== null
    ),
    tyreEvaluationValid,
    fuelTrendEvaluated,
    speedTrendEvaluated,
  ].filter(Boolean).length

  if (stale) {
    issues.push({
      code: 'stale-health-readings',
      category: 'data-quality',
      severity: 'info',
      confirmation: 'observed',
      message: 'The readings are older than the configured freshness window; they do not establish current vehicle condition.',
    })
  }
  if (futureObservation) {
    issues.push({
      code: 'future-health-readings',
      category: 'data-quality',
      severity: 'warning',
      confirmation: 'unverified',
      message: 'The reading timestamp is unexpectedly in the future and must be verified.',
    })
  }
  if (isSimulated) {
    issues.push({
      code: 'simulated-health-source',
      category: 'data-quality',
      severity: 'info',
      confirmation: 'unverified',
      message: 'Simulated readings are excluded from confirmed fleet-health conclusions.',
    })
  }
  for (const flag of qualityFlags) {
    if (!SUSPICIOUS_SENSOR_FLAGS.has(flag)) {
      issues.push({
        code: 'telemetry-quality-flag',
        category: 'data-quality',
        severity: 'info',
        confirmation: 'unverified',
        message: `Source quality flag: ${flag}.`,
      })
    }
  }

  const score = isSimulated || suspiciousSource || futureObservation || validMetricCount === 0
    ? null
    : Math.max(0, 100 - [...groupPenalties.values()].reduce((sum, penalty) => sum + penalty, 0))
  const healthGroupCount = [...coverageGroups].filter((group) => group !== 'motion').length
  const enoughCoverage = healthGroupCount >= 2
  const status = score === null || stale || !enoughCoverage
    ? 'unknown'
    : statusForScore(score)
  const confidence = getConfidence(healthGroupCount, stale, isSimulated, suspiciousSource)
  const qualityStatus = isSimulated
    ? 'simulated'
    : suspiciousSource || futureObservation
      ? 'suspicious'
      : stale
        ? 'stale'
        : healthGroupCount >= 2
          ? 'good'
          : 'partial'

  return {
    score,
    status,
    confidence,
    sourceType: input.sourceType,
    assessedAtMs: input.assessedAtMs,
    observedAtMs: input.observedAtMs,
    coverageGroups: [...coverageGroups],
    dataQuality: {
      status: qualityStatus,
      stale,
      validMetricCount,
      missingMetrics: [...new Set(missingMetrics)],
      qualityFlags,
    },
    measurements: {
      engineTemperatureC: temperatureValid ? metricValues.engineTemperatureC : null,
      engineRpm: rpmValid ? metricValues.engineRpm : null,
      fuelPercent: fuelValid ? metricValues.fuelPercent : null,
      speedKph: speedValid ? metricValues.speedKph : null,
      ignition: input.readings.ignition ?? null,
      tyres,
    },
    issues,
    recommendations: buildRecommendations(issues),
  }
}

export function validateVehicleHealthThresholds(
  thresholds: VehicleHealthThresholds,
): string | null {
  try {
    validateThresholds(thresholds)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : 'Thresholds are invalid.'
  }
}

type ParsedMeasurement = {
  value: number
  unit: string
  suspicious: boolean
}

function readTemperature(measurement: HealthMeasurement | undefined): number | null {
  if (!measurement) return null
  if (!Number.isFinite(measurement.value)) return null
  const celsius = measurement.unit === '°C' || measurement.unit === 'C'
    ? measurement.value
    : measurement.unit === '°F' || measurement.unit === 'F'
      ? (measurement.value - 32) * 5 / 9
      : null
  if (celsius === null) return null
  return celsius < -80 || celsius > 300
    ? Number.NaN
    : celsius
}

function readRpm(measurement: HealthMeasurement | undefined): number | null {
  if (!measurement || measurement.unit !== 'rpm' || !Number.isFinite(measurement.value)) return null
  return measurement.value < 0 || measurement.value > 30_000 ? Number.NaN : measurement.value
}

function readFuel(measurement: HealthMeasurement | undefined): number | null {
  if (!measurement || measurement.unit !== '%' || !Number.isFinite(measurement.value)) return null
  return measurement.value < 0 || measurement.value > 100 ? Number.NaN : measurement.value
}

function readSpeed(measurement: HealthMeasurement | undefined): number | null {
  if (!measurement || measurement.unit !== 'km/h' || !Number.isFinite(measurement.value)) return null
  return measurement.value < 0 || measurement.value > 500 ? Number.NaN : measurement.value
}

function parsePressure(measurement: HealthMeasurement | undefined): ParsedMeasurement | null {
  if (!measurement) return null
  if (!Number.isFinite(measurement.value)) {
    return { value: measurement.value, unit: measurement.unit, suspicious: true }
  }
  const pressureKpa = measurement.unit === 'kPa'
    ? measurement.value
    : measurement.unit === 'bar'
      ? measurement.value * 100
      : measurement.unit === 'psi'
        ? measurement.value * 6.894757293168
        : null
  if (pressureKpa === null) return null
  return {
    value: measurement.value,
    unit: measurement.unit,
    suspicious: pressureKpa <= 0 || pressureKpa > 2000,
  }
}

function assessTyres(
  readings: VehicleHealthReadings['tyrePressures'],
  thresholds: VehicleHealthThresholds,
  context: {
    issues: HealthIssue[]
    groupPenalties: Map<string, number>
    coverageGroups: Set<string>
    isSimulated: boolean
    suspiciousSource: boolean
    missingMetrics: string[]
  },
): TyreAssessment[] {
  const parsed = TYRE_POSITIONS.map((position): TyreAssessment => {
    const reading = readings?.[position]
    if (!reading) {
      context.missingMetrics.push(`tyre-${position}`)
      return { position, value: null, unit: null, pressureKpa: null, status: 'unknown' }
    }
    const pressure = parsePressure(reading)
    if (!pressure) {
      context.issues.push({
        code: `unknown-tyre-unit-${position}`,
        category: 'data-quality',
        severity: 'warning',
        confirmation: 'unverified',
        message: `${positionLabel(position)} pressure has an unknown unit and was excluded.`,
        observedValue: reading.value,
        unit: reading.unit,
      })
      return { position, value: reading.value, unit: reading.unit, pressureKpa: null, status: 'unknown' }
    }
    const pressureKpa = pressure.unit === 'kPa'
      ? pressure.value
      : pressure.unit === 'bar'
        ? pressure.value * 100
        : pressure.value * 6.894757293168
    if (pressure.suspicious || context.suspiciousSource) {
      context.issues.push({
        code: pressure.suspicious ? `suspicious-tyre-pressure-${position}` : `untrusted-tyre-pressure-${position}`,
        category: 'data-quality',
        severity: 'warning',
        confirmation: 'unverified',
        message: `${positionLabel(position)} pressure was excluded from scoring and requires verification.`,
        observedValue: pressure.value,
        unit: pressure.unit,
      })
      return { position, value: pressure.value, unit: pressure.unit, pressureKpa: null, status: 'suspicious' }
    }

    let status: TyreAssessment['status'] = 'unknown'
    if (
      thresholds.tyrePressureMinKpa !== null &&
      thresholds.tyrePressureMaxKpa !== null
    ) {
      context.coverageGroups.add('tyres')
      status = pressureKpa < thresholds.tyrePressureMinKpa
        ? 'low'
        : pressureKpa > thresholds.tyrePressureMaxKpa
          ? 'high'
          : 'normal'
      if (status === 'low' || status === 'high') {
        context.issues.push({
          code: `tyre-pressure-${status}-${position}`,
          category: 'tyres',
          severity: 'warning',
          confirmation: context.isSimulated ? 'unverified' : 'observed',
          message: `${positionLabel(position)} pressure is ${status} relative to the configured range.`,
          observedValue: pressure.value,
          unit: pressure.unit,
          thresholdValue: status === 'low'
            ? thresholds.tyrePressureMinKpa
            : thresholds.tyrePressureMaxKpa,
        })
        context.groupPenalties.set('tyres', Math.max(context.groupPenalties.get('tyres') ?? 0, 25))
      }
    } else {
      context.missingMetrics.push('tyre-pressure-thresholds')
    }
    return { position, value: pressure.value, unit: pressure.unit, pressureKpa, status }
  })

  const knownPressures = parsed.filter((tyre) => tyre.pressureKpa !== null)
  if (thresholds.tyreUnevenDeltaKpa !== null && knownPressures.length >= 2) {
    const values = knownPressures.map((tyre) => tyre.pressureKpa!)
    const difference = Math.max(...values) - Math.min(...values)
    if (difference > thresholds.tyreUnevenDeltaKpa) {
      context.coverageGroups.add('tyres')
      context.issues.push({
        code: 'uneven-tyre-pressure',
        category: 'tyres',
        severity: 'warning',
        confirmation: context.isSimulated ? 'unverified' : 'observed',
        message: `Recorded tyre pressures differ by ${difference.toFixed(1)} kPa, above the configured uneven-pressure threshold.`,
        observedValue: difference,
        unit: 'kPa',
        thresholdValue: thresholds.tyreUnevenDeltaKpa,
      })
      context.groupPenalties.set('tyres', Math.max(context.groupPenalties.get('tyres') ?? 0, 25))
    }
  }
  return parsed
}

function assessFuelTrend(
  history: VehicleHealthInput['fuelHistory'],
  thresholds: VehicleHealthThresholds,
  issues: HealthIssue[],
  penalties: Map<string, number>,
  coverageGroups: Set<string>,
  isSimulated: boolean,
): boolean {
  const maximumDrop = thresholds.fuelDropPercentPerHour
  if (maximumDrop === null || !history || history.length < 2) return false
  const ordered = [...history]
    .filter((sample) =>
      Number.isFinite(sample.timestampMs) &&
      Number.isFinite(sample.fuelPercent) &&
      sample.fuelPercent >= 0 &&
      sample.fuelPercent <= 100,
    )
    .sort((left, right) => left.timestampMs - right.timestampMs)
  if (ordered.length < 2) return false
  let evaluated = false

  for (let index = 1; index < ordered.length; index += 1) {
    const earlier = ordered[index - 1]
    const later = ordered[index]
    const elapsedHours = (later.timestampMs - earlier.timestampMs) / 3_600_000
    if (elapsedHours <= 0) continue
    evaluated = true
    const dropPerHour = (earlier.fuelPercent - later.fuelPercent) / elapsedHours
    if (dropPerHour > maximumDrop) {
      issues.push({
        code: 'potential-fuel-level-drop',
        category: 'fuel',
        severity: 'warning',
        confirmation: isSimulated ? 'unverified' : 'suspected',
        message: `Fuel level decreased by ${dropPerHour.toFixed(1)} percentage points per hour; this may reflect consumption, refuelling patterns, or sensor variation.`,
        observedValue: dropPerHour,
        unit: '%/hour',
        thresholdValue: maximumDrop,
      })
      penalties.set('fuel', Math.max(penalties.get('fuel') ?? 0, 20))
      coverageGroups.add('fuel')
      return true
    }
  }
  if (evaluated) coverageGroups.add('fuel')
  return evaluated
}

function assessSpeed(
  input: VehicleHealthInput,
  speedValid: boolean,
  issues: HealthIssue[],
  penalties: Map<string, number>,
  coverageGroups: Set<string>,
  isSimulated: boolean,
): boolean {
  const thresholds = input.thresholds
  const currentSpeed = readSpeed(input.readings.speed)
  if (speedValid && currentSpeed !== null && thresholds.maxSpeedKph !== null) {
    coverageGroups.add('motion')
    if (currentSpeed > thresholds.maxSpeedKph) {
      issues.push({
        code: 'high-vehicle-speed',
        category: 'motion',
        severity: 'warning',
        confirmation: isSimulated ? 'unverified' : 'observed',
        message: `Recorded speed ${currentSpeed.toFixed(1)} km/h exceeds the configured monitoring threshold.`,
        observedValue: currentSpeed,
        unit: 'km/h',
        thresholdValue: thresholds.maxSpeedKph,
      })
      penalties.set('motion', 10)
    }
  }
  if (thresholds.maxSpeedDeltaKphPerMinute === null || !input.speedHistory || input.speedHistory.length < 2) {
    return false
  }
  const ordered = [...input.speedHistory]
    .filter((sample) => Number.isFinite(sample.timestampMs) && Number.isFinite(sample.speedKph) && sample.speedKph >= 0 && sample.speedKph <= 500)
    .sort((left, right) => left.timestampMs - right.timestampMs)
  if (ordered.length < 2) return false
  let evaluated = false

  for (let index = 1; index < ordered.length; index += 1) {
    const earlier = ordered[index - 1]
    const later = ordered[index]
    const elapsedMinutes = (later.timestampMs - earlier.timestampMs) / 60_000
    if (elapsedMinutes <= 0) continue
    evaluated = true
    const changePerMinute = Math.abs(later.speedKph - earlier.speedKph) / elapsedMinutes
    if (changePerMinute > thresholds.maxSpeedDeltaKphPerMinute) {
      coverageGroups.add('motion')
      issues.push({
        code: 'abnormal-speed-change',
        category: 'motion',
        severity: 'warning',
        confirmation: isSimulated ? 'unverified' : 'suspected',
        message: `Speed changed by ${changePerMinute.toFixed(1)} km/h per minute; verify the observations and operating context.`,
        observedValue: changePerMinute,
        unit: 'km/h/min',
        thresholdValue: thresholds.maxSpeedDeltaKphPerMinute,
      })
      penalties.set('motion', Math.max(penalties.get('motion') ?? 0, 10))
      coverageGroups.add('motion')
      return true
    }
  }
  if (evaluated) coverageGroups.add('motion')
  return evaluated
}

function buildRecommendations(issues: readonly HealthIssue[]): HealthRecommendation[] {
  const recommendations = new Map<string, HealthRecommendation>()
  for (const issue of issues) {
    let recommendation: HealthRecommendation | null = null
    if (issue.code === 'high-engine-temperature') {
      recommendation = {
        issueCode: issue.code,
        observedProblem: issue.message,
        potentialCauses: ['Cooling-system performance or sensor accuracy may need checking.'],
        suggestedAction: 'Verify the temperature reading and inspect the cooling system.',
        diagnosis: 'not-diagnosed',
      }
    } else if (issue.code === 'unusual-engine-rpm') {
      recommendation = {
        issueCode: issue.code,
        observedProblem: issue.message,
        potentialCauses: ['Operating conditions, engine load, or sensor calibration may explain the reading.'],
        suggestedAction: 'Confirm the RPM reading and review engine operation under the same conditions.',
        diagnosis: 'not-diagnosed',
      }
    } else if (issue.code.startsWith('tyre-pressure-') || issue.code === 'uneven-tyre-pressure') {
      recommendation = {
        issueCode: issue.code,
        observedProblem: issue.message,
        potentialCauses: ['Pressure loss, load differences, temperature, or sensor variation may contribute.'],
        suggestedAction: 'Recheck each tyre with a calibrated gauge and compare with the vehicle manufacturer’s specification.',
        diagnosis: 'not-diagnosed',
      }
    } else if (issue.code === 'low-fuel-level') {
      recommendation = {
        issueCode: issue.code,
        observedProblem: issue.message,
        potentialCauses: ['The recorded fuel level may be low or the sensor may need verification.'],
        suggestedAction: 'Confirm the level and plan refuelling according to the route and operating policy.',
        diagnosis: 'not-diagnosed',
      }
    } else if (issue.code === 'potential-fuel-level-drop') {
      recommendation = {
        issueCode: issue.code,
        observedProblem: issue.message,
        potentialCauses: ['Normal consumption, refuelling, vehicle use, or sensor variation may explain the change.'],
        suggestedAction: 'Verify the readings and compare them with refuelling and operating records.',
        diagnosis: 'not-diagnosed',
      }
    } else if (issue.code === 'ignition-speed-inconsistency') {
      recommendation = {
        issueCode: issue.code,
        observedProblem: issue.message,
        potentialCauses: ['The ignition state or speed signal may be delayed or inaccurate.'],
        suggestedAction: 'Verify both signals before taking action.',
        diagnosis: 'not-diagnosed',
      }
    } else if (issue.code === 'high-vehicle-speed' || issue.code === 'abnormal-speed-change') {
      recommendation = {
        issueCode: issue.code,
        observedProblem: issue.message,
        potentialCauses: ['Road conditions, vehicle operating context, or telemetry quality may explain the pattern.'],
        suggestedAction: 'Review the observation and its context; do not treat it as a confirmed fault or violation.',
        diagnosis: 'not-diagnosed',
      }
    }
    if (recommendation && !recommendations.has(issue.code)) {
      recommendations.set(issue.code, recommendation)
    }
  }
  return [...recommendations.values()]
}

function validateThresholds(thresholds: VehicleHealthThresholds) {
  const thresholdRanges: Record<Exclude<keyof VehicleHealthThresholds, 'staleAfterSeconds'>, [number, number]> = {
    engineTemperatureWarningC: [-80, 300],
    engineTemperatureCriticalC: [-80, 300],
    engineRpmMin: [0, 30_000],
    engineRpmMax: [0, 30_000],
    tyrePressureMinKpa: [0, 2000],
    tyrePressureMaxKpa: [0, 2000],
    tyreUnevenDeltaKpa: [0, 2000],
    fuelLowPercent: [0, 100],
    fuelDropPercentPerHour: [0, 100],
    maxSpeedKph: [0, 500],
    maxSpeedDeltaKphPerMinute: [0, 500],
  }
  for (const [key, [min, max]] of Object.entries(thresholdRanges)) {
    const value = thresholds[key as keyof typeof thresholdRanges]
    if (value !== null && (!Number.isFinite(value) || value < min || value > max)) {
      throw new Error(`${key} must be between ${min} and ${max}, or null.`)
    }
  }
  if (!Number.isInteger(thresholds.staleAfterSeconds) || thresholds.staleAfterSeconds < 30 || thresholds.staleAfterSeconds > 86_400) {
    throw new Error('staleAfterSeconds must be an integer between 30 and 86400.')
  }
  if (
    thresholds.engineTemperatureCriticalC !== null &&
    thresholds.engineTemperatureWarningC !== null &&
    thresholds.engineTemperatureCriticalC < thresholds.engineTemperatureWarningC
  ) {
    throw new Error('Critical engine temperature must not be below its warning threshold.')
  }
  if (
    thresholds.engineRpmMin !== null &&
    thresholds.engineRpmMax !== null &&
    thresholds.engineRpmMin > thresholds.engineRpmMax
  ) {
    throw new Error('Minimum engine RPM must not exceed maximum engine RPM.')
  }
  if (
    thresholds.tyrePressureMinKpa !== null &&
    thresholds.tyrePressureMaxKpa !== null &&
    thresholds.tyrePressureMinKpa > thresholds.tyrePressureMaxKpa
  ) {
    throw new Error('Minimum tyre pressure must not exceed maximum tyre pressure.')
  }
}

function addIssue(issues: HealthIssue[], issue: HealthIssue) {
  if (!issues.some((existing) => existing.code === issue.code)) issues.push(issue)
}

function statusForScore(score: number): HealthStatus {
  if (score >= 90) return 'excellent'
  if (score >= 75) return 'good'
  if (score >= 50) return 'warning'
  if (score >= 25) return 'critical'
  return 'severe'
}

function getConfidence(
  groupCount: number,
  stale: boolean,
  simulated: boolean,
  suspicious: boolean,
): HealthConfidence {
  if (groupCount === 0 || simulated || suspicious) return 'unknown'
  if (stale) return 'low'
  if (groupCount >= 3) return 'high'
  if (groupCount === 2) return 'medium'
  return 'low'
}

function metricLabel(metric: string): string {
  return metric.replaceAll('-', ' ')
}

function positionLabel(position: TyrePosition): string {
  return ({
    frontLeft: 'Front left',
    frontRight: 'Front right',
    rearLeft: 'Rear left',
    rearRight: 'Rear right',
  })[position]
}
