'use strict';

const CACHE_NAME = 'mellowchords-v42';
const IMG_CACHE_NAME = 'mellowchords-imgs-v1';
const MAX_IMG_CACHE = 250;
const LOCAL_STATIC_ASSETS = [
  './',
  './index.html',
  './app.css',
  './app.js',
  './components/setlist-picker/setlist-picker.css',
  './components/setlist-picker/setlist-picker.service.js',
  './components/setlist-picker/setlist-picker.js',
  './components/chord-parser/chord-text-viewer.css',
  './components/chord-parser/chord-dual-view.css',
  './components/chord-parser/chord-text-viewer.js',
  './components/chord-parser/chord-parser.service.js',
  './components/chord-parser/chord-verify-modal.js',
  './components/chord-parser/chord-dual-view.js',
  './features/midi/midi-settings.css',
  './features/midi/midi-footswitch.js',
  './features/midi/midi-settings.js',
  './features/friends/friends.css',
  './features/friends/friends.service.js',
  './features/friends/friends.ui.js',
  './features/live-room/live-room.css',
  './features/live-room/live-room.service.js',
  './features/live-room/live-room.ui.js',
  './features/search-suggest/song-suggest.css',
  './features/search-suggest/song-suggest.catalog.js',
  './features/search-suggest/song-suggest.service.js',
  './features/search-suggest/song-suggest.ui.js',
  './manifest.webmanifest',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable.png'
];
const EXTERNAL_STATIC_ASSETS = [
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2'
];

// Install: cache local app shell atomically, and external CDN assets best-effort
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async cache => {
      await Promise.allSettled(
        LOCAL_STATIC_ASSETS.map(url => cache.add(url).catch(err => {
          console.warn('[SW] Local pre-cache warning:', url, err);
        }))
      );
      await Promise.allSettled(
        EXTERNAL_STATIC_ASSETS.map(url => cache.add(url).catch(err => {
          console.warn('[SW] External pre-cache warning:', url, err);
        }))
      );
    }).then(() => self.skipWaiting())
  );
});

// Activate: clean up old caches & take control immediately
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => {
      return Promise.all(
        keys.filter(k => k !== CACHE_NAME && k !== IMG_CACHE_NAME).map(k => caches.delete(k))
      );
    }).then(() => self.clients.claim())
  );
});

async function putImageInCache(req, res) {
  try {
    const cache = await caches.open(IMG_CACHE_NAME);
    await cache.put(req, res);
    const keys = await cache.keys();
    if (keys.length > MAX_IMG_CACHE) {
      const excess = keys.length - MAX_IMG_CACHE;
      for (let i = 0; i < excess; i++) {
        await cache.delete(keys[i]);
      }
    }
  } catch {}
}

function normalizeImgCacheRequest(req, url) {
  try {
    const clean = new URL(url.toString());
    if (clean.hostname.includes('supabase.co') && clean.pathname.includes('/storage/v1/object/')) {
      clean.search = '';
      return new Request(clean.toString(), { method: 'GET' });
    }
    if (clean.hostname.includes('chordtabs.in.th')) {
      clean.searchParams.delete('_t');
      clean.searchParams.delete('_lb');
      clean.searchParams.delete('_retry');
      return new Request(clean.toString(), { method: 'GET' });
    }
  } catch {}
  return req;
}

function normalizeShellCacheKey(req) {
  try {
    const u = new URL(req.url);
    if (u.origin === self.location.origin && u.searchParams.has('v')) {
      u.search = '';
      return new Request(u.toString(), { method: 'GET' });
    }
  } catch {}
  return req;
}

function offlineResponse(msg = 'Offline') {
  return new Response(msg, { status: 503, statusText: 'Service Unavailable', headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}

// Fetch: network-first for HTML & versioned assets, capped Cache-First for chord images, bypass for dynamic APIs
self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);

  // Non-GET requests (e.g. Supabase Auth/DB POST/PUT/DELETE): pass through directly to network
  if (req.method !== 'GET') return;

  // Capped Cache-First image cache for wsrv.nl, images.weserv.nl, Chordtabs images, and Supabase Storage chord images
  const isImageProxy = url.hostname === 'wsrv.nl' || url.hostname.endsWith('.wsrv.nl') || url.hostname.includes('weserv.nl');
  const isChordtabsImg = url.hostname.includes('chordtabs.in.th') && (url.pathname.includes('/img/') || /\.(?:png|jpe?g|webp|gif)$/i.test(url.pathname));
  const isSupabaseStorageImg = url.hostname.includes('supabase.co') && url.pathname.includes('/storage/v1/object/') && /\.(?:png|jpe?g|webp|gif)$/i.test(url.pathname);

  if (isImageProxy || isChordtabsImg || isSupabaseStorageImg) {
    const imgKey = normalizeImgCacheRequest(req, url);
    event.respondWith(
      caches.open(IMG_CACHE_NAME).then(cache =>
        cache.match(imgKey).then(cached => {
          if (cached) return cached;
          return fetch(req).then(networkResponse => {
            const ct = (networkResponse.headers.get('content-type') || '').toLowerCase();
            if (networkResponse && ((networkResponse.ok && ct.startsWith('image/')) || (isChordtabsImg && networkResponse.type === 'opaque'))) {
              putImageInCache(imgKey, networkResponse.clone());
            }
            return networkResponse;
          }).catch(() => offlineResponse('Image unavailable offline'));
        })
      )
    );
    return;
  }

  // Completely bypass Service Worker interception for Supabase APIs, Vision AI, Jina Reader, LRCLIB, and CORS proxies
  // Note: allow fonts.googleapis.com to be cached for offline Thai font rendering
  if (
    url.hostname.includes('supabase.co') ||
    (url.hostname.includes('googleapis.com') && url.hostname !== 'fonts.googleapis.com') ||
    url.hostname.includes('openai.com') ||
    url.hostname.includes('opentyphoon.ai') ||
    url.hostname.includes('jina.ai') ||
    url.hostname.includes('lrclib.net') ||
    url.hostname.includes('allorigins') ||
    url.hostname.includes('corsproxy') ||
    url.hostname.includes('chordtabs.in.th') ||
    url.hostname.includes('itunes.apple.com') ||
    url.hostname.includes('yahoo.com') ||
    url.hostname.includes('duckduckgo.com')
  ) {
    return;
  }

  // Navigation requests (HTML pages): Network-First so new deployments apply immediately, fallback to cached index.html
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then(networkResponse => {
        if (networkResponse && networkResponse.ok) {
          caches.open(CACHE_NAME).then(cache => cache.put('./index.html', networkResponse.clone()));
        }
        return networkResponse;
      }).catch(async () => {
        const cached = await caches.match('./index.html');
        return cached || offlineResponse('App offline');
      })
    );
    return;
  }

  const cacheKey = normalizeShellCacheKey(req);

  // Versioned local assets (?v=...): Network-First so deployments update immediately, update normalized cache key
  if (url.origin === self.location.origin && url.searchParams && url.searchParams.has('v')) {
    event.respondWith(
      fetch(req).then(networkResponse => {
        if (networkResponse && networkResponse.ok) {
          const respClone = networkResponse.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(cacheKey, respClone));
        }
        return networkResponse;
      }).catch(async () => {
        const cached = (await caches.match(cacheKey)) || (await caches.match(req, { ignoreSearch: true }));
        return cached || offlineResponse('Asset unavailable offline');
      })
    );
    return;
  }

  // Static assets (CSS, JS, images, icons, fonts, CDN): Cache-First with Stale-While-Revalidate
  event.respondWith(
    caches.match(cacheKey).then(exactCached => exactCached || caches.match(req, { ignoreSearch: true })).then(cached => {
      const fetchPromise = fetch(req).then(networkResponse => {
        if (networkResponse && (networkResponse.ok || networkResponse.type === 'opaque')) {
          const respClone = networkResponse.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(cacheKey, respClone));
        }
        return networkResponse;
      }).catch(() => cached || offlineResponse('Offline'));

      return cached || fetchPromise;
    })
  );
});

// Listen for update instructions
self.addEventListener('message', event => {
  if (event.data && event.data.action === 'skipWaiting') {
    self.skipWaiting();
  }
});
