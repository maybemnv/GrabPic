import { afterEach, expect, it, vi } from 'vitest'
import { createSentryReporter } from '../apps/api/src/lib/sentry'

afterEach(() => vi.unstubAllGlobals())

it('sends an error envelope to the DSN project without credentials in the fetch URL', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }))
  vi.stubGlobal('fetch', send)
  const waitUntil = vi.fn()
  const dsn = 'https://public-key@sentry.example.test/prefix/123'
  createSentryReporter(dsn, waitUntil).captureMessage(
    'Processor job failed',
    { attempt: 2 },
    'error',
  )

  expect(waitUntil).toHaveBeenCalledOnce()
  await waitUntil.mock.calls[0][0]
  expect(send.mock.calls[0][0]).toBe('https://sentry.example.test/prefix/api/123/envelope/')
  const init = send.mock.calls[0][1]
  expect(init?.headers).toEqual({ 'Content-Type': 'application/x-sentry-envelope' })
  const [header, item, event] = String(init?.body)
    .split('\n')
    .map((line) => JSON.parse(line))
  expect(header).toEqual({ dsn, event_id: event.event_id })
  expect(event.event_id).toMatch(/^[0-9a-f]{32}$/)
  expect(item).toEqual({ type: 'event' })
  expect(event).toMatchObject({ level: 'error', extra: { attempt: 2 } })
})
