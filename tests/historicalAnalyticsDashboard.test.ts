import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createHistoricalAnalyticsQuery,
  parseHistoricalDateRange,
  resolveHistoricalVehicleIds,
} from '../src/analytics/historicalAnalyticsDashboard.ts'

const vehicles = [
  { externalId: 'RP-001', fleetId: 'fleet-a' },
  { externalId: 'RP-002', fleetId: 'fleet-a' },
  { externalId: 'RP-003', fleetId: 'fleet-b' },
]

test('creates inclusive UTC date filters for the historical retrieval service', () => {
  assert.deepEqual(parseHistoricalDateRange('2026-11-27', '2026-11-28'), {
    fromTimestampMs: Date.parse('2026-11-27T00:00:00.000Z'),
    toTimestampMs: Date.parse('2026-11-28T23:59:59.999Z'),
  })
})

test('rejects invalid and reversed historical date ranges', () => {
  assert.throws(() => parseHistoricalDateRange('2026-02-30', '2026-03-01'), RangeError)
  assert.throws(() => parseHistoricalDateRange('2026-11-28', '2026-11-27'), RangeError)
})

test('resolves fleet and vehicle filters only to registered vehicles in the selected fleet', () => {
  assert.deepEqual(resolveHistoricalVehicleIds(vehicles, 'fleet-a', ''), ['RP-001', 'RP-002'])
  assert.deepEqual(resolveHistoricalVehicleIds(vehicles, 'fleet-b', 'RP-001'), [])
  assert.deepEqual(resolveHistoricalVehicleIds(vehicles, '', 'RP-003'), ['RP-003'])
  assert.equal(resolveHistoricalVehicleIds(vehicles, '', ''), undefined)
  assert.deepEqual(resolveHistoricalVehicleIds([], 'fleet-empty', ''), [])
})

test('builds organization-scoped, paginated queries with the selected filters', () => {
  assert.deepEqual(
    createHistoricalAnalyticsQuery(
      'org-1',
      '2026-11-27',
      '2026-11-28',
      vehicles,
      'fleet-a',
      'RP-002',
      3,
      50,
    ),
    {
      organizationId: 'org-1',
      fromTimestampMs: Date.parse('2026-11-27T00:00:00.000Z'),
      toTimestampMs: Date.parse('2026-11-28T23:59:59.999Z'),
      vehicleIds: ['RP-002'],
      page: 3,
      pageSize: 50,
    },
  )
})
