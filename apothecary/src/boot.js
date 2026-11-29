// Entry module. index.html loads this file with the release's BUILD value as a
// ?v= query, which release.ps1 stamps on every push. The value is read back
// from this module's own URL and handed on, so main.js and every module it
// imports dynamically carry the same ?v= and a deploy changes all of their
// URLs, which keeps the edge cache from serving a stale copy. Living in a file
// rather than an inline script lets the page's content security policy
// refuse inline script outright.
const build = new URL(import.meta.url).searchParams.get('v') || '0';
window.__APOTHECARY_BUILD = build;
await import('./main.js?v=' + build);
