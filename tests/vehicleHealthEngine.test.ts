import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_VEHICLE_HEALTH_THRESHOLDS,
  evaluateVehicleHealth,
  validateVehicleHealthThresholds,
  type VehicleHealthInput,
  type VehicleHealthThresholds,
} from '../src/health/vehicleHealthEngine.ts'

const now = Date.parse('2026-11-28T12:00:00.000Z')

function input(overrides: Partial<VehicleHealthInput> = {}): VehicleHealthInput {
  return {
    readings: {},
    thresholds: {
      ...DEFAULT_VEHICLE_HEALTH_THRESHOLDS,
      engineTemperatureWarningC: 110,
      engineTemperatureCriticalC: 125,
      engineRpmMin: 600,
      engineRpmMax: 3500,
      tyrePressureMinKpa: 250,
      tyrePressureMaxKpa: 900,
      tyreUnevenDeltaKpa: 80,
      fuelLowPercent: 15,
      maxSpeedKph: 120,
    },
    assessedAtMs: now,
    observedAtMs: now,
    sourceType: 'manual',
    ...overrides,
  }
}

test('scores measured readings only and converts explicit temperature and tyre units', () => {
  const result = evaluateVehicleHealth(input({
    readings: {
      engineTemperature: { value: 230, unit: '°F' },
      fuelLevel: { value: 50, unit: '%' },
      tyrePressures: {
        frontLeft: { value: 35, unit: 'psi' },
        frontRight: { value: 2.4, unit: 'bar' },
      },
    },
    thresholds: {
      ...input().thresholds,
      tyrePressureMinKpa: 230,
    },
  }))

  assert.equal(result.measurements.engineTemperatureC, 110)
  assert.equal(result.measurements.tyres[0].pressureKpa, 35 * 6.894757293168)
  assert.equal(result.score, 100)
  assert.equal(result.status, 'excellent')
  assert.equal(result.dataQuality.validMetricCount, 3)
})

test('missing sensors remain unknown rather than being scored as unhealthy', () => {
  const result = evaluateVehicleHealth(input())

  assert.equal(result.score, null)
  assert.equal(result.status, 'unknown')
  assert.equal(result.confidence, 'unknown')
  assert.equal(result.dataQuality.validMetricCount, 0)
  assert.equal(result.measurements.tyres.every((tyre) => tyre.status === 'unknown'), true)
})

test('high engine temperature produces an evidence-based recommendation without a diagnosis', () => {
  const result = evaluateVehicleHealth(input({
    readings: {
      engineTemperature: { value: 130, unit: 'C' },
      fuelLevel: { value: 45, unit: '%' },
    },
  }))

  assert.equal(result.score, 65)
  assert.equal(result.status, 'warning')
  assert.equal(result.issues.some((issue) => issue.code === 'high-engine-temperature'), true)
  assert.equal(result.recommendations[0].diagnosis, 'not-diagnosed')
  assert.match(result.recommendations[0].suggestedAction, /Verify/)
})

test('reports RPM outside the configured range without double-counting an engine warning', () => {
  const result = evaluateVehicleHealth(input({
    readings: {
      engineTemperature: { value: 130, unit: 'C' },
      engineRpm: { value: 5000, unit: 'rpm' },
      fuelLevel: { value: 60, unit: '%' },
    },
  }))

  assert.equal(result.issues.some((issue) => issue.code === 'high-engine-temperature'), true)
  assert.equal(result.issues.some((issue) => issue.code === 'unusual-engine-rpm'), true)
  assert.equal(result.score, 65)
})

test('detects individual low tyres and uneven pressure without double-counting tyre penalties', () => {
  const result = evaluateVehicleHealth(input({
    readings: {
      tyrePressures: {
        frontLeft: { value: 180, unit: 'kPa' },
        frontRight: { value: 300, unit: 'kPa' },
        rearLeft: { value: 300, unit: 'kPa' },
        rearRight: { value: 300, unit: 'kPa' },
      },
      fuelLevel: { value: 60, unit: '%' },
    },
  }))

  assert.equal(result.measurements.tyres[0].status, 'low')
  assert.equal(result.issues.some((issue) => issue.code === 'uneven-tyre-pressure'), true)
  assert.equal(result.score, 75)
})

test('detects low fuel and potential drops only with timed observations', () => {
  const result = evaluateVehicleHealth(input({
    readings: {
      engineRpm: { value: 1200, unit: 'rpm' },
      fuelLevel: { value: 8, unit: '%' },
    },
    thresholds: {
      ...input().thresholds,
      fuelDropPercentPerHour: 30,
    },
    fuelHistory: [
      { timestampMs: now - 3_600_000, fuelPercent: 80 },
      { timestampMs: now, fuelPercent: 20 },
    ],
  }))

  assert.equal(result.issues.some((issue) => issue.code === 'low-fuel-level'), true)
  assert.equal(result.issues.some((issue) => issue.code === 'potential-fuel-level-drop'), true)
  assert.equal(
    evaluateVehicleHealth(input({
      readings: { fuelLevel: { value: 8, unit: '%' } },
    })).issues.some((issue) => issue.code === 'potential-fuel-level-drop'),
    false,
  )
})

test('stale measurements retain an observed score but cannot be labelled current health', () => {
  const result = evaluateVehicleHealth(input({
    readings: {
      engineTemperature: { value: 80, unit: 'C' },
      fuelLevel: { value: 60, unit: '%' },
    },
    observedAtMs: now - 600_000,
  }))

  assert.equal(result.score, 100)
  assert.equal(result.status, 'unknown')
  assert.equal(result.dataQuality.stale, true)
  assert.equal(result.issues.some((issue) => issue.code === 'stale-health-readings'), true)
})

test('invalid or unknown-unit readings are excluded from scoring', () => {
  const result = evaluateVehicleHealth(input({
    readings: {
      engineTemperature: { value: 500, unit: 'C' },
      engineRpm: { value: 1200, unit: 'unknown-rpm-unit' },
      tyrePressures: { frontLeft: { value: 30, unit: 'unknown-pressure-unit' } },
    },
  }))

  assert.equal(result.score, null)
  assert.equal(result.measurements.engineTemperatureC, null)
  assert.equal(result.measurements.engineRpm, null)
  assert.equal(result.measurements.tyres[0].status, 'unknown')
  assert.equal(result.issues.some((issue) => issue.confirmation === 'unverified'), true)
})

test('suspicious and simulated observations cannot produce confirmed health scores', () => {
  const suspicious = evaluateVehicleHealth(input({
    readings: {
      engineTemperature: { value: 130, unit: 'C' },
      fuelLevel: { value: 8, unit: '%' },
    },
    qualityFlags: ['suspicious'],
  }))
  const simulated = evaluateVehicleHealth(input({
    readings: {
      engineTemperature: { value: 130, unit: 'C' },
      fuelLevel: { value: 8, unit: '%' },
    },
    sourceType: 'simulation',
  }))

  assert.equal(suspicious.score, null)
  assert.equal(suspicious.issues.some((issue) => issue.confirmation === 'unverified'), true)
  assert.equal(simulated.score, null)
  assert.equal(simulated.status, 'unknown')
  assert.equal(simulated.issues.some((issue) => issue.code === 'simulated-health-source'), true)
})

test('detects speed changes and ignition inconsistencies as unconfirmed observations', () => {
  const result = evaluateVehicleHealth(input({
    readings: {
      speed: { value: 45, unit: 'km/h' },
      ignition: 'off',
    },
    thresholds: {
      ...input().thresholds,
      maxSpeedDeltaKphPerMinute: 25,
    },
    speedHistory: [
      { timestampMs: now - 60_000, speedKph: 0 },
      { timestampMs: now, speedKph: 45 },
    ],
  }))

  assert.equal(result.issues.some((issue) => issue.code === 'abnormal-speed-change' && issue.confirmation === 'suspected'), true)
  assert.equal(result.issues.some((issue) => issue.code === 'ignition-speed-inconsistency'), true)
})

test('motion-only readings do not establish a mechanical health status', () => {
  const result = evaluateVehicleHealth(input({
    readings: { speed: { value: 45, unit: 'km/h' } },
  }))

  assert.equal(result.score, 100)
  assert.equal(result.status, 'unknown')
  assert.equal(result.confidence, 'unknown')
  assert.deepEqual(result.coverageGroups, ['motion'])
})

test('maps severe multi-system evidence to the lowest health band', () => {
  const result = evaluateVehicleHealth(input({
    readings: {
      engineTemperature: { value: 130, unit: 'C' },
      tyrePressures: { frontLeft: { value: 180, unit: 'kPa' } },
      fuelLevel: { value: 8, unit: '%' },
      speed: { value: 150, unit: 'km/h' },
    },
    thresholds: {
      ...input().thresholds,
      maxSpeedKph: 120,
    },
  }))

  assert.equal(result.score, 10)
  assert.equal(result.status, 'severe')
})

test('validates organization-configurable thresholds and score boundaries', () => {
  const invalidThresholds = {
    ...DEFAULT_VEHICLE_HEALTH_THRESHOLDS,
    engineRpmMin: 4000,
    engineRpmMax: 1000,
  } satisfies VehicleHealthThresholds

  assert.match(validateVehicleHealthThresholds(invalidThresholds) ?? '', /must not exceed/)
  assert.equal(validateVehicleHealthThresholds(DEFAULT_VEHICLE_HEALTH_THRESHOLDS), null)
})
