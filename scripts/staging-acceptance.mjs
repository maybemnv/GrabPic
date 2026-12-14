import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { stagingCloudflare } from './staging-cloudflare.mjs'

const { API_ORIGIN, WEB_ORIGIN, STAGING_R2_ORIGIN, STAGING_R2_BUCKET, RUN_GRABPIC_ACCEPTANCE } =
  process.env
const productionOrigin =
  /(?:^|\.)(?:grabpic\.app|grabpic\.pages\.dev|grabpic-api\.manavkauahal99\.workers\.dev|grabpic-duo6\.onrender\.com)$/
assert.equal(RUN_GRABPIC_ACCEPTANCE, 'staging', 'Explicit staging opt-in required')
for (const value of [API_ORIGIN, WEB_ORIGIN]) {
  const url = new URL(value)
  assert(
    url.protocol === 'https:' && url.origin === value && !productionOrigin.test(url.hostname),
    'Use dedicated HTTPS staging origins',
  )
}
const r2 = new URL(STAGING_R2_ORIGIN)
assert(
  r2.protocol === 'https:' &&
    r2.origin === STAGING_R2_ORIGIN &&
    /\.r2\.cloudflarestorage\.com$/.test(r2.hostname),
  'Supply the dedicated staging R2 endpoint',
)
assert(
  /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(STAGING_R2_BUCKET ?? '') &&
    STAGING_R2_BUCKET !== 'grabpic-photos',
  'Supply the dedicated staging bucket',
)
const manifest = process.argv[2]
assert(manifest, 'Supply the path to an authorized photo manifest')
const { selfie, photos } = JSON.parse(await readFile(manifest, 'utf8'))
assert(typeof selfie === 'string' && photos?.length >= 2 && photos.length <= 100)
assert(photos.every((photo) => typeof photo.path === 'string' && typeof photo.match === 'boolean'))
assert(photos.some((photo) => photo.match) && photos.some((photo) => !photo.match))
async function readJpeg(path) {
  const bytes = await readFile(resolve(dirname(manifest), path))
  assert(
    bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
    'Fixture must contain JPEG bytes',
  )
  return bytes
}
const selfieBytes = await readJpeg(selfie)
assert(selfieBytes.length <= 10 * 1024 * 1024, 'Use a selfie at most 10 MiB')
const fixtures = await Promise.all(
  photos.map(async (photo) => {
    const info = await stat(resolve(dirname(manifest), photo.path))
    assert(
      info.isFile() && info.size > 3 && info.size <= 50 * 1024 * 1024,
      'Each event JPEG must fit the upload limit',
    )
    return { ...photo, size: info.size }
  }),
)
const timeout = () => AbortSignal.timeout(60_000)
let organizerToken
let eventId

async function api(label, path, { method = 'GET', body, organizer = false, expected = 200 } = {}) {
  const response = await fetch(API_ORIGIN + path, {
    method,
    redirect: 'error',
    signal: timeout(),
    headers: {
      Origin: WEB_ORIGIN,
      ...(body && { 'Content-Type': 'application/json' }),
      ...(organizer && { Authorization: `Bearer ${organizerToken}` }),
    },
    body: body && JSON.stringify(body),
  })
  assert.equal(response.status, expected, label)
  return response.json()
}

function assertAsset(url) {
  const asset = new URL(url)
  assert(
    asset.origin === r2.origin &&
      !asset.username &&
      !asset.password &&
      asset.pathname.startsWith(`/${STAGING_R2_BUCKET}/events/${eventId}/`),
    'Signed asset must belong to the staging bucket and disposable event',
  )
}

async function useAsset(url, label, options, expected = 200) {
  assertAsset(url)
  const response = await fetch(url, { signal: timeout(), redirect: 'manual', ...options })
  assert.equal(response.status, expected, label)
  if (options?.method !== 'PUT' && expected === 200) {
    assert(response.headers.get('content-type')?.startsWith('image/'), label)
    assert((await response.arrayBuffer()).byteLength > 0, label)
  } else {
    await response.body?.cancel()
  }
}

const cloudflare = stagingCloudflare({
  apiOrigin: API_ORIGIN,
  webOrigin: WEB_ORIGIN,
  r2Origin: r2.origin,
  bucket: STAGING_R2_BUCKET,
})
const galleryUrls = []
try {
  const version = await cloudflare.verify()
  await cloudflare.assertActive(version)
  console.log('Authenticated staging Worker and resource bindings verified')
  const event = await api('Create event', '/events', {
    method: 'POST',
    expected: 201,
    body: {
      name: 'Disposable readiness check',
      organizerEmail: 'qa@example.invalid',
      organizerName: 'GrabPic QA',
      expiryDays: 1,
    },
  })
  ;({ eventId, organizerToken } = event)
  assert.match(eventId, /^evt_[a-z0-9]+$/)
  assert(organizerToken, 'Event creation must return organizer credentials')
  console.log(JSON.stringify({ eventId }))
  const eventPath = '/events/' + eventId
  const link = new URL(event.shareUrl)
  assert.equal(link.origin, WEB_ORIGIN)
  assert.match(link.pathname, /^\/e\/[a-f\d]{32}$/)
  const invite = await fetch(link, { redirect: 'manual', signal: timeout() })
  assert.equal(invite.status, 302, 'Invite redirect')
  const attendee = new URL(invite.headers.get('location'), WEB_ORIGIN)
  const inviteToken = link.pathname.split('/').at(-1)
  assert.equal(attendee.href, WEB_ORIGIN + '/attendee?invite=' + inviteToken)
  assert.equal((await api('Resolve invite', '/events/invite/' + inviteToken)).eventId, eventId)
  assert.equal(
    (
      await api('Resolve passcode', '/events/lookup', {
        method: 'POST',
        body: { passcode: event.passcode },
      })
    ).eventId,
    eventId,
  )
  const { uploadUrls } = await api('Sign uploads', eventPath + '/upload', {
    method: 'POST',
    organizer: true,
    body: {
      photos: fixtures.map(({ path, size }) => ({
        filename: basename(path),
        size,
        type: 'image/jpeg',
      })),
    },
  })
  assert.equal(uploadUrls.length, fixtures.length)
  const uploadedIds = new Set()
  for (const { photoId, uploadUrl } of uploadUrls) {
    assert(
      /^photo_[a-f0-9]{8}$/.test(photoId) && !uploadedIds.has(photoId),
      'Invalid upload photo ID',
    )
    uploadedIds.add(photoId)
    assertAsset(uploadUrl)
    assert.equal(
      new URL(uploadUrl).pathname,
      `/${STAGING_R2_BUCKET}/events/${eventId}/${photoId}.jpg`,
    )
  }
  for (const [index, upload] of uploadUrls.entries()) {
    const bytes = await readJpeg(fixtures[index].path)
    assert.equal(bytes.length, fixtures[index].size, 'Fixture changed after signing')
    await useAsset(upload.uploadUrl, 'Signed PUT', {
      method: 'PUT',
      headers: { 'Content-Type': 'image/jpeg' },
      body: bytes,
    })
  }
  const confirmation = await api('Confirm upload', eventPath + '/upload/confirm', {
    method: 'POST',
    organizer: true,
    expected: 202,
    body: { photoIds: uploadUrls.map((upload) => upload.photoId) },
  })
  assert(confirmation.jobId, 'Confirmation must return a job ID')
  console.log(JSON.stringify({ jobId: confirmation.jobId }))
  const until = Date.now() + 10 * 60_000
  for (;;) {
    const status = await api('Poll event', eventPath + '/status', { organizer: true })
    assert.equal(status.photoCount, fixtures.length)
    if (status.status === 'ready') break
    assert.equal(status.status, 'processing', 'Processing ended without a gallery')
    assert(Date.now() < until, 'Processing exceeded 10 minutes')
    await new Promise((done) => setTimeout(done, 5_000))
  }
  const prefix = 'events/' + eventId + '/'
  const expectedKeys = [...uploadedIds].flatMap((id) =>
    ['', 'thumbs/200/', 'thumbs/800/'].map((dir) => prefix + dir + id + '.jpg'),
  )
  const assets = await cloudflare.list(prefix)
  const actualKeys = new Set(assets.keys)
  assert(
    !assets.truncated && expectedKeys.every((key) => actualKeys.has(key)),
    'Expected every uploaded original and both thumbnail sizes before deletion',
  )
  console.log('Verified ' + expectedKeys.length + ' R2 objects before deletion')
  const start = performance.now()
  const gallery = await api('Selfie match', eventPath + '/match', {
    method: 'POST',
    body: { inviteToken, selfieData: 'data:image/jpeg;base64,' + selfieBytes.toString('base64') },
  })
  assert.deepEqual(
    gallery.matches.map((photo) => photo.photoId).sort(),
    uploadUrls
      .filter((_, index) => fixtures[index].match)
      .map((photo) => photo.photoId)
      .sort(),
  )
  console.log(
    JSON.stringify({
      matchApiMs: Math.round(performance.now() - start),
      matchedCount: gallery.matches.length,
    }),
  )
  for (const photo of gallery.matches) {
    await useAsset(photo.thumbnailUrl, 'Signed thumbnail')
    await useAsset(photo.url, 'Signed original')
    galleryUrls.push(photo.thumbnailUrl, photo.url)
  }
} catch (error) {
  process.exitCode = 1
  console.error(error.name === 'AssertionError' ? error.message.split('\n')[0] : error.name)
} finally {
  if (eventId && organizerToken) {
    try {
      const eventPath = '/events/' + eventId
      assert.equal(
        (await api('Delete disposable event', eventPath, { method: 'DELETE', organizer: true }))
          .deleted,
        true,
      )
      await api('Deleted event is inaccessible', eventPath, { organizer: true, expected: 404 })
      const [links, storage] = await Promise.allSettled([
        (async () => {
          if (!galleryUrls.length) return
          for (const url of galleryUrls) {
            const response = await fetch(url, { redirect: 'manual', signal: timeout() })
            await response.body?.cancel()
            assert(
              [403, 404, 410].includes(response.status),
              'Previously signed gallery URL still accessible',
            )
          }
          console.log('Previously signed gallery URLs are inaccessible')
        })(),
        (async () => {
          const assets = await cloudflare.list('events/' + eventId + '/')
          assert(
            !assets.truncated && assets.keys.length === 0,
            'R2 event prefix is not empty after deletion',
          )
          console.log('R2 event prefix is empty after deletion')
        })(),
      ])
      for (const result of [links, storage]) {
        if (result.status === 'rejected') throw result.reason
      }
      console.log('Disposable event deleted')
    } catch (error) {
      process.exitCode = 1
      console.error(error.name === 'AssertionError' ? error.message.split('\n')[0] : error.name)
      console.error(
        'Deletion verification failed for ' + eventId + '. Check staging resources privately.',
      )
    }
  }
}
