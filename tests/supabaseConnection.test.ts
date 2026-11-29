import assert from 'node:assert/strict'
import test from 'node:test'
import { checkSupabaseConnection } from '../src/lib/supabaseConnection.ts'

test('reports missing configuration without making a request', async () => {
  const status = await checkSupabaseConnection({ url: '', anonKey: '' }, async () => {
    throw new Error('fetch should not be called')
  })

  assert.equal(status.state, 'not-configured')
})

test('checks Supabase Auth health with the public key', async () => {
  let requestedUrl = ''
  let requestedKey = ''
  const status = await checkSupabaseConnection(
    { url: 'http://127.0.0.1:55321/', anonKey: 'public-test-key' },
    async (input, init) => {
      requestedUrl = String(input)
      requestedKey = new Headers(init?.headers).get('apikey') ?? ''
      return new Response('ok', { status: 200 })
    },
  )

  assert.equal(status.state, 'connected')
  assert.equal(requestedUrl, 'http://127.0.0.1:55321/auth/v1/health')
  assert.equal(requestedKey, 'public-test-key')
})

test('reports HTTP and network failures explicitly', async () => {
  const httpStatus = await checkSupabaseConnection(
    { url: 'http://127.0.0.1:55321', anonKey: 'public-test-key' },
    async () => new Response('unavailable', { status: 503 }),
  )
  const networkStatus = await checkSupabaseConnection(
    { url: 'http://127.0.0.1:55321', anonKey: 'public-test-key' },
    async () => {
      throw new Error('connection refused')
    },
  )

  assert.equal(httpStatus.state, 'unavailable')
  assert.match(httpStatus.message, /503/)
  assert.equal(networkStatus.state, 'unavailable')
  assert.match(networkStatus.message, /connection refused/)
})
