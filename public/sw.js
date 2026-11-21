// Minimal service worker: makes the site installable as an app (PWA).
// It intentionally does NOT cache anything — protected documents and API
// responses must always come fresh from the network.

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    // Remove caches left by older versions of this worker
    caches.keys().then((keys) => Promise.all(keys.map((key) => caches.delete(key)))).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  // Only page navigations go through the worker (required for installability).
  // Everything else (API calls, files, scripts) is left to the browser untouched.
  if (event.request.mode !== 'navigate') return;

  event.respondWith(
    fetch(event.request).catch(
      () =>
        new Response(
          '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
            '<title>Offline</title><body style="font-family:system-ui;text-align:center;padding:48px 16px;color:#1f2937">' +
            '<h2>You are offline</h2><p>Check your internet connection and try again.</p></body>',
          { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        )
    )
  );
});
