import type { OrganizerEventResponse } from '@grabpic/types'

const BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8787'

export class ApiRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message)
    this.name = 'ApiRequestError'
  }
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...options?.headers },
    ...options,
  })
  const data = await res.json()
  if (!res.ok)
    throw new ApiRequestError(
      typeof data?.error === 'string' ? data.error : `Request failed: ${res.status}`,
      res.status,
      typeof data?.code === 'string' ? data.code : undefined,
    )
  return data as T
}

function organizerHeaders(organizerToken: string): HeadersInit {
  return { Authorization: `Bearer ${organizerToken}` }
}

export interface CreateEventPayload {
  name: string
  organizerEmail: string
  organizerName: string
  expiryDays?: number
}

export interface CreateEventResponse {
  eventId: string
  passcode: string
  organizerToken: string
  uploadUrl: string
  shareUrl: string
  qrCode: string
  expiresAt: number
}

export interface UploadUrlsResponse {
  uploadUrls: Array<{ photoId: string; uploadUrl: string; filename: string }>
}

export interface ConfirmUploadPayload {
  photoIds: string[]
}

export interface ConfirmUploadResponse {
  status: string
  jobId?: string
  estimatedTime?: number
}

export interface EventStatusResponse {
  status: string
  photoCount: number
  faceCount: number
  progress: number
  error: string | null
}

export interface MatchPayload {
  passcode?: string
  inviteToken?: string
  selfieData: string
}

export interface EventAccessResponse {
  eventId: string
  name: string
  status: 'processing' | 'ready' | 'expired' | 'failed'
}

export interface MatchResponse {
  matches: Array<{
    photoId: string
    similarity: number
    url: string
    thumbnailUrl: string
    width: number
    height: number
    faces: Array<{
      bbox: { x: number; y: number; width: number; height: number }
      isMatch: boolean
    }>
  }>
  assetTtlSeconds?: number
  totalMatches: number
  processingTime: number
}

export interface DeleteEventResponse {
  deleted: boolean
  photosDeleted: number
  storageFreed: number
}

export function createEvent(payload: CreateEventPayload) {
  return request<CreateEventResponse>('/events', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function getEvent(eventId: string, organizerToken: string) {
  return request<OrganizerEventResponse>(`/events/${eventId}`, {
    headers: organizerHeaders(organizerToken),
  })
}

export function lookupEvent(passcode: string) {
  return request<EventAccessResponse>('/events/lookup', {
    method: 'POST',
    body: JSON.stringify({ passcode }),
  })
}

export function getEventByInviteToken(inviteToken: string) {
  return request<EventAccessResponse>(`/events/invite/${encodeURIComponent(inviteToken)}`)
}

export function getEventStatus(eventId: string, organizerToken: string) {
  return request<EventStatusResponse>(`/events/${eventId}/status`, {
    headers: organizerHeaders(organizerToken),
  })
}

export function getUploadUrls(
  eventId: string,
  organizerToken: string,
  photos: Array<{ filename: string; size: number; type: string }>,
) {
  return request<UploadUrlsResponse>(`/events/${eventId}/upload`, {
    method: 'POST',
    headers: organizerHeaders(organizerToken),
    body: JSON.stringify({ photos }),
  })
}

export function confirmUpload(eventId: string, organizerToken: string, photoIds: string[]) {
  return request<ConfirmUploadResponse>(`/events/${eventId}/upload/confirm`, {
    method: 'POST',
    headers: organizerHeaders(organizerToken),
    body: JSON.stringify({ photoIds }),
  })
}

export function matchSelfie(eventId: string, payload: MatchPayload) {
  return request<MatchResponse>(`/events/${eventId}/match`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function deleteEvent(eventId: string, organizerToken: string) {
  return request<DeleteEventResponse>(`/events/${eventId}`, {
    method: 'DELETE',
    headers: organizerHeaders(organizerToken),
  })
}

export async function uploadPhoto(url: string, photo: File): Promise<void> {
  const response = await fetch(url, {
    method: 'PUT',
    body: photo,
    headers: { 'Content-Type': photo.type },
  })
  if (!response.ok) throw new Error(`Upload failed for ${photo.name}: ${response.status}`)
}
