import test from 'node:test'
import assert from 'node:assert/strict'
import {
  calculateOSRMRoutes,
  RoutingUnavailableError,
} from '../src/services/osrmRouting.ts'

test('rejects invalid or undersized route inputs before network access', async () => {
  await assert.rejects(
    () => calculateOSRMRoutes([{ latitude: 37.7, longitude: -122.4 }]),
    /at least an origin/,
  )
  await assert.rejects(
    () => calculateOSRMRoutes([
      { latitude: 91, longitude: -122.4 },
      { latitude: 37.7, longitude: -122.4 },
    ]),
    /valid latitude/,
  )
})

test('normalizes a valid OSRM route and alternatives', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({
    code: 'Ok',
    routes: [
      {
        distance: 1250,
        duration: 300,
        geometry: { type: 'LineString', coordinates: [[-122.4, 37.7], [-122.39, 37.71]] },
      },
      {
        distance: 1400,
        duration: 330,
        geometry: { type: 'LineString', coordinates: [[-122.4, 37.7], [-122.38, 37.72], [-122.39, 37.71]] },
      },
    ],
  }), { status: 200 })
  try {
    const result = await calculateOSRMRoutes([
      { latitude: 37.7, longitude: -122.4 },
      { latitude: 37.71, longitude: -122.39 },
    ])
    assert.equal(result.provider, 'OSRM public routing API')
    assert.equal(result.distanceMeters, 1250)
    assert.equal(result.durationSeconds, 300)
    assert.equal(result.geometry.length, 2)
    assert.equal(result.alternatives.length, 1)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('reports network and provider failures without fabricating routes', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new TypeError('network unavailable') }
  try {
    await assert.rejects(
      () => calculateOSRMRoutes([
        { latitude: 37.7, longitude: -122.4 },
        { latitude: 37.71, longitude: -122.39 },
      ]),
      RoutingUnavailableError,
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})
