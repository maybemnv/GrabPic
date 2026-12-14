'use client'

import { useEffect, useRef, useState } from 'react'
import {
  createEvent,
  ApiRequestError,
  getEvent,
  getUploadUrls,
  confirmUpload,
  uploadPhoto,
  getEventStatus,
  type CreateEventResponse,
  type CreateEventPayload,
} from '@/lib/api'

type OrganizerEvent = Pick<
  CreateEventResponse,
  'eventId' | 'passcode' | 'organizerToken' | 'shareUrl' | 'expiresAt'
> & { name: string }

export function useOrganizerWorkflow() {
  const [event, setEvent] = useState<OrganizerEvent | null>(null)
  const [photos, setPhotos] = useState<File[]>([])
  const [uploadedPhotoIds, setUploadedPhotoIds] = useState<string[] | null>(null)
  const openingRef = useRef(false)
  const [opening, setOpening] = useState<'creating' | 'resuming' | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState('')
  const [processingStatus, setProcessingStatus] = useState<string | null>(null)
  const [error, setError] = useState('')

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

  async function resume(eventId: string, organizerToken: string) {
    if (openingRef.current) return false
    openingRef.current = true
    setError('')
    setOpening('resuming')
    try {
      const token = organizerToken.trim()
      const saved = await getEvent(eventId.trim(), token)
      let photoIds: unknown = null
      try {
        photoIds =
          saved.retry_photo_ids ??
          JSON.parse(sessionStorage.getItem(`grabpic:uploaded:${saved.id}`) || 'null')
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
      setEvent({
        name: saved.name,
        eventId: saved.id,
        organizerToken: token,
        passcode: saved.passcode,
        shareUrl: new URL(`/e/${saved.invite_token}`, window.location.origin).toString(),
        expiresAt: saved.expires_at,
      })
      setProcessingStatus(saved.photo_count > 0 ? saved.status : null)
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to resume event')
      return false
    } finally {
      openingRef.current = false
      setOpening(null)
    }
  }

  async function create(payload: CreateEventPayload) {
    if (openingRef.current) return
    openingRef.current = true
    const name = payload.name
    setError('')
    setOpening('creating')
    try {
      const data = await createEvent(payload)
      setEvent({ ...data, name })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create event')
    } finally {
      openingRef.current = false
      setOpening(null)
    }
  }

  async function upload() {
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
        } catch {}
      }
      setError(err instanceof Error ? err.message : 'Upload failed')
    } finally {
      setUploading(false)
    }
  }

  return {
    event,
    photos,
    creating: opening === 'creating',
    resuming: opening === 'resuming',
    uploading,
    error,
    uploadProgress,
    showPhotoPicker: !uploadedPhotoIds,
    canUpload:
      Boolean(photos.length > 0 || uploadedPhotoIds) &&
      processingStatus !== 'processing' &&
      processingStatus !== 'ready',
    canClearPhotos: !uploading && !uploadedPhotoIds,
    uploadLabel: uploadedPhotoIds
      ? processingStatus === 'failed'
        ? 'Retry processing'
        : 'Retry confirmation'
      : 'Upload & Process',
    status: processingStatus
      ? processingStatus === 'ready'
        ? ('ready' as const)
        : processingStatus === 'failed'
          ? ('failed' as const)
          : ('processing' as const)
      : null,
    statusLabel:
      processingStatus === 'ready'
        ? 'Processing complete'
        : processingStatus === 'failed'
          ? 'Processing failed'
          : 'Processing photos…',
    create,
    resume,
    upload,
    selectPhotos: (files: File[]) => setPhotos(files),
    dismissError: () => setError(''),
  }
}
