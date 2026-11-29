import assert from 'node:assert/strict'
import test from 'node:test'
import {
  startTelemetryPolling,
  type TelemetryPollScheduler,
} from '../src/telemetry/telemetryPolling.ts'

class ManualScheduler implements TelemetryPollScheduler {
  private nextId = 1
  readonly tasks = new Map<number, () => void>()

  schedule(callback: () => void): number {
    const id = this.nextId++
    this.tasks.set(id, callback)
    return id
  }

  cancel(handle: number): void {
    this.tasks.delete(handle)
  }

  runNext(): void {
    const entry = this.tasks.entries().next().value as [number, () => void] | undefined
    if (!entry) throw new Error('No scheduled polling task is available.')
    this.tasks.delete(entry[0])
    entry[1]()
  }
}

async function flushPromises() {
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

test('polls again after success, reports failures, and stops its timer on cleanup', async () => {
  const scheduler = new ManualScheduler()
  const received: string[] = []
  const failures: unknown[] = []
  let calls = 0
  const stop = startTelemetryPolling({
    load: async () => {
      calls += 1
      if (calls === 2) throw new Error('temporary network failure')
      return `snapshot-${calls}`
    },
    onSuccess: (value) => received.push(value),
    onError: (error) => failures.push(error),
    intervalMs: 30_000,
    scheduler,
  })

  await flushPromises()
  assert.deepEqual(received, ['snapshot-1'])
  assert.equal(scheduler.tasks.size, 1)
  scheduler.runNext()
  await flushPromises()
  assert.equal(failures.length, 1)
  assert.match(String(failures[0]), /temporary network failure/)
  assert.equal(scheduler.tasks.size, 1)
  scheduler.runNext()
  await flushPromises()
  assert.deepEqual(received, ['snapshot-1', 'snapshot-3'])
  assert.equal(calls, 3)

  stop()
  assert.equal(scheduler.tasks.size, 0)
})

test('does not publish an in-flight result after cleanup', async () => {
  const scheduler = new ManualScheduler()
  let resolveLoad: ((value: number) => void) | undefined
  const received: number[] = []
  const stop = startTelemetryPolling({
    load: () => new Promise((resolve) => { resolveLoad = resolve }),
    onSuccess: (value) => received.push(value),
    onError: () => assert.fail('Unexpected polling error.'),
    intervalMs: 30_000,
    scheduler,
  })

  stop()
  resolveLoad?.(1)
  await flushPromises()
  assert.deepEqual(received, [])
  assert.equal(scheduler.tasks.size, 0)
})

test('rejects intervals shorter than one second', () => {
  assert.throws(() => startTelemetryPolling({
    load: async () => true,
    onSuccess: () => undefined,
    onError: () => undefined,
    intervalMs: 999,
    scheduler: new ManualScheduler(),
  }), /at least one second/)
})
