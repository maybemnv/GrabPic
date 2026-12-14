import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const account = 'a'.repeat(32)
const worker = 'grabpic-staging'
const api = 'https://' + worker + '.test-account.workers.dev'
const web = 'https://grabpic-staging.pages.dev'
const r2 = 'https://' + account + '.r2.cloudflarestorage.com'
const bucket = 'grabpic-staging-photos'

function run(script: string, mock: string, mode = '') {
  const folder = mkdtempSync(join(tmpdir(), 'grabpic-acceptance-'))
  try {
    const manifest = join(folder, 'manifest.json')
    writeFileSync(
      manifest,
      JSON.stringify({
        selfie: 'sample.jpg',
        photos: [
          { path: 'sample.jpg', match: true },
          { path: 'sample.jpg', match: false },
        ],
      }),
    )
    writeFileSync(join(folder, 'sample.jpg'), Buffer.from([255, 216, 255, 217]))
    const preload = join(folder, 'mock.mjs')
    writeFileSync(preload, mock)
    const result = spawnSync(
      process.execPath,
      ['--import', preload, 'scripts/' + script, manifest],
      {
        encoding: 'utf8',
        timeout: 8000,
        env: {
          ...process.env,
          API_ORIGIN: api,
          WEB_ORIGIN: web,
          STAGING_R2_ORIGIN: r2,
          STAGING_R2_BUCKET: bucket,
          RUN_GRABPIC_ACCEPTANCE: 'staging',
          FIXTURE_MODE: mode,
          STAGING_CF_ACCOUNT_ID: account,
          STAGING_CF_READ_TOKEN: 'cf-test-token',
          STAGING_CONVEX_ORIGIN: 'https://staging-fixture.convex.cloud',
          STAGING_PROCESSOR_ORIGIN: 'https://staging-fixture.onrender.com',
          STAGING_PROCESSING_QUEUE: 'grabpic-staging-jobs',
          STAGING_DEAD_LETTER_QUEUE: 'grabpic-staging-dead',
          PROCESSOR_ORIGIN: 'https://staging-fixture.onrender.com',
          PROCESSOR_TOKEN: 'processor-test-token',
          PROCESSOR_CALLBACK_TOKEN: '',
        },
      },
    )
    if (result.error) throw result.error
    return { status: result.status, output: result.stdout + result.stderr }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

const stagingMock = `
import assert from 'node:assert/strict'
const e = process.env
const worker = 'grabpic-staging'
const deployment = '00000000-0000-4000-8000-000000000001'
const eventId = 'evt_12345678'
const event = '/events/' + eventId
const prefix = 'events/' + eventId + '/'
const invite = 'a'.repeat(32)
const ids = ['photo_11111111', 'photo_22222222']
const asset = (key) => e.STAGING_R2_ORIGIN + '/' + e.STAGING_R2_BUCKET + '/' + key
const keys = ids.flatMap((id) => ['', 'thumbs/200/', 'thumbs/800/'].map((dir) => prefix + dir + id + '.jpg'))
let deleted = false
globalThis.fetch = async (input, options = {}) => {
  const url = new URL(input)
  const path = url.pathname
  const method = options.method ?? 'GET'
  const json = (body, status = 200) => Response.json(body, { status })
  const cf = (result, result_info) => json({ success: true, result, result_info })
  if (url.origin === 'https://api.cloudflare.com') {
    assert.equal(method, 'GET')
    assert.equal(options.headers.Authorization, 'Bearer cf-test-token')
    if (path.endsWith('/workers/subdomain')) return cf({ subdomain: 'test-account' })
    if (path.endsWith('/workers/scripts/' + worker + '/subdomain')) return cf({ enabled: true })
    if (path.endsWith('/deployments') && e.FIXTURE_MODE === 'denied') return json({}, 403)
    if (path.endsWith('/deployments')) return cf({ deployments: [{ versions: [{ version_id: deployment, percentage: 100 }] }] })
    if (path.endsWith('/versions/' + deployment)) {
      const bindings = Object.entries({
        CONVEX_URL: e.FIXTURE_MODE === 'convex' ? 'https://rare-mole-267.convex.cloud' : e.STAGING_CONVEX_ORIGIN,
        R2_BUCKET: e.STAGING_R2_BUCKET, R2_ENDPOINT: e.STAGING_R2_ORIGIN, WEB_BASE_URL: e.WEB_ORIGIN,
        PROCESSOR_WEBHOOK_URL: e.STAGING_PROCESSOR_ORIGIN + '/process',
        PROCESSOR_CANCEL_URL: e.STAGING_PROCESSOR_ORIGIN + '/cancel',
        PROCESSOR_EMBEDDING_URL: e.STAGING_PROCESSOR_ORIGIN + '/embed',
      }).map(([name, text]) => ({ name, text, type: 'plain_text' }))
      bindings.push({ name: 'PHOTOS', type: 'r2_bucket', bucket_name: e.STAGING_R2_BUCKET })
      bindings.push({ name: 'PROCESSING_QUEUE', type: 'queue',
        queue_name: e.FIXTURE_MODE === 'queue' ? 'grabpic-processing' : e.STAGING_PROCESSING_QUEUE })
      return cf({ id: deployment, resources: { bindings } })
    }
    if (path.endsWith('/queues')) return cf([e.STAGING_PROCESSING_QUEUE, e.STAGING_DEAD_LETTER_QUEUE].map((queue_name, index) => ({
      queue_name, consumers_total_count: 1,
      consumers: [{ type: 'worker', script_name: worker,
        dead_letter_queue: index === 0 ? e.STAGING_DEAD_LETTER_QUEUE : '' }],
    })))
    if (path.endsWith('/objects')) {
      if (url.searchParams.get('prefix') === 'events/__acceptance_preflight__/') return cf([], { is_truncated: false })
      assert.equal(url.searchParams.get('prefix'), prefix)
      const result = deleted ? (e.FIXTURE_MODE === 'leftover' ? [keys.at(-1)] : [])
        : e.FIXTURE_MODE === 'missing-thumbnail' ? keys.slice(0, -1) : keys
      return cf(result.map((key) => ({ key })), { is_truncated: false })
    }
  }
  if (url.origin === e.WEB_ORIGIN) return Response.redirect(e.WEB_ORIGIN + '/attendee?invite=' + invite, 302)
  if (url.origin === e.STAGING_R2_ORIGIN) return method === 'PUT' || deleted
    ? new Response(null, { status: deleted ? 404 : 200 })
    : new Response('fixture', { headers: { 'Content-Type': 'image/jpeg' } })
  assert.equal(url.origin, e.API_ORIGIN)
  if (path === '/events') {
    console.log('CREATE_REQUEST')
    return json({ eventId, organizerToken: 'fixture', shareUrl: e.WEB_ORIGIN + '/e/' + invite }, 201)
  }
  if (path === '/events/lookup' || path === '/events/invite/' + invite) return json({ eventId })
  if (path === event + '/upload') return json({ uploadUrls: ids.map((photoId) => ({ photoId, uploadUrl: asset(prefix + photoId + '.jpg') })) })
  if (path === event + '/upload/confirm') return json({ jobId: 'job_fixture' }, 202)
  if (path === event + '/status') return json({ status: 'ready', photoCount: 2 })
  if (path === event + '/match') return json({ matches: [{ photoId: ids[0], url: asset(keys[0]), thumbnailUrl: asset(keys[2]) }] })
  if (path === event && method === 'DELETE') {
    deleted = true
    return json({ deleted: true })
  }
  if (path === event && deleted) return json({}, 404)
  throw new Error('Unexpected fetch')
}
`

it.each(['convex', 'queue'])(
  'rejects a staging Worker with production %s before event creation',
  (mode) => {
    const result = run('staging-acceptance.mjs', stagingMock, mode)
    expect(result.status).toBe(1)
    expect(result.output).toContain('Staging binding mismatch')
    expect(result.output).not.toContain('CREATE_REQUEST')
  },
)

it('fails closed when authenticated Cloudflare metadata is unavailable', () => {
  const result = run('staging-acceptance.mjs', stagingMock, 'denied')
  expect(result.status).toBe(1)
  expect(result.output).toContain('Staging Cloudflare metadata request failed (403)')
  expect(result.output).not.toContain('CREATE_REQUEST')
})

it('fails when any expected thumbnail was never generated and still runs cleanup', () => {
  const result = run('staging-acceptance.mjs', stagingMock, 'missing-thumbnail')
  expect(result.status).toBe(1)
  expect(result.output).toContain('Expected every uploaded original and both thumbnail sizes')
  expect(result.output).toContain('R2 event prefix is empty after deletion')
})

it('confirms an empty R2 event prefix separately from signed gallery access', () => {
  const result = run('staging-acceptance.mjs', stagingMock)
  expect(result.status).toBe(0)
  expect(result.output).toContain('Verified 6 R2 objects before deletion')
  expect(result.output).toContain('R2 event prefix is empty after deletion')
  expect(result.output).toContain('Previously signed gallery URLs are inaccessible')
})

it('fails deletion if a nonmatching photo thumbnail remains even when signed links return 404', () => {
  const result = run('staging-acceptance.mjs', stagingMock, 'leftover')
  expect(result.status).toBe(1)
  expect(result.output).toContain('R2 event prefix is not empty after deletion')
})

it('probes missing, incorrect, and valid processor tokens on all three paths', () => {
  const result = run(
    'check-deployment.mjs',
    `
    const e = process.env
    globalThis.fetch = async (input, options = {}) => {
      const url = new URL(input)
      const path = url.pathname
      if (url.origin === e.WEB_ORIGIN) return Response.redirect(e.WEB_ORIGIN + '/attendee?invite=' + '0'.repeat(32), 302)
      if (path === '/health' || path === '/health/processing') return Response.json({ status: 'ok', database: 'connected' })
      if (path === '/events') return new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': e.WEB_ORIGIN } })
      if (path === '/ready') return Response.json({ status: 'ready' })
      const auth = options.headers?.Authorization
      if (path === '/internal/processor/results') return new Response(null, { status: 401 })
      const result = auth === 'Bearer ' + e.PROCESSOR_TOKEN ? 'valid' : auth ? 'wrong' : 'missing'
      console.log(path + ' ' + result)
      return new Response(null, { status: result === 'valid' ? 422 : 401 })
    }
  `,
  )
  expect(result.status).toBe(0)
  for (const path of ['/process', '/cancel', '/embed']) {
    for (const auth of ['missing', 'wrong', 'valid'])
      expect(result.output).toContain(path + ' ' + auth)
  }
})
