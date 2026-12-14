import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'

const { API_ORIGIN, WEB_ORIGIN, RUN_GRABPIC_ACCEPTANCE } = process.env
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
  photos.map(async (photo) => ({
    ...photo,
    bytes: await readJpeg(photo.path),
  })),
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

async function useAsset(url, label, options, expected = 200) {
  assert.equal(new URL(url).protocol, 'https:', label)
  const response = await fetch(url, { signal: timeout(), redirect: 'manual', ...options })
  assert.equal(response.status, expected, label)
  if (options?.method !== 'PUT' && expected === 200) {
    assert(response.headers.get('content-type')?.startsWith('image/'), label)
    assert((await response.arrayBuffer()).byteLength > 0, label)
  } else {
    await response.body?.cancel()
  }
}

let original
try {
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
      photos: fixtures.map(({ path, bytes }) => ({
        filename: basename(path),
        size: bytes.length,
        type: 'image/jpeg',
      })),
    },
  })
  assert.equal(uploadUrls.length, fixtures.length)
  for (const [index, upload] of uploadUrls.entries()) {
    await useAsset(upload.uploadUrl, 'Signed PUT', {
      method: 'PUT',
      headers: { 'Content-Type': 'image/jpeg' },
      body: fixtures[index].bytes,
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
  original = gallery.matches[0].url
  for (const photo of gallery.matches) {
    await useAsset(photo.thumbnailUrl, 'Signed thumbnail')
    await useAsset(photo.url, 'Signed original')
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
      if (original) {
        const response = await fetch(original, { redirect: 'manual', signal: timeout() })
        assert.equal(response.status, 404, 'Previously signed original should be gone')
        await response.body?.cancel()
      }
      console.log('Disposable event deleted')
    } catch {
      process.exitCode = 1
      console.error(
        'Deletion verification failed for ' + eventId + '. Check staging resources privately.',
      )
    }
  }
}
