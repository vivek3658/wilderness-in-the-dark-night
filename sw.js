const CACHE_NAME = 'wilderness-v7';
const APP_SHELL = [
  '/',
  '/index.html',
  '/src/main.js',
  '/src/config.js',
  '/src/state/store.js',
  '/src/i18n/translations.js',
  '/src/services/supabase.js',
  '/src/services/gps.js',
  '/src/services/audio.js',
  '/src/utils/geo.js',
  '/src/utils/game-rules.js',
  '/src/utils/qr.js',
  '/src/utils/session-cookie.js',
  '/src/utils/themes.js',
  '/src/utils/zones.js',
  '/src/utils/grid.js',
  '/src/utils/coin-keep.js',
  '/src/utils/team-exam.js',
  '/src/utils/ballistics.js',
  '/src/ui/react-env.js',
  '/src/ui/GameEngine.js',
  '/src/ui/AuthAndHub.js',
  '/src/ui/LobbyFlows.js',
  '/src/ui/GameScreen.js',
  '/src/ui/Modals.js',
  '/src/ui/App.js',
  '/src/components/icons.js',
  '/src/components/map25d.js',
  '/src/components/sprites.js',
  '/src/components/notifications.js',
  '/src/components/chatWidget.js',
  '/src/components/qrModal.js',
  '/src/components/certificate.js',
  '/src/styles/tokens.css',
  '/src/styles/layout.css',
  '/src/styles/lobby.css',
  '/src/styles/game.css',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.pathname.startsWith('/api/')) return;
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(event.request, { cache: 'no-store' })
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});
