import { PRODUCTION_API_URLS } from './apiServers'

const cleanBase = (base) => {
  try {
    const url = new URL(base)
    if (!['http:', 'https:'].includes(url.protocol)) return ''
    if (import.meta.env.PROD && url.protocol !== 'https:') return ''
    return base.replace(/\/+$/, '')
  } catch {
    return ''
  }
}

// Ordered list of API servers: primary first, then fallbacks.
const API_BASES = (() => {
  const configured = import.meta.env.VITE_API_URLS?.trim()
  let list
  if (configured) list = configured.split(',')
  else if (import.meta.env.DEV) list = [import.meta.env.VITE_API_URL?.trim() || 'http://localhost:8000']
  else list = PRODUCTION_API_URLS
  return list.map((base) => cleanBase(base.trim())).filter(Boolean)
})()

// Which server this tab uses. Sticky for the tab's session (it survives the
// Google sign-in round trip), so a tab that had to fall back stays on the
// server holding its login cookies. A new tab tries the primary again.
const ACTIVE_KEY = 'hrms-api-server'
let activeIndex = 0
try {
  const saved = Number(sessionStorage.getItem(ACTIVE_KEY))
  if (Number.isInteger(saved) && saved > 0 && saved < API_BASES.length) activeIndex = saved
} catch {
  // Storage may be unavailable; start on the primary.
}

// The server this tab is talking to right now ('' if none is configured).
export const apiBase = () => API_BASES[activeIndex] || ''

// Move to the next server. Login cookies belong to each server's own address,
// so the user may have to sign in again there. Returns false on the last one.
function switchToNextServer(failedIndex) {
  if (failedIndex !== activeIndex) return true // another request already switched
  if (activeIndex + 1 >= API_BASES.length) return false
  activeIndex += 1
  try { sessionStorage.setItem(ACTIVE_KEY, String(activeIndex)) } catch { /* storage blocked */ }
  clearReadCaches()
  return true
}

const SERVER_DOWN_STATUSES = new Set([502, 503, 504])

// Remove bearer tokens saved by earlier builds. Authentication now uses the
// HttpOnly server cookie, which JavaScript cannot read or accidentally expose.
try {
  localStorage.removeItem('hrms_admin_token')
} catch {
  // Storage may be unavailable in restricted browser contexts.
}

let onUnauthorized = () => {}
let refreshInFlight = null

// 401 from these is final: no refresh-and-retry, no global sign-out.
// /auth/me renews from the refresh cookie on the server, so its 401 already
// means "signed out".
const PUBLIC_AUTH_ENDPOINTS = new Set([
  '/auth/me',
  '/auth/login',
  '/auth/admin/login',
  '/auth/signup',
  '/auth/google/login',
  '/auth/google/callback',
  '/auth/refresh',
  '/auth/logout',
])

export const setUnauthorizedHandler = (fn) => {
  onUnauthorized = fn
}

const REFRESH_LOCK = 'tesseract-hrms-refresh'

// Run fn while holding the cross-tab refresh lock (or directly if the browser
// has no Web Locks API). Anything that may rotate the refresh cookie must use
// it: two tabs presenting the same refresh token look like a replay and the
// server revokes the session.
const withRefreshLock = (fn) => (
  globalThis.navigator?.locks?.request
    ? navigator.locks.request(REFRESH_LOCK, fn)
    : fn()
)

async function refreshSession() {
  if (refreshInFlight) return refreshInFlight

  // The refresh cookie is shared by every tab. navigator.locks serialises
  // renewals across tabs, so the tab that waited simply rotates the newest
  // cookie — no extra /auth/me pre-check (that was a wasted 401 per renewal).
  const refreshOnce = async () => {
    const response = await fetch(`${apiBase()}/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
    })
    return response.ok
  }

  refreshInFlight = withRefreshLock(refreshOnce)
    .catch(() => false)
    .finally(() => {
      refreshInFlight = null
    })

  return refreshInFlight
}

// Departments, designations, locations, shifts and managers: read by five
// pages, changed rarely. Shared for a few minutes and dropped on any write,
// so an edit made in this tab is always visible on the next read.
const ORG_DATA_TTL_MS = 5 * 60 * 1000
let orgDataCache = null

export function getOrgData() {
  if (orgDataCache && Date.now() - orgDataCache.at < ORG_DATA_TTL_MS) {
    return orgDataCache.promise
  }
  const entry = { at: Date.now(), promise: null }
  entry.promise = request('/admin/org-data').catch((error) => {
    if (orgDataCache === entry) orgDataCache = null // never cache a failure
    throw error
  })
  orgDataCache = entry
  return entry.promise
}

// ---------- stale-while-revalidate cache for page reads ----------
//
// Opening a page you have seen before paints its last data at once, then
// refreshes it in the background. Memory only (gone on reload or sign-out),
// and emptied by every write, so after you change something no page ever
// shows the pre-change data.
const SWR_FRESH_MS = 10 * 1000 // younger than this: don't even refetch
const SWR_MAX_ENTRIES = 60
const swrCache = new Map() // path -> { at, data }
const swrInFlight = new Map() // path -> promise (dedupes hover-prefetch + mount)
let swrGeneration = 0 // bumped on every write; stale responses are discarded

function clearReadCaches() {
  orgDataCache = null
  swrCache.clear()
  swrInFlight.clear()
  swrGeneration += 1
}

function fetchIntoCache(path) {
  const pending = swrInFlight.get(path)
  if (pending) return pending
  const generation = swrGeneration
  const promise = request(path)
    .then((data) => {
      // A write landed while this read was in flight: its data may predate
      // the write, so hand it to the caller but don't keep it.
      if (generation === swrGeneration) {
        swrCache.delete(path)
        swrCache.set(path, { at: Date.now(), data })
        if (swrCache.size > SWR_MAX_ENTRIES) swrCache.delete(swrCache.keys().next().value)
      }
      return data
    })
    .finally(() => {
      if (swrInFlight.get(path) === promise) swrInFlight.delete(path)
    })
  swrInFlight.set(path, promise)
  return promise
}

// Calls onData with the cached value right away (if any), then with fresh
// data. Resolves to the fresh data; rejects like api.get on failure.
function swr(path, onData) {
  const hit = swrCache.get(path)
  if (hit) {
    onData(hit.data)
    if (Date.now() - hit.at < SWR_FRESH_MS) return Promise.resolve(hit.data)
  }
  return fetchIntoCache(path).then((data) => {
    if (data !== hit?.data) onData(data)
    return data
  })
}

// Warm the cache (e.g. on menu hover) so the page opens with data in hand.
function prefetch(path) {
  const hit = swrCache.get(path)
  if (hit && Date.now() - hit.at < SWR_FRESH_MS) return
  fetchIntoCache(path).catch(() => {})
}

async function request(path, { method = 'GET', body, formData } = {}, hasRetried = false) {
  if (!apiBase()) {
    throw new Error('HRMS API URL is not configured for this deployment.')
  }

  const isWrite = method !== 'GET'
  if (isWrite) clearReadCaches()

  const headers = {}

  if (body !== undefined && body !== null) {
    headers['Content-Type'] = 'application/json'
  }

  const serverIndex = activeIndex
  let response
  try {
    response = await fetch(`${apiBase()}${path}`, {
      method,
      headers,
      credentials: 'include',
      body: formData || (
        body !== undefined && body !== null
          ? JSON.stringify(body)
          : undefined
      ),
    })
  } catch (networkError) {
    response = null
    if (!switchToNextServer(serverIndex)) throw networkError
  }
  if (response === null || SERVER_DOWN_STATUSES.has(response.status)) {
    const switched = response === null || switchToNextServer(serverIndex)
    if (switched) {
      // Reads are safe to repeat on the other server. A write is not: the
      // first server may have saved it before failing, so don't send it twice.
      if (!isWrite) return request(path, { method, body, formData }, hasRetried)
      throw new Error('The server did not respond. Please check and try again.')
    }
  }
  // A read that overlapped this write may have cached the old values.
  if (isWrite) clearReadCaches()

  if (response.status === 401) {
    const endpoint = path.split('?')[0]
    const isPublicAuthEndpoint = PUBLIC_AUTH_ENDPOINTS.has(endpoint)

    if (!isPublicAuthEndpoint && !hasRetried) {
      const renewed = await refreshSession()
      if (renewed) {
        return request(path, { method, body, formData }, true)
      }
    }

    if (!isPublicAuthEndpoint) {
      clearReadCaches() // never show one user's cached data to the next
      onUnauthorized()
    }

    let detail = 'Session expired. Please sign in again.'

    try {
      const data = await response.json()

      if (typeof data.detail === 'string') {
        detail = data.detail
      } else if (Array.isArray(data.detail)) {
        detail = data.detail.map((item) => item.msg).join(', ')
      }
    } catch {
      // Keep the default error message if the response is not JSON.
    }

    throw new Error(detail)
  }

  if (!response.ok) {
    let detail = 'Something went wrong'

    try {
      const data = await response.json()

      if (typeof data.detail === 'string') {
        detail = data.detail
      } else if (Array.isArray(data.detail)) {
        detail = data.detail.map((item) => item.msg).join(', ')
      }
    } catch {
      // Keep the default message if the response is not JSON.
    }

    throw new Error(detail)
  }

  if (response.headers.get('content-type')?.includes('text/csv')) {
    return response.blob()
  }

  if (response.status === 204) {
    return null
  }

  return response.json()
}

export const api = {
  get: (path) => request(path),
  swr,
  prefetch,

  // Current user, or null when signed out. One round trip: the server renews
  // an expired access cookie from the refresh cookie itself.
  session: () => withRefreshLock(() => request('/auth/me')).catch(() => null),

  post: (path, body) =>
    request(path, {
      method: 'POST',
      body,
    }),

  put: (path, body) =>
    request(path, {
      method: 'PUT',
      body,
    }),

  del: (path) =>
    request(path, {
      method: 'DELETE',
    }),

  postForm: (path, formData) =>
    request(path, {
      method: 'POST',
      formData,
    }),
}

export async function downloadCsv(path, filename) {
  const blob = await request(path)
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')

  anchor.href = url
  anchor.download = filename
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export const localNowIso = () => {
  const date = new Date()

  const pad = (value) => String(value).padStart(2, '0')

  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  )
}
