'use strict';

const express = require('express');
const path = require('path');
const https = require('https');
const dns = require('dns');
const scrapers = require('./scrapers'); // memuat otomatis semua scraper di folder scrapers/

const app = express();
const PORT = process.env.PORT || 3000;

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

/* ---------- Validasi URL per sumber ---------- */
function hostMatches(hostname, list) {
  hostname = hostname.toLowerCase();
  return list.some((h) => {
    h = String(h).toLowerCase();
    return hostname === h || hostname.endsWith('.' + h);
  });
}

// forImage = true  -> juga menerima imageHosts (CDN gambar)
function isAllowedUrl(source, u, forImage) {
  try {
    const p = new URL(u);
    if (!/^https?:$/.test(p.protocol)) return false;
    const hosts = forImage ? source.hosts.concat(source.imageHosts || []) : source.hosts;
    return hostMatches(p.hostname, hosts);
  } catch (e) {
    return false;
  }
}

/* ---------- Cache sederhana di memori ---------- */
const cache = new Map();

async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.val;
  const val = await fn();
  cache.set(key, { val, exp: Date.now() + ttlMs });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return val;
}

/* ---------- Helper route ---------- */
const wrap = (fn) => (req, res) =>
  fn(req, res).catch((e) => {
    if (!res.headersSent) res.status(502).json({ error: e.message || 'Terjadi kesalahan' });
  });

// Ambil scraper dari :source, kirim 404 bila tidak ada
function sourceOf(req, res) {
  const source = scrapers.get(req.params.source);
  if (!source) {
    res.status(404).json({ error: 'Sumber "' + req.params.source + '" tidak ditemukan' });
    return null;
  }
  return source;
}

// Ambil query ?url= yang valid untuk sumber ini
function urlOf(source, req, res) {
  const url = String(req.query.url || '');
  if (!isAllowedUrl(source, url, false)) {
    res.status(400).json({ error: 'Parameter url tidak valid untuk sumber ini' });
    return null;
  }
  return url;
}

/* ---------- API ---------- */

// GET /api/sources  -> daftar scraper yang termuat
app.get('/api/sources', (req, res) => res.json({ sources: scrapers.list() }));

// GET /api/:source/search?q=lookism
app.get(
  '/api/:source/search',
  wrap(async (req, res) => {
    const source = sourceOf(req, res);
    if (!source) return;
    const q = String(req.query.q || '').trim();
    if (!q) return res.status(400).json({ error: 'Parameter q wajib diisi' });
    const data = await cached('search:' + source.id + ':' + q.toLowerCase(), 5 * 60 * 1000, () => source.search(q));
    res.json(data);
  })
);

function getMangaCached(source, url) {
  return cached('manga:' + source.id + ':' + url, 10 * 60 * 1000, () => source.getManga(url));
}

// GET /api/:source/manga?url=...
app.get(
  '/api/:source/manga',
  wrap(async (req, res) => {
    const source = sourceOf(req, res);
    if (!source) return;
    const url = urlOf(source, req, res);
    if (!url) return;
    res.json(await getMangaCached(source, url));
  })
);

// GET /api/:source/cover?url=...  (ringan, dipakai lazy-load cover di grid)
app.get(
  '/api/:source/cover',
  wrap(async (req, res) => {
    const source = sourceOf(req, res);
    if (!source) return;
    const url = urlOf(source, req, res);
    if (!url) return;
    const m = await getMangaCached(source, url);
    res.set('Cache-Control', 'public, max-age=3600');
    res.json({ cover: m.cover || null });
  })
);

// GET /api/:source/chapter?url=...
app.get(
  '/api/:source/chapter',
  wrap(async (req, res) => {
    const source = sourceOf(req, res);
    if (!source) return;
    const url = urlOf(source, req, res);
    if (!url) return;
    const data = await cached('chapter:' + source.id + ':' + url, 10 * 60 * 1000, () => source.getChapter(url));
    const mangaLink =
      typeof source.mangaLinkFromChapter === 'function' ? source.mangaLinkFromChapter(url) : null;
    res.json({ ...data, mangaLink });
  })
);

/* ---------- Proxy gambar ----------
   Mengambil gambar dengan Referer milik sumber supaya lolos hotlink protection. */
function resolveHost(source, hostname) {
  if (typeof source.resolveDomain === 'function') return Promise.resolve(source.resolveDomain(hostname));
  return dns.promises.lookup(hostname, { family: 4 }).then((r) => r.address);
}

function proxyImage(source, target, res, redirects) {
  let u;
  try {
    u = new URL(target);
  } catch (e) {
    return res.status(400).end();
  }

  resolveHost(source, u.hostname)
    .then((ip) => {
      const req = https.request(
        {
          host: ip,
          port: 443,
          path: u.pathname + u.search,
          method: 'GET',
          servername: u.hostname,
          timeout: 20000,
          headers: {
            Host: u.hostname,
            'User-Agent': UA,
            Referer: source.referer,
            Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
            'Accept-Encoding': 'identity'
          }
        },
        (up) => {
          const code = up.statusCode || 0;
          if (code >= 300 && code < 400 && up.headers.location && redirects > 0) {
            up.resume();
            const next = new URL(up.headers.location, target).toString();
            if (!isAllowedUrl(source, next, true)) return res.status(403).end();
            return proxyImage(source, next, res, redirects - 1);
          }
          if (code !== 200) {
            up.resume();
            return res.status(code === 404 ? 404 : 502).end();
          }
          res.set({
            'Content-Type': up.headers['content-type'] || 'image/jpeg',
            'Cache-Control': 'public, max-age=604800'
          });
          if (up.headers['content-length']) res.set('Content-Length', up.headers['content-length']);
          up.pipe(res);
        }
      );
      req.on('error', () => {
        if (!res.headersSent) res.status(502).end();
      });
      req.setTimeout(20000, () => req.destroy(new Error('timeout')));
      req.end();
    })
    .catch(() => {
      if (!res.headersSent) res.status(502).end();
    });
}

// GET /api/:source/image?url=...
app.get('/api/:source/image', (req, res) => {
  const source = scrapers.get(req.params.source);
  if (!source) return res.status(404).end();
  const url = String(req.query.url || '');
  if (!isAllowedUrl(source, url, true)) return res.status(400).end();
  proxyImage(source, url, res, 4);
});

/* ---------- File statis (frontend) ---------- */
app.use(express.static(path.join(__dirname, 'public')));

app.listen(PORT, () => {
  console.log('Komik Reader berjalan di http://localhost:' + PORT);
});
