// `waitUntil` keeps the report's fetch alive after a queue or scheduled handler
// returns; without it the runtime may cancel the request and drop the alert.
export function createSentryReporter(
  dsn: string | undefined,
  waitUntil?: (promise: Promise<unknown>) => void,
): {
  captureException: (error: unknown, meta?: Record<string, unknown>) => void
  captureMessage: (
    message: string,
    meta?: Record<string, unknown>,
    level?: 'info' | 'error',
  ) => void
} {
  if (!dsn) {
    return {
      captureException: (_err: unknown, _meta?: Record<string, unknown>) => {},
      captureMessage: (
        _msg: string,
        _meta?: Record<string, unknown>,
        _level?: 'info' | 'error',
      ) => {},
    }
  }

  let url: URL
  try {
    url = new URL(dsn)
    if (url.protocol !== 'https:') throw new Error('Expected HTTPS')
  } catch {
    return createSentryReporter(undefined)
  }
  const project = url.pathname.split('/').filter(Boolean).pop()
  const envelope = Boolean(url.username && project && /^\d+$/.test(project))
  if (url.username && !envelope) return createSentryReporter(undefined)
  const endpoint = envelope
    ? url.origin + url.pathname.replace(/\/\d+\/?$/, `/api/${project}/envelope/`)
    : dsn

  function send(body: Record<string, unknown>) {
    const pending = post(body)
    waitUntil?.(pending)
    return pending
  }

  async function post(body: Record<string, unknown>) {
    try {
      const payload = JSON.stringify(body)
      const response = await fetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
        headers: {
          'Content-Type': envelope ? 'application/x-sentry-envelope' : 'application/json',
        },
        body: envelope
          ? [JSON.stringify({ dsn, event_id: body.event_id }), '{"type":"event"}', payload].join(
              '\n',
            )
          : payload,
      })
      if (!response.ok) console.warn('Sentry delivery failed', response.status)
    } catch {
      // Silently fail — don't let Sentry itself cause errors
    }
  }

  return {
    captureException: (err: unknown, meta?: Record<string, unknown>) => {
      const error =
        err instanceof Error
          ? { message: err.message, name: err.name, stack: err.stack }
          : { message: String(err) }

      send({
        event_id: crypto.randomUUID().replaceAll('-', ''),
        timestamp: new Date().toISOString(),
        exception: { values: [error] },
        extra: meta,
        level: 'error',
      })
    },

    captureMessage: (
      msg: string,
      meta?: Record<string, unknown>,
      level: 'info' | 'error' = 'info',
    ) => {
      send({
        event_id: crypto.randomUUID().replaceAll('-', ''),
        timestamp: new Date().toISOString(),
        message: { formatted: msg },
        extra: meta,
        level,
      })
    },
  }
}
