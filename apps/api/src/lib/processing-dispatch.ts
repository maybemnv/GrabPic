import { api } from '../../convex/_generated/api'
import type { Env } from '../index'
import { createConvexClient } from './convex'
import { requestProcessingAcceptance } from './processor'
import type { ProcessingRequest } from './processor'
import { createSentryReporter } from './sentry'

export type ProcessingDispatch = Pick<ProcessingRequest, 'job_id' | 'event_id' | 'attempt'>
type ConvexClient = ReturnType<typeof createConvexClient>
type SentryReporter = ReturnType<typeof createSentryReporter>

async function sendAndRecordAcceptance(
  env: Env,
  client: ConvexClient,
  job: ProcessingDispatch,
  now?: number,
): Promise<{ sent: true } | { sent: false; error: unknown }> {
  try {
    await env.PROCESSING_QUEUE.send(job)
  } catch (error) {
    return { sent: false, error }
  }
  await client.mutation(api.processing.markAccepted, {
    serviceSecret: env.CONVEX_SERVICE_SECRET,
    eventPublicId: job.event_id,
    jobPublicId: job.job_id,
    attempt: job.attempt,
    modalJobId: job.job_id,
    now: now ?? Math.floor(Date.now() / 1000),
  })
  return { sent: true }
}

export async function submitProcessing(
  env: Env,
  client: ConvexClient,
  job: ProcessingDispatch,
  sentry: SentryReporter,
): Promise<boolean> {
  const result = await sendAndRecordAcceptance(env, client, job)
  if (result.sent) return true
  await client.mutation(api.processing.markDispatchFailed, {
    serviceSecret: env.CONVEX_SERVICE_SECRET,
    eventPublicId: job.event_id,
    jobPublicId: job.job_id,
    attempt: job.attempt,
    sanitizedError: 'Processing queue did not accept the request',
    now: Math.floor(Date.now() / 1000),
  })
  sentry.captureMessage(
    'Processing queue rejected submission',
    { eventId: job.event_id, jobId: job.job_id },
    'error',
  )
  return false
}

export async function replayUndelivered(
  env: Env,
  client: ConvexClient,
  sentry: SentryReporter,
): Promise<void> {
  try {
    const now = Math.floor(Date.now() / 1000)
    const jobs = await client.mutation(api.processing.listUndelivered, {
      serviceSecret: env.CONVEX_SERVICE_SECRET,
      now,
    })
    for (const job of jobs) {
      try {
        const result = await sendAndRecordAcceptance(env, client, job, now)
        if (!result.sent) throw result.error
      } catch {
        sentry.captureMessage('Processing dispatch replay failed', { job_id: job.job_id })
      }
    }
  } catch {
    sentry.captureMessage('Processing dispatch reconciliation failed')
  }
}

const DEAD_LETTER_QUEUE = 'grabpic-processing-dead'

export const deliverProcessing: ExportedHandlerQueueHandler<Env, ProcessingDispatch> = async (
  batch,
  env,
  ctx,
) => {
  const convex = createConvexClient(env)
  if (batch.queue === DEAD_LETTER_QUEUE) {
    // A timed-out HTTP request may already be durable at the processor; replay is safe, failure is not.
    const sentry = createSentryReporter(env.SENTRY_DSN, (promise) => ctx.waitUntil(promise))
    sentry.captureMessage('Processing delivery exhausted; durable reconciliation will replay')
    for (const message of batch.messages) message.ack()
    return
  }
  for (const message of batch.messages) {
    const request = message.body
    try {
      const state = await convex.query(api.processing.getDispatchState, {
        serviceSecret: env.CONVEX_SERVICE_SECRET,
        eventPublicId: request.event_id,
        jobPublicId: request.job_id,
        attempt: request.attempt,
      })
      if (state.state === 'gone') {
        message.ack()
        continue
      }
      if (state.state === 'pending') {
        message.retry({ delaySeconds: 10 })
        continue
      }
      const acceptedId = await requestProcessingAcceptance(
        env.PROCESSOR_WEBHOOK_URL,
        env.PROCESSOR_TOKEN,
        { ...request, photos: state.photos },
      )
      if (acceptedId !== request.job_id) throw new Error('Processor returned a different job ID')
      await convex.mutation(api.processing.markDelivered, {
        serviceSecret: env.CONVEX_SERVICE_SECRET,
        eventPublicId: request.event_id,
        jobPublicId: request.job_id,
        attempt: request.attempt,
        now: Math.floor(Date.now() / 1000),
      })
      message.ack()
    } catch {
      message.retry({ delaySeconds: 30 })
    }
  }
}
