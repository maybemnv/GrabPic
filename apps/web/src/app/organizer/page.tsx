'use client'

import { useState, useRef, useCallback, useEffect } from 'react'
import {
  createEvent,
  ApiRequestError,
  getEvent,
  getUploadUrls,
  confirmUpload,
  uploadPhoto,
  getEventStatus,
  type CreateEventResponse,
} from '@/lib/api'
import { Copy, Check, Upload, Share2, ExternalLink } from 'lucide-react'
import { SiteHeader } from '@/components/SiteHeader'
import { SiteFooter } from '@/components/SiteFooter'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/FormField'
import { StatusBadge } from '@/components/ui/StatusBadge'
import { ErrorState } from '@/components/ui/States'
import { FadeIn } from '@/components/ui/FadeIn'

export default function OrganizerPage() {
  const [eventName, setEventName] = useState('')
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [event, setEvent] = useState<Pick<
    CreateEventResponse,
    'eventId' | 'passcode' | 'organizerToken' | 'shareUrl' | 'expiresAt'
  > | null>(null)
  const [photos, setPhotos] = useState<File[]>([])
  const [uploadedPhotoIds, setUploadedPhotoIds] = useState<string[] | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState('')
  const [processingStatus, setProcessingStatus] = useState<string | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [creating, setCreating] = useState(false)
  const [resumeEventId, setResumeEventId] = useState('')
  const [resumeToken, setResumeToken] = useState('')
  const [resuming, setResuming] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!event || processingStatus !== 'processing') return
    const { eventId, organizerToken } = event
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const status = await getEventStatus(eventId, organizerToken)
        if (!active) return
        setProcessingStatus(status.error ? 'failed' : status.status)
        if (status.error) setError(status.error)
        if (status.error || status.status !== 'processing') return
      } catch {
        if (!active) return
      }
      timer = setTimeout(poll, 5000)
    }
    void poll()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [event, processingStatus])

  async function handleResume(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    setResuming(true)
    try {
      const token = resumeToken.trim()
      const saved = await getEvent(resumeEventId.trim(), token)
      let photoIds: unknown = null
      try {
        photoIds = JSON.parse(sessionStorage.getItem(`grabpic:uploaded:${saved.id}`) || 'null')
      } catch {
        // Storage may be unavailable; saved credentials still restore the event.
      }
      setUploadedPhotoIds(
        Array.isArray(photoIds) &&
          photoIds.length > 0 &&
          photoIds.length <= 1000 &&
          photoIds.every((id) => typeof id === 'string' && /^photo_[a-f0-9]{8}$/i.test(id)) &&
          new Set(photoIds).size === photoIds.length
          ? photoIds
          : null,
      )
      setEventName(saved.name)
      setEvent({
        eventId: saved.id,
        organizerToken: token,
        passcode: saved.passcode,
        shareUrl: new URL(`/e/${saved.invite_token}`, window.location.origin).toString(),
        expiresAt: saved.expires_at,
      })
      setProcessingStatus(saved.photo_count > 0 ? saved.status : null)
      setResumeToken('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to resume event')
    } finally {
      setResuming(false)
    }
  }

  async function handleCreateEvent(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    setCreating(true)
    try {
      const data = await createEvent({
        name: eventName,
        organizerEmail: email,
        organizerName: name,
      })
      setEvent(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create event')
    } finally {
      setCreating(false)
    }
  }

  async function handleUpload() {
    if (!event || (!uploadedPhotoIds && photos.length === 0)) return
    setUploading(true)
    setError('')
    try {
      let photoIds = uploadedPhotoIds
      if (!photoIds) {
        setUploadProgress('Requesting upload URLs…')
        const { uploadUrls } = await getUploadUrls(
          event.eventId,
          event.organizerToken,
          photos.map((f) => ({
            filename: f.name,
            size: f.size,
            type: f.type,
          })),
        )

        setUploadProgress(`Uploading ${photos.length} photos…`)
        const results = await Promise.allSettled(
          uploadUrls.map((u, i) => uploadPhoto(u.uploadUrl, photos[i]).then(() => u.photoId)),
        )

        const succeeded = results
          .filter((r): r is PromiseFulfilledResult<string> => r.status === 'fulfilled')
          .map((r) => r.value)

        const failed = results.filter((r) => r.status === 'rejected').length

        if (failed > 0) {
          setUploadProgress('Processing has not started.')
          throw new Error(
            `${failed} upload(s) failed. Retry Upload & Process to upload the full collection again.`,
          )
        }

        photoIds = succeeded
        setUploadedPhotoIds(photoIds)
        try {
          sessionStorage.setItem(`grabpic:uploaded:${event.eventId}`, JSON.stringify(photoIds))
        } catch {
          setError('Browser storage is unavailable. Keep this tab open to retry processing.')
        }
      }

      setUploadProgress('Confirming upload…')
      const confirm = await confirmUpload(event.eventId, event.organizerToken, photoIds)
      setUploadProgress(
        confirm.status === 'ready'
          ? 'Processing complete.'
          : `Processing started${confirm.estimatedTime ? ` (est. ${confirm.estimatedTime}s)` : ''}.`,
      )

      setProcessingStatus(confirm.status)
    } catch (err) {
      if (
        err instanceof ApiRequestError &&
        ((err.status === 413 && err.code === 'UPLOAD_TOO_LARGE') ||
          (err.status === 400 && err.code === 'UPLOAD_NOT_FOUND') ||
          (err.status === 409 && err.code === 'MAX_PHOTOS_EXCEEDED'))
      ) {
        try {
          const current = await getEvent(event.eventId, event.organizerToken)
          if (current.photo_count === 0) {
            setUploadedPhotoIds(null)
            setPhotos([])
            setProcessingStatus(null)
            setUploadProgress('Processing has not started. Choose valid photos and try again.')
            sessionStorage.removeItem(`grabpic:uploaded:${event.eventId}`)
          }
        } catch {
          // Preserve the original rejection if state lookup or browser storage fails.
        }
      }
      setError(err instanceof Error ? err.message : 'Upload failed')
    } finally {
      setUploading(false)
    }
  }

  const copyText = useCallback((text: string, key: string) => {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(key)
      setTimeout(() => setCopied(null), 2000)
    })
  }, [])

  function handleDrop(e: React.DragEvent) {
    e.preventDefault()
    const files = Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith('image/'))
    if (files.length) setPhotos(files)
  }

  return (
    <>
      <SiteHeader />
      <main className="min-h-screen bg-paper paper-texture">
        <div className="mx-auto max-w-2xl px-6 py-12 md:py-20">
          <FadeIn>
            <p className="text-[11px] md:text-xs font-medium uppercase tracking-[0.1em] text-muted mb-3">
              Organizer Workspace
            </p>
            <h1 className="font-display text-3xl sm:text-4xl text-ink tracking-tight">
              {event ? eventName : 'Create an event'}
            </h1>
            <p className="mt-2 text-sm text-muted">
              {event
                ? 'Manage your event, upload photos, and share with attendees.'
                : 'Set up your event to start uploading and sharing photos.'}
            </p>
          </FadeIn>

          {error && (
            <div className="mt-6">
              <ErrorState message={error} retry={() => setError('')} />
            </div>
          )}

          {!event ? (
            <FadeIn delay={0.1}>
              <form onSubmit={handleCreateEvent} className="mt-8 space-y-5">
                <Input
                  label="Event Name"
                  placeholder="e.g. Tech Conference 2026"
                  value={eventName}
                  onChange={(e) => setEventName(e.target.value)}
                  required
                />
                <Input
                  label="Your Email"
                  type="email"
                  placeholder="sarah@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
                <Input
                  label="Your Name"
                  placeholder="Sarah Johnson"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
                <Button type="submit" showArrow loading={creating}>
                  Create Event
                </Button>
              </form>
              <form onSubmit={handleResume} className="mt-10 space-y-5 border-t border-border pt-8">
                <h2 className="text-lg font-semibold text-ink">Resume an existing event</h2>
                <Input
                  label="Event ID"
                  value={resumeEventId}
                  onChange={(e) => setResumeEventId(e.target.value)}
                  pattern="evt_[a-z0-9]{8}"
                  required
                />
                <Input
                  label="Organizer token"
                  type="password"
                  autoComplete="off"
                  value={resumeToken}
                  onChange={(e) => setResumeToken(e.target.value)}
                  required
                />
                <Button type="submit" loading={resuming}>
                  Resume event
                </Button>
              </form>
            </FadeIn>
          ) : (
            <div className="mt-8 space-y-6">
              {/* Event Overview */}
              <FadeIn>
                <div className="rounded-card border border-border bg-ivory p-6">
                  <div className="flex items-start justify-between mb-4">
                    <h2 className="text-lg font-semibold text-ink">{eventName}</h2>
                    {processingStatus && (
                      <StatusBadge
                        status={
                          processingStatus === 'ready'
                            ? 'ready'
                            : processingStatus === 'failed'
                              ? 'failed'
                              : 'processing'
                        }
                      />
                    )}
                  </div>

                  <div className="space-y-3">
                    <InfoRow
                      label="Event ID"
                      value={<span className="font-mono text-sm select-all">{event.eventId}</span>}
                    />
                    <InfoRow
                      label="Passcode"
                      value={
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-lg tracking-widest font-semibold text-ink">
                            {event.passcode}
                          </span>
                          <CopyBtn
                            onClick={() => copyText(event.passcode, 'passcode')}
                            copied={copied === 'passcode'}
                          />
                        </div>
                      }
                    />

                    <InfoRow
                      label="Share Link"
                      value={
                        <div className="flex items-center gap-2">
                          <a
                            href={event.shareUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-sm text-terracotta hover:text-terracotta-dark transition-colors inline-flex items-center gap-1"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            Open link
                          </a>
                          <CopyBtn
                            onClick={() => copyText(event.shareUrl, 'shareUrl')}
                            copied={copied === 'shareUrl'}
                          />
                        </div>
                      }
                    />
                  </div>

                  <div className="mt-4 rounded-input border border-[var(--warning)]/30 bg-[var(--warning-bg)] px-4 py-3">
                    <p className="text-xs font-medium text-[var(--warning)] mb-1">
                      Save your event ID and organizer token
                    </p>
                    <p className="text-xs text-[var(--warning)]/80 mb-2">
                      Keep both values to resume this event after refreshing or closing the page.
                    </p>
                    <div className="flex items-start gap-2">
                      <code className="text-[11px] text-[var(--warning)] break-all flex-1 select-all">
                        {event.organizerToken}
                      </code>
                      <CopyBtn
                        onClick={() => copyText(event.organizerToken, 'token')}
                        copied={copied === 'token'}
                      />
                    </div>
                  </div>
                </div>
              </FadeIn>

              {/* Photo Upload */}
              <FadeIn delay={0.08}>
                <div className="rounded-card border border-border bg-ivory p-6">
                  <h2 className="text-lg font-semibold text-ink mb-4">Upload Photos</h2>

                  {!uploadedPhotoIds && (
                    <div
                      className="flex flex-col items-center justify-center rounded-input border-2 border-dashed border-border bg-paper px-6 py-10 cursor-pointer transition-colors hover:border-terracotta/40 hover:bg-oat/20"
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={handleDrop}
                      onClick={() => fileInputRef.current?.click()}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click()
                      }}
                    >
                      <Upload className="w-6 h-6 text-muted mb-2" />
                      <p className="text-sm text-muted text-center">
                        {photos.length > 0
                          ? `${photos.length} photo${photos.length !== 1 ? 's' : ''} selected`
                          : 'Drag and drop photos, or click to browse'}
                      </p>
                      <p className="text-xs text-muted/60 mt-1">JPEG, PNG, WebP</p>
                      <input
                        ref={fileInputRef}
                        type="file"
                        multiple
                        accept="image/jpeg,image/png,image/webp"
                        onChange={(e) => setPhotos(Array.from(e.target.files || []))}
                        className="hidden"
                      />
                    </div>
                  )}

                  {(photos.length > 0 || uploadedPhotoIds) &&
                    processingStatus !== 'processing' &&
                    processingStatus !== 'ready' && (
                      <div className="mt-4 flex items-center gap-3">
                        <Button onClick={handleUpload} loading={uploading}>
                          <Upload className="w-4 h-4" />
                          {uploadedPhotoIds
                            ? processingStatus === 'failed'
                              ? 'Retry processing'
                              : 'Retry confirmation'
                            : 'Upload & Process'}
                        </Button>
                        {!uploading && !uploadedPhotoIds && (
                          <Button variant="ghost" onClick={() => setPhotos([])}>
                            Clear
                          </Button>
                        )}
                      </div>
                    )}

                  {uploadProgress && <p className="mt-3 text-sm text-muted">{uploadProgress}</p>}

                  {processingStatus && (
                    <div className="mt-3">
                      <StatusBadge
                        status={
                          processingStatus === 'ready'
                            ? 'ready'
                            : processingStatus === 'failed'
                              ? 'failed'
                              : 'processing'
                        }
                        label={
                          processingStatus === 'ready'
                            ? 'Processing complete'
                            : processingStatus === 'failed'
                              ? 'Processing failed'
                              : 'Processing photos…'
                        }
                      />
                    </div>
                  )}
                </div>
              </FadeIn>
            </div>
          )}
        </div>
      </main>
      <SiteFooter />
    </>
  )
}

function InfoRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between rounded-input bg-paper px-4 py-3">
      <span className="text-sm text-muted">{label}</span>
      {value}
    </div>
  )
}

function CopyBtn({ onClick, copied }: { onClick: () => void; copied: boolean }) {
  return (
    <button
      onClick={onClick}
      className="p-1.5 rounded-input text-muted hover:text-ink hover:bg-oat/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-terracotta"
      aria-label={copied ? 'Copied' : 'Copy to clipboard'}
    >
      {copied ? (
        <Check className="w-3.5 h-3.5 text-[var(--success)]" />
      ) : (
        <Copy className="w-3.5 h-3.5" />
      )}
    </button>
  )
}
