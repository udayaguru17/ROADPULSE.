import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MAX_TELEMETRY_IMPORT_RECORDS,
  parseTelemetryFileContents,
} from '../src/telemetry/telemetryFileImport.ts'

const csvHeader = 'vehicleId,eventTimestamp,latitude,longitude,speedKph,sourceId,providerName,sourceType,providerEventId,headingDegrees'

test('parses canonical JSON arrays, records envelopes, and single records', () => {
  const record = { vehicleId: 'V-1', latitude: 12, longitude: 34 }
  assert.deepEqual(parseTelemetryFileContents(JSON.stringify([record]), 'records.json'), [record])
  assert.deepEqual(parseTelemetryFileContents(JSON.stringify({ records: [record] }), 'records.json'), [record])
  assert.deepEqual(parseTelemetryFileContents(JSON.stringify({ observations: [record] }), 'records.json'), [record])
  assert.deepEqual(parseTelemetryFileContents(JSON.stringify(record), 'record.json'), [record])
})

test('parses quoted CSV fields and ISO timestamps into the canonical record shape', () => {
  const csv = `${csvHeader}\r\nV-1,2026-11-28T10:00:00Z,12.5,34.5,42,source-a,"Provider, Inc.",gps,event-1,90\r\n`
  const [record] = parseTelemetryFileContents(csv, 'telemetry.csv') as Record<string, unknown>[]
  assert.deepEqual(record, {
    vehicleId: 'V-1',
    eventTimestamp: '2026-11-28T10:00:00Z',
    latitude: 12.5,
    longitude: 34.5,
    speedKph: 42,
    sourceId: 'source-a',
    providerName: 'Provider, Inc.',
    sourceType: 'gps',
    providerEventId: 'event-1',
    headingDegrees: 90,
  })
})

test('parses device-identified CSV for integration mappings', () => {
  const csv = `deviceId,eventTimestamp,latitude,longitude,speedKph,providerEventId\ntracker-7,1795860000000,12,34,0,event-1`
  const [record] = parseTelemetryFileContents(csv, 'integration.csv', 'deviceId') as Record<string, unknown>[]
  assert.equal(record.deviceId, 'tracker-7')
  assert.equal(record.vehicleId, undefined)
})

test('parses numeric epoch milliseconds from CSV without guessing timestamp units', () => {
  const csv = `${csvHeader}\nV-1,1795860000000,12,34,0,source-a,Provider,gps,event-1,\n`
  const [record] = parseTelemetryFileContents(csv, 'telemetry.csv') as Record<string, unknown>[]
  assert.equal(record.eventTimestamp, 1_795_860_000_000)
  assert.equal(record.headingDegrees, undefined)
})

test('rejects invalid file shapes, CSV headers, row widths, and oversized imports', () => {
  assert.throws(() => parseTelemetryFileContents('not json', 'records.json'), /valid JSON/)
  assert.throws(() => parseTelemetryFileContents('a,b\n1,2', 'records.csv'), /missing required columns/)
  assert.throws(() => parseTelemetryFileContents(`${csvHeader}\nV-1,2026-11-28T10:00:00Z`, 'records.csv'), /expected/)
  assert.throws(() => parseTelemetryFileContents('x', 'records.txt'), /\.csv or \.json/)
  const records = Array.from({ length: MAX_TELEMETRY_IMPORT_RECORDS + 1 }, () => ({}))
  assert.throws(() => parseTelemetryFileContents(JSON.stringify(records), 'records.json'), /at most/)
})
