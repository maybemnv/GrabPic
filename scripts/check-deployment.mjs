import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const { WEB_ORIGIN, API_ORIGIN, PROCESSOR_ORIGIN, PROCESSOR_TOKEN, PROCESSOR_CALLBACK_TOKEN } =
  process.env

function origin(value) {
  const url = new URL(value)
  assert(url.protocol === 'https:' && url.origin === value, 'Supply an exact HTTPS origin')
  return url.origin
}

const web = origin(WEB_ORIGIN)
const api = origin(API_ORIGIN)
const processor = PROCESSOR_ORIGIN && origin(PROCESSOR_ORIGIN)

async function check(
  label,
  url,
  expected,
  options = {},
  validate = () => true,
  timeoutMs = 15_000,
) {
  try {
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      ...options,
    })
    assert.equal(response.status, expected)
    assert(await validate(response), 'Unexpected response')
    console.log(label + ': OK')
    return true
  } catch (error) {
    process.exitCode = 1
    console.error(label + ': ' + error.message)
    return false
  }
}

function post(token) {
  return {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    body: '{}',
  }
}

const fixtureInvite = '0'.repeat(32)
await Promise.all([
  check(
    'Pages invite',
    web + '/e/' + fixtureInvite,
    302,
    {},
    (r) =>
      new URL(r.headers.get('location'), web).href === web + '/attendee?invite=' + fixtureInvite,
  ),
  check('Worker liveness', api + '/health', 200, {}, async (r) => (await r.json()).status === 'ok'),
  check(
    'Worker Convex access',
    api + '/health/processing',
    200,
    {},
    async (r) => (await r.json()).database === 'connected',
  ),
  check(
    'Worker browser CORS',
    api + '/events',
    204,
    {
      method: 'OPTIONS',
      headers: { Origin: web, 'Access-Control-Request-Method': 'POST' },
    },
    (r) => r.headers.get('access-control-allow-origin') === web,
  ),
  check('Callback rejects missing token', api + '/internal/processor/results', 401, post()),
  ...(PROCESSOR_CALLBACK_TOKEN
    ? [
        check(
          'Callback validates authenticated empty payload',
          api + '/internal/processor/results',
          400,
          post(PROCESSOR_CALLBACK_TOKEN),
        ),
      ]
    : []),
])
if (processor) {
  const ready = await check(
    'Processor model readiness',
    processor + '/ready',
    200,
    {},
    async (response) => (await response.json()).status === 'ready',
    90_000,
  )
  if (ready) {
    const wrong = 'grabpic-invalid-probe-' + randomUUID()
    for (const path of ['/process', '/cancel', '/embed']) {
      await check('Processor rejects missing token ' + path, processor + path, 401, post())
      await check('Processor rejects incorrect token ' + path, processor + path, 401, post(wrong))
      if (PROCESSOR_TOKEN) {
        await check('Processor authenticates ' + path, processor + path, 422, post(PROCESSOR_TOKEN))
      }
    }
  } else {
    console.log('Processor authentication checks skipped because readiness failed')
  }
}
if (!PROCESSOR_CALLBACK_TOKEN) console.log('Authenticated Worker callback check skipped')
if (!processor || !PROCESSOR_TOKEN) console.log('Authenticated processor checks skipped')
