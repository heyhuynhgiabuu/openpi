// Push-only Service Worker for Coca.
// Intentionally registers NO `fetch` handler — never intercepts network/SSE/CF Access traffic.

self.addEventListener('install', () => {
  void self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

function parseOpaquePush(event) {
  let kind = 'inbox'
  let tag = 'coca-update'
  try {
    const raw = event.data ? event.data.json() : null
    if (raw && typeof raw === 'object') {
      if (raw.kind === 'gate' || raw.kind === 'inbox') kind = raw.kind
      if (typeof raw.tag === 'string' && raw.tag.length > 0 && raw.tag.length <= 64) {
        tag = raw.tag
      }
    }
  } catch {
    // Fallback to generic notification on malformed payload.
  }
  const isGate = kind === 'gate'
  return {
    kind,
    tag,
    title: isGate ? 'Approval required' : 'Coca update',
    body: isGate ? 'Open Coca to review a pending action.' : 'Open Coca to view new activity.',
  }
}

self.addEventListener('push', (event) => {
  const { kind, tag, title, body } = parseOpaquePush(event)
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: { kind },
    })
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const kind = event.notification.data && event.notification.data.kind === 'gate' ? 'gate' : 'inbox'
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.postMessage({ type: 'coca:push-click', kind })
          return client.focus()
        }
      }
      return self.clients.openWindow('/')
    })
  )
})
