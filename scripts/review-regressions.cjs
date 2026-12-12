const { chromium } = require('playwright')
const assert = require('node:assert/strict')

async function main() {
  const browser = await chromium.launch({
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  })
  let failures = 0
  const cases = {
    pendingOrganizerForms: (page) => pendingOrganizerAction(page, 'create'),
    pendingOrganizerResume: (page) => pendingOrganizerAction(page, 'resume'),
    async createdEventName(page) {
      let captureCreate
      const creation = new Promise((resolve) => {
        captureCreate = resolve
      })
      await page.route('https://api.grabpic.test/events', captureCreate)
      await page.goto('http://127.0.0.1:3100/organizer')
      await page.getByLabel('Event Name', { exact: true }).fill('Submitted name')
      await page.getByLabel('Your Email', { exact: true }).fill('organizer@example.test')
      await page.getByLabel('Your Name', { exact: true }).fill('Organizer')
      await page.getByRole('button', { name: 'Create Event', exact: true }).click()
      const createRoute = await creation
      await page.getByLabel('Event Name', { exact: true }).fill('Edited name')
      assert.equal(createRoute.request().postDataJSON().name, 'Submitted name')
      await createRoute.fulfill({
        json: {
          eventId: 'evt_12345678',
          passcode: '123456',
          organizerToken: 'fixture',
          shareUrl: 'http://localhost/e/fixture',
          expiresAt: 1900000000,
        },
      })
      await page.getByText('Save your event ID and organizer token', { exact: true }).waitFor()
      assert.equal(await page.getByRole('heading', { level: 1 }).textContent(), 'Submitted name')
      assert.equal(
        await page.getByRole('heading', { level: 2, name: 'Submitted name', exact: true }).count(),
        1,
      )
    },
    async resume(page) {
      let creations = 0
      let statusReads = 0
      await page.route('https://api.grabpic.test/**', (route) => {
        const pathname = new URL(route.request().url()).pathname
        if (pathname === '/events') creations++
        if (route.request().headers().authorization !== 'Bearer saved-token')
          return route.fulfill({ status: 401, json: { error: 'Organizer authorization required' } })
        if (pathname.endsWith('/status')) {
          statusReads++
          return route.fulfill({ json: { status: 'ready', photoCount: 1, faceCount: 2 } })
        }
        return route.fulfill({
          json: {
            id: 'evt_12345678',
            name: 'Saved event',
            passcode: '123456',
            invite_token: 'a'.repeat(32),
            expires_at: 1900000000,
            status: 'processing',
            photo_count: 1,
            face_count: 0,
          },
        })
      })
      await page.goto('http://127.0.0.1:3100/organizer')
      await page.getByLabel('Event ID', { exact: true }).fill('evt_12345678')
      await page.getByLabel('Organizer token', { exact: true }).fill('wrong-token')
      await page.getByRole('button', { name: 'Resume event' }).click()
      await page.getByText('Organizer authorization required', { exact: true }).waitFor()
      await page.getByLabel('Organizer token', { exact: true }).fill('saved-token')
      await page.getByRole('button', { name: 'Resume event' }).click()
      await page.getByRole('heading', { name: 'Saved event', exact: true }).first().waitFor()
      await page.getByText('Processing complete', { exact: true }).waitFor()
      assert.equal(creations, 0)
      assert.ok(statusReads > 0, 'Resume must restart status polling')
      assert.equal(new URL(page.url()).search, '', 'Credentials must stay out of URLs')
      assert.ok(
        (await page.getByRole('link', { name: 'Open link' }).getAttribute('href')).endsWith(
          '/e/' + 'a'.repeat(32),
        ),
      )
    },
    async retryFailedEventInFreshBrowser(page) {
      let confirmation
      await page.route('https://api.grabpic.test/**', (route) => {
        const pathname = new URL(route.request().url()).pathname
        assert.equal(route.request().headers().authorization, 'Bearer saved-token')
        if (pathname.endsWith('/upload/confirm')) {
          confirmation = route.request().postDataJSON()
          return route.fulfill({ json: { status: 'ready' } })
        }
        return route.fulfill({
          json: {
            id: 'evt_12345678',
            name: 'Failed event',
            passcode: '123456',
            invite_token: 'a'.repeat(32),
            expires_at: 1900000000,
            status: 'failed',
            photo_count: 1,
            retry_photo_ids: ['photo_12345678'],
          },
        })
      })
      await page.goto('http://127.0.0.1:3100/organizer')
      await page.getByLabel('Event ID', { exact: true }).fill('evt_12345678')
      await page.getByLabel('Organizer token', { exact: true }).fill('saved-token')
      await page.getByRole('button', { name: 'Resume event' }).click()
      await page.getByRole('button', { name: 'Retry processing' }).click()
      await page.getByText('Processing complete', { exact: true }).waitFor()
      assert.deepEqual(confirmation, { photoIds: ['photo_12345678'] })
    },
    rejectedStoredUpload: (page) => rejectedConfirmation(page, 413, 'UPLOAD_TOO_LARGE', 0),
    missingStoredUpload: (page) => rejectedConfirmation(page, 400, 'UPLOAD_NOT_FOUND', 0),
    excessiveCollection: (page) => rejectedConfirmation(page, 409, 'MAX_PHOTOS_EXCEEDED', 0),
    rejectionAfterAcceptance: (page) => rejectedConfirmation(page, 413, 'UPLOAD_TOO_LARGE', 1),
    rejectionWithUnknownState: (page) => rejectedConfirmation(page, 413, 'UPLOAD_TOO_LARGE', null),
    rateLimitedConfirmation: (page) => rejectedConfirmation(page, 429, 'RATE_LIMITED', 0),
    unknownConfirmationRejection: (page) => rejectedConfirmation(page, 409, 'UNKNOWN_REJECTION', 0),
    ambiguousServerRejection: (page) => rejectedConfirmation(page, 500, 'UPLOAD_TOO_LARGE', 0),
    confirmationRetry: (page) => confirmationRetry(page, 'network'),
    queueRetry: (page) => confirmationRetry(page, 'queue'),
    completedConfirmation: (page) => confirmationRetry(page, 'completed'),
    confirmationReload: (page) => confirmationRetry(page, 'network', true),
    queueReload: (page) => confirmationRetry(page, 'queue', true),
    async analytics(page) {
      const analyticsRequests = []
      await page.route('**/*', (route) => {
        if (/analytics\.grabpic\.test|posthog\.com/.test(route.request().url())) {
          analyticsRequests.push(route.request().url())
          return route.fulfill({ json: {} })
        }
        if (route.request().url().startsWith('https://api.grabpic.test/'))
          return route.fulfill({ json: { eventId: 'qa', name: 'QA Event' } })
        return route.continue()
      })
      await page.goto('http://127.0.0.1:3100/attendee?invite=private-invite-fixture')
      await page.getByRole('checkbox').waitFor()
      await page.waitForTimeout(1500)
      assert.equal(
        analyticsRequests.length,
        0,
        'Demo pages must not load or send third-party analytics',
      )
    },
    async uploads(page) {
      let confirm = 0
      let batch = 0
      let fail = true
      let confirmed
      await page.route('https://api.grabpic.test/**', async (route) => {
        const url = new URL(route.request().url())
        let body = { status: 'processing' }
        if (url.pathname === '/events')
          body = {
            eventId: 'qa',
            passcode: '123456',
            organizerToken: 'fixture',
            shareUrl: 'http://localhost/attendee?invite=qa',
            qrCode: '',
            expiresAt: 1900000000,
          }
        if (url.pathname.endsWith('/upload'))
          ((body = {
            uploadUrls: [1, 2].map((i) => ({
              photoId: `batch-${batch}-${i}`,
              uploadUrl: `https://api.grabpic.test/put/${i}`,
              filename: `${i}.jpg`,
            })),
          }),
            batch++)
        if (url.pathname === '/put/2' && fail)
          return route.fulfill({ status: 503, json: { error: 'fixture failure' } })
        if (url.pathname.endsWith('/confirm')) {
          confirm++
          confirmed = route.request().postDataJSON().photoIds
        }
        return route.fulfill({ json: body })
      })
      await page.goto('http://127.0.0.1:3100/organizer')
      await page.getByLabel('Event Name').fill('Regression event')
      await page.getByLabel('Your Email').fill('qa@example.com')
      await page.getByLabel('Your Name', { exact: true }).fill('QA')
      await page.getByRole('button', { name: 'Create Event', exact: true }).click()
      await page.locator('input[type=file]').setInputFiles(
        [1, 2].map((i) => ({
          name: `${i}.jpg`,
          mimeType: 'image/jpeg',
          buffer: Buffer.from('fixture'),
        })),
      )
      const upload = page.getByRole('button', { name: 'Upload & Process' })
      await upload.click()
      await page.waitForFunction(
        () =>
          ![...document.querySelectorAll('button')].find((b) =>
            b.textContent.includes('Upload & Process'),
          )?.disabled,
      )
      assert.equal(confirm, 0, 'A failed PUT must never finalize the batch')
      await upload.click()
      await page.waitForFunction(
        () =>
          ![...document.querySelectorAll('button')].find((b) =>
            b.textContent.includes('Upload & Process'),
          )?.disabled,
      )
      assert.equal(confirm, 0, 'Repeated failures must remain retryable without finalization')
      fail = false
      await upload.click()
      await page.waitForFunction(() => document.body.textContent.includes('Processing started'))
      assert.equal(confirm, 1)
      assert.equal(confirmed.length, 2, 'Retry must confirm the full collection')
    },
    async consent(page) {
      await page.route('https://api.grabpic.test/**', (route) =>
        route.fulfill({ json: { eventId: 'qa', name: 'QA Event' } }),
      )
      await page.goto('http://127.0.0.1:3100/attendee?invite=fixture')
      const consent = page.getByRole('checkbox')
      await consent.check()
      await page.getByRole('button', { name: 'Open Camera' }).click()
      await page.waitForFunction(() => document.querySelector('video')?.videoWidth > 0)
      await page.evaluate(() => {
        window.cameraTracks = document.querySelector('video').srcObject.getTracks()
      })
      await consent.uncheck()
      await page.waitForFunction(() =>
        window.cameraTracks.every((track) => track.readyState === 'ended'),
      )
      assert.equal(await page.getByRole('button', { name: 'Capture Selfie' }).count(), 0)
      assert.equal(await page.getByRole('button', { name: 'Open Camera' }).isDisabled(), true)
      await consent.check()
      await page.getByRole('button', { name: 'Open Camera' }).click()
      await page.waitForFunction(() => document.querySelector('video')?.videoWidth > 0)
      await page.getByRole('button', { name: 'Capture Selfie' }).click()
      await consent.uncheck()
      assert.equal(await page.getByRole('img', { name: 'Your selfie' }).count(), 0)
    },
    async delayedCamera(page) {
      await page.addInitScript(() => {
        const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
        navigator.mediaDevices.getUserMedia = async (...args) => {
          const stream = await original(...args)
          window.delayedTracks = stream.getTracks()
          await new Promise((resolve) => {
            window.releaseCamera = resolve
          })
          return stream
        }
      })
      await page.route('https://api.grabpic.test/**', (route) =>
        route.fulfill({ json: { eventId: 'qa', name: 'QA Event' } }),
      )
      await page.goto('http://127.0.0.1:3100/attendee?invite=fixture')
      await page.getByRole('checkbox').check()
      await page.getByRole('button', { name: 'Open Camera' }).click()
      await page.waitForFunction(() => !!window.releaseCamera)
      await page.getByRole('checkbox').uncheck()
      await page.evaluate(() => window.releaseCamera())
      await page.waitForFunction(() =>
        window.delayedTracks.every((track) => track.readyState === 'ended'),
      )
      assert.equal(await page.locator('video').count(), 0)
    },
    async lightbox(page) {
      await page.clock.install()
      await page.addInitScript(() => {
        window.dialogCalls = { open: 0, close: 0 }
        for (const [method, key] of [
          ['showModal', 'open'],
          ['close', 'close'],
        ]) {
          const original = HTMLDialogElement.prototype[method]
          HTMLDialogElement.prototype[method] = function (...args) {
            window.dialogCalls[key]++
            return original.apply(this, args)
          }
        }
      })
      await page.route('https://api.grabpic.test/**', (route) =>
        route.fulfill({
          json: route.request().url().endsWith('/match')
            ? {
                totalMatches: 3,
                assetTtlSeconds: 300,
                matches: [1, 2, 3].map((i) => ({
                  photoId: `${i}`,
                  thumbnailUrl: '/favicon.ico',
                  url: '/favicon.ico',
                })),
              }
            : { eventId: 'qa', name: 'QA Event' },
        }),
      )
      await page.goto('http://127.0.0.1:3100/attendee')
      await page.getByRole('textbox').fill('123456')
      await page.getByRole('button', { name: /Continue|Join|Find My Photos/ }).click()
      await page.getByRole('checkbox').check()
      await page.getByRole('button', { name: 'Open Camera' }).click()
      await page.waitForFunction(() => document.querySelector('video')?.videoWidth > 0)
      await page.getByRole('button', { name: 'Capture Selfie' }).click()
      await page.getByRole('button', { name: 'Find My Photos', exact: true }).click()
      await page.getByRole('button', { name: 'Photo 1 from QA Event' }).click()
      const dialog = page.getByRole('dialog')
      await dialog.waitFor()
      for (const [key, number] of [
        ['ArrowRight', 2],
        ['ArrowRight', 3],
        ['ArrowLeft', 2],
        ['ArrowLeft', 1],
      ]) {
        await page.keyboard.press(key)
        await dialog.getByRole('img', { name: `Photo ${number} from QA Event` }).waitFor()
        assert.equal(
          await dialog.evaluate((el) => el.open && el.contains(document.activeElement)),
          true,
        )
        assert.deepEqual(
          await page.evaluate(() => window.dialogCalls),
          { open: 1, close: 0 },
          'Navigation must not close and reopen dialog',
        )
      }
      await page.clock.fastForward(301_000)
      await page.getByText('Photo links expired', { exact: true }).waitFor()
      assert.equal(await dialog.count(), 0)
      await page.getByRole('button', { name: 'Reopen gallery' }).click()
      assert.equal(await page.getByRole('checkbox').isChecked(), false)
    },
    async status(page) {
      await page.route('https://api.grabpic.test/**', (route) => {
        const pathname = new URL(route.request().url()).pathname
        return route.fulfill({
          status: pathname.startsWith('/health') ? 200 : 404,
          json:
            pathname === '/health/processing'
              ? { status: 'ok', database: 'connected' }
              : { status: 'ok' },
        })
      })
      await page.goto('http://127.0.0.1:3100/status')
      await page.getByText(/Last checked/).waitFor()
      assert.equal(
        await page.getByText('Operational', { exact: true }).count(),
        2,
        'API and Convex endpoints must be healthy',
      )
      await page.getByText('ML Processor', { exact: true }).waitFor()
      await page.getByText('Unverified', { exact: true }).waitFor()
      await page.route('https://api.grabpic.test/health/processing', (route) =>
        route.fulfill({ status: 503, json: { status: 'error', database: 'disconnected' } }),
      )
      await page.getByRole('button', { name: 'Refresh', exact: true }).click()
      await page.getByText('Down', { exact: true }).waitFor()
      assert.equal(await page.getByText('Operational', { exact: true }).count(), 1)
      await page.getByText('Unverified', { exact: true }).waitFor()
    },
  }
  try {
    for (const [name, run] of Object.entries(cases)) {
      if (process.argv.length > 2 && !process.argv.slice(2).includes(name)) continue
      const context = await browser.newContext({ permissions: ['camera'] })
      const page = await context.newPage()
      page.setDefaultTimeout(10000)
      try {
        await run(page)
        console.log(`PASS ${name}`)
      } catch (e) {
        failures++
        console.error(`FAIL ${name}: ${e.message}`)
      }
      await context.close()
    }
  } finally {
    await browser.close()
  }
  assert.equal(failures, 0, `${failures} review regressions failed`)
}
main().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})

async function pendingOrganizerAction(page, first) {
  let capturePending
  const pending = new Promise((resolve) => {
    capturePending = resolve
  })
  let rejected = false
  await page.addInitScript(() => {
    window.organizerRequests = []
    const fetcher = window.fetch.bind(window)
    window.fetch = (input, options) => {
      const url = new URL(typeof input === 'string' ? input : input.url)
      if (url.origin === 'https://api.grabpic.test') window.organizerRequests.push(url.pathname)
      return fetcher(input, options)
    }
  })
  await page.route('https://api.grabpic.test/**', (route) => {
    if (!rejected) return capturePending(route)
    if (new URL(route.request().url()).pathname === '/events')
      return route.fulfill({
        json: {
          eventId: 'evt_12345678',
          passcode: '123456',
          organizerToken: 'fixture',
          shareUrl: 'http://localhost/e/fixture',
          expiresAt: 1900000000,
        },
      })
    return route.fulfill({
      json: {
        id: 'evt_12345678',
        name: 'Resumed event',
        passcode: '123456',
        invite_token: 'a'.repeat(32),
        expires_at: 1900000000,
        status: 'processing',
        photo_count: 0,
        face_count: 0,
      },
    })
  })
  await page.goto('http://127.0.0.1:3100/organizer')
  await page.getByLabel('Event Name', { exact: true }).fill('Submitted name')
  await page.getByLabel('Your Email', { exact: true }).fill('organizer@example.test')
  await page.getByLabel('Your Name', { exact: true }).fill('Organizer')
  await page.getByLabel('Event ID', { exact: true }).fill('evt_12345678')
  await page.getByLabel('Organizer token', { exact: true }).fill('fixture')
  const requests = await page.evaluate((first) => {
    const forms = document.querySelectorAll('form')
    forms[first === 'create' ? 0 : 1].requestSubmit()
    forms[first === 'create' ? 1 : 0].requestSubmit()
    return window.organizerRequests
  }, first)
  assert.deepEqual(
    requests,
    [first === 'create' ? '/events' : '/events/evt_12345678'],
    'Only the first organizer command may send a request',
  )
  const route = await pending
  const createButton = page.getByRole('button', { name: 'Create Event', exact: true })
  const resumeButton = page.getByRole('button', { name: 'Resume event', exact: true })
  assert.equal(await createButton.isDisabled(), true)
  assert.equal(await resumeButton.isDisabled(), true)
  rejected = true
  await route.fulfill({ status: 500, json: { error: 'Fixture operation failed' } })
  await page.getByText('Fixture operation failed', { exact: true }).waitFor()
  assert.equal(await createButton.isEnabled(), true)
  assert.equal(await resumeButton.isEnabled(), true)
  await (first === 'create' ? resumeButton : createButton).click()
  await page
    .getByRole('heading', {
      level: 1,
      name: first === 'create' ? 'Resumed event' : 'Submitted name',
      exact: true,
    })
    .waitFor()
  assert.deepEqual(
    await page.evaluate(() => window.organizerRequests),
    first === 'create' ? ['/events', '/events/evt_12345678'] : ['/events/evt_12345678', '/events'],
  )
}

async function confirmationRetry(page, failure, reload = false) {
  let initiations = 0
  let puts = 0
  const confirmations = []
  await page.route('https://api.grabpic.test/**', (route) => {
    const pathname = new URL(route.request().url()).pathname
    if (pathname === '/events')
      return route.fulfill({
        json: {
          eventId: 'evt_12345678',
          passcode: '123456',
          organizerToken: 'fixture',
          shareUrl: 'http://localhost/attendee?invite=qa',
          qrCode: '',
          expiresAt: 1900000000,
        },
      })
    if (pathname.endsWith('/upload')) {
      initiations++
      if (confirmations.length)
        return route.fulfill({ status: 409, json: { error: 'Uploads closed' } })
      return route.fulfill({
        json: {
          uploadUrls: [
            {
              photoId: 'photo_12345678',
              uploadUrl: 'https://api.grabpic.test/put/1',
              filename: '1.jpg',
            },
          ],
        },
      })
    }
    if (pathname.startsWith('/put/')) {
      puts++
      return route.fulfill({ status: 200, body: '' })
    }
    if (pathname.endsWith('/confirm')) {
      confirmations.push(route.request().postDataJSON().photoIds)
      if (confirmations.length === 1)
        return failure === 'network' || failure === 'completed'
          ? route.abort('failed')
          : route.fulfill({ status: 502, json: { error: 'Processing service unavailable' } })
      return route.fulfill({
        json: { status: failure === 'completed' ? 'ready' : 'processing', jobId: 'job_1' },
      })
    }
    if (pathname === '/events/evt_12345678')
      return route.fulfill({
        json: {
          id: 'evt_12345678',
          name: 'Retry event',
          passcode: '123456',
          invite_token: 'a'.repeat(32),
          expires_at: 1900000000,
          status: 'processing',
          photo_count: failure === 'queue' ? 1 : 0,
        },
      })
    return route.fulfill({
      json: {
        status: 'processing',
        photoCount: 1,
        faceCount: 0,
        error: failure === 'queue' && confirmations.length === 1 ? 'Queue dispatch failed' : null,
      },
    })
  })
  await page.goto('http://127.0.0.1:3100/organizer')
  await page.getByLabel('Event Name').fill('Retry event')
  await page.getByLabel('Your Email').fill('qa@example.com')
  await page.getByLabel('Your Name', { exact: true }).fill('QA')
  await page.getByRole('button', { name: 'Create Event', exact: true }).click()
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: '1.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('fixture') })
  await page.getByRole('button', { name: 'Upload & Process' }).click()
  await page.waitForFunction(
    () =>
      document.body.textContent.includes('Failed to fetch') ||
      document.body.textContent.includes('Processing service unavailable'),
  )
  if (reload) {
    const checkpoint = await page.evaluate(() => Object.values(sessionStorage).join(''))
    assert.ok(checkpoint.includes('photo_12345678'))
    assert.ok(!checkpoint.includes('fixture'), 'Organizer tokens must not be persisted')
    await page.reload()
    await page.getByLabel('Event ID', { exact: true }).fill('evt_12345678')
    await page.getByLabel('Organizer token', { exact: true }).fill('fixture')
    await page.getByRole('button', { name: 'Resume event' }).click()
  }
  await page
    .getByRole('button', {
      name: reload && failure === 'queue' ? 'Retry processing' : 'Retry confirmation',
    })
    .click()
  if (failure === 'completed')
    await page.getByText('Processing complete.', { exact: true }).waitFor()
  else await page.waitForFunction(() => document.body.textContent.includes('Processing started'))
  assert.equal(initiations, 1, 'Confirmation retries must not request new upload URLs')
  assert.equal(puts, 1, 'Confirmation retries must not upload new originals')
  assert.deepEqual(confirmations, [['photo_12345678'], ['photo_12345678']])
}

async function rejectedConfirmation(page, status, code, photoCount) {
  let initiations = 0
  let stateReads = 0
  const confirmations = []
  const definitive =
    (status === 413 && code === 'UPLOAD_TOO_LARGE') ||
    (status === 400 && code === 'UPLOAD_NOT_FOUND') ||
    (status === 409 && code === 'MAX_PHOTOS_EXCEEDED')
  const replace = definitive && photoCount === 0
  await page.route('https://api.grabpic.test/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/events')
      return route.fulfill({
        json: {
          eventId: 'evt_12345678',
          passcode: '123456',
          organizerToken: 'fixture',
          shareUrl: '/e/fixture',
          expiresAt: 1900000000,
        },
      })
    if (path.endsWith('/upload')) {
      initiations++
      return route.fulfill({
        json: {
          uploadUrls: [
            {
              photoId: `photo_${String(initiations).padStart(8, '0')}`,
              uploadUrl: 'https://api.grabpic.test/put',
              filename: 'photo.jpg',
            },
          ],
        },
      })
    }
    if (path.endsWith('/confirm')) {
      confirmations.push(route.request().postDataJSON().photoIds)
      if (confirmations.length === 1)
        return route.fulfill({ status, json: { error: 'Stored collection rejected', code } })
      return route.fulfill({ json: { status: 'processing', jobId: 'job_fixture' } })
    }
    if (path === '/events/evt_12345678') {
      stateReads++
      assert.equal(route.request().headers().authorization, 'Bearer fixture')
      if (photoCount === null)
        return route.fulfill({ status: 503, json: { error: 'Event state unavailable' } })
      return route.fulfill({
        json: {
          id: 'evt_12345678',
          name: 'Rejected collection',
          passcode: '123456',
          invite_token: 'a'.repeat(32),
          expires_at: 1900000000,
          photo_count: photoCount,
          status: 'processing',
        },
      })
    }
    return route.fulfill({ json: { status: 'processing', photoCount: 1, error: null } })
  })
  await page.goto('http://127.0.0.1:3100/organizer')
  await page.getByLabel('Event Name').fill('Rejected collection')
  await page.getByLabel('Your Email').fill('qa@example.com')
  await page.getByLabel('Your Name', { exact: true }).fill('QA')
  await page.getByRole('button', { name: 'Create Event', exact: true }).click()
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'empty.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(0) })
  await page.getByRole('button', { name: 'Upload & Process' }).click()
  await page.getByText('Stored collection rejected', { exact: true }).waitFor()
  await page.waitForFunction(
    () =>
      ![...document.querySelectorAll('button')].some(
        (button) =>
          button.disabled && /Retry confirmation|Upload & Process/.test(button.textContent),
      ),
  )
  const saved = await page.evaluate(() => sessionStorage.getItem('grabpic:uploaded:evt_12345678'))
  if (replace) {
    assert.equal(saved, null, 'Rejected pre-job IDs must be removed from tab storage')
    assert.equal(
      await page.locator('input[type=file]').count(),
      1,
      'Rejected collection must be replaceable',
    )
    await page.reload()
    await page.getByLabel('Event ID', { exact: true }).fill('evt_12345678')
    await page.getByLabel('Organizer token', { exact: true }).fill('fixture')
    await page.getByRole('button', { name: 'Resume event' }).click()
    await page
      .locator('input[type=file]')
      .setInputFiles({ name: 'valid.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('fixture') })
    await page.getByRole('button', { name: 'Upload & Process' }).click()
  } else {
    assert.deepEqual(
      JSON.parse(saved),
      ['photo_00000001'],
      'Ambiguous or accepted collections must keep their checkpoint',
    )
    assert.equal(await page.locator('input[type=file]').count(), 0)
    await page.getByRole('button', { name: 'Retry confirmation' }).click()
  }
  await page.waitForFunction(() => document.body.textContent.includes('Processing started'))
  assert.equal(initiations, replace ? 2 : 1)
  assert.deepEqual(confirmations, [
    ['photo_00000001'],
    [replace ? 'photo_00000002' : 'photo_00000001'],
  ])
  assert.equal(stateReads, definitive ? (replace ? 2 : 1) : 0)
}
