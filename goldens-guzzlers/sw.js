// Golden's Guzzlers, the app shell. The board always comes from the network. This worker only lets
// the page open when the connection is slow or gone, and lets a phone keep the page as an app.
const SHELL = 'goldens-guzzlers-shell-v4';
// How long the network has to answer before the kept page opens instead.
const SLOW_MS = 4000;
// Answers that say the site is too busy for this request, not that the page is wrong.
const BUSY = new Set([408, 429]);
const PAGE = /^\/goldens-guzzlers\/(index\.html)?$/;
const FILES = ['./', 'manifest.json', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'];

// Each file is asked for past the browser's own copy, which can be hours old. A changed icon or manifest
// needs a new SHELL name, or a phone keeps the old one.
self.addEventListener('install', event => {
  event.waitUntil(caches.open(SHELL).then(cache => cache.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('goldens-guzzlers-') && k !== SHELL).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // The board, its live connection, and anything from another site go straight to the network.
  if (url.origin !== self.location.origin || url.pathname.includes('/api/')) return;
  if (req.mode === 'navigate') {
    // The newest page when the network answers, the last one kept when it is slow, gone, too
    // busy, or answers with a server error. A page that is not there is let through. A fresh address
    // skips the browser's own copy, which can be ten minutes old.
    const fresh = req.url + (req.url.includes('?') ? '&' : '?') + 'sw=' + Date.now();
    const kept = () => caches.match('./');
    let saving = null;
    const net = fetch(fresh, { cache: 'no-store' }).then(res => {
      // A site that is too busy is not asked a second time.
      if (!res.redirected && BUSY.has(res.status)) return res;
      return res.redirected || !res.ok ? fetch(req) : res;
    }).then(res => {
      // Only the page itself is kept, never an icon opened by its address.
      if (res.ok && PAGE.test(url.pathname)) {
        const copy = res.clone();
        saving = caches.open(SHELL).then(cache => cache.put('./', copy));
      }
      return res;
    });
    const answer = net.then(
      res => (res.status >= 500 || BUSY.has(res.status) ? kept().then(hit => hit || res) : res),
      err => kept().then(hit => { if (hit) return hit; throw err; }));
    // The button that loads a newer page opens an address with `fresh` in it. The kept page is the old
    // one, so that opening waits for the network and falls back only when the network fails.
    if (url.searchParams.has('fresh')) event.respondWith(answer);
    else {
      const slow = new Promise(done => setTimeout(done, SLOW_MS)).then(kept).then(hit => hit || answer);
      event.respondWith(Promise.race([answer, slow]));
    }
    // A slow answer still finishes and is kept for the next opening.
    event.waitUntil(net.then(() => saving).catch(() => { /* the kept page stands */ }));
    return;
  }
  event.respondWith(caches.match(req).then(hit => hit || fetch(req)));
});
