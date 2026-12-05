import { afterEach, expect, it, vi } from 'vitest'
import { ApiRequestError, confirmUpload } from '../apps/web/src/lib/api'

afterEach(() => vi.unstubAllGlobals())

it('preserves the HTTP status, API code, and message for confirmation failures', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({ error: 'Invalid stored object', code: 'UPLOAD_TOO_LARGE' }, { status: 413 }),
    ),
  )
  const error = await confirmUpload('evt_12345678', 'fixture', ['photo_12345678']).catch(
    (error: unknown) => error,
  )
  expect(error).toBeInstanceOf(Error)
  expect(error).toBeInstanceOf(ApiRequestError)
  expect(error).toMatchObject({
    status: 413,
    code: 'UPLOAD_TOO_LARGE',
    message: 'Invalid stored object',
  })
})

it('keeps unstructured HTTP failures distinct from definitive API rejections', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({}, { status: 502 })),
  )
  await expect(confirmUpload('evt_12345678', 'fixture', ['photo_12345678'])).rejects.toMatchObject({
    status: 502,
    code: undefined,
    message: 'Request failed: 502',
  })
})

it('does not classify a network failure as an HTTP rejection', async () => {
  const failure = new TypeError('Failed to fetch')
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw failure
    }),
  )
  await expect(confirmUpload('evt_12345678', 'fixture', ['photo_12345678'])).rejects.toBe(failure)
})
