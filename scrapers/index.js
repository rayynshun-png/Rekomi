'use strict';

/*
  Registry scraper.
  Setiap file .js (atau folder berisi index.js) di folder ini otomatis dimuat sebagai sumber komik.
  Aturan:
    - File yang namanya diawali "_" diabaikan (contoh: _template.js).
    - File "index.js" ini juga diabaikan.
    - Scraper yang tidak memenuhi kontrak akan dilewati dengan peringatan di console,
      jadi satu scraper rusak tidak menjatuhkan server.

  Kontrak scraper (lihat _template.js untuk contoh lengkap):
    id          string unik, huruf kecil/angka/strip, dipakai di URL (mis. "komiku")
    name        nama tampilan di dropdown
    hosts       array domain situs (untuk validasi URL & proxy gambar)
    referer     header Referer saat mengambil gambar
    search(q)                 -> { count, results: [{ title, link, cover }] }
    getManga(url)             -> { title, cover, synopsis, info, chapters: [{ title, link, date }], source }
    getChapter(url)           -> { title, source, images: [{ index, url, alt }], prev, next }
  Opsional:
    imageHosts  domain CDN gambar tambahan
    suggest     array saran judul di beranda
    mangaLinkFromChapter(url) -> URL halaman komik dari URL chapter (untuk tombol "kembali")
    resolveDomain(host)       -> IP (bila perlu bypass DNS)
*/

const fs = require('fs');
const path = require('path');

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const sources = new Map();

function validate(mod, fallbackId) {
  const problems = [];
  const id = mod.id || fallbackId;
  if (!ID_RE.test(String(id))) problems.push('id harus huruf kecil/angka/strip');
  if (!mod.name || typeof mod.name !== 'string') problems.push('name wajib (string)');
  if (!Array.isArray(mod.hosts) || !mod.hosts.length) problems.push('hosts wajib (array domain)');
  if (!mod.referer || typeof mod.referer !== 'string') problems.push('referer wajib (string)');
  for (const fn of ['search', 'getManga', 'getChapter']) {
    if (typeof mod[fn] !== 'function') problems.push(fn + '() wajib berupa fungsi');
  }
  return { id, problems };
}

function load() {
  for (const entry of fs.readdirSync(__dirname, { withFileTypes: true })) {
    const name = entry.name;
    if (name === 'index.js' || name.startsWith('_') || name.startsWith('.')) continue;

    let file;
    let fallbackId;
    if (entry.isDirectory()) {
      file = path.join(__dirname, name);
      fallbackId = name;
    } else if (name.endsWith('.js')) {
      file = path.join(__dirname, name);
      fallbackId = path.basename(name, '.js');
    } else continue;

    try {
      const mod = require(file);
      const { id, problems } = validate(mod, fallbackId);
      if (problems.length) {
        console.warn('[scrapers] dilewati ' + name + ': ' + problems.join('; '));
        continue;
      }
      if (sources.has(id)) {
        console.warn('[scrapers] dilewati ' + name + ': id "' + id + '" sudah dipakai');
        continue;
      }
      sources.set(id, { ...mod, id });
      console.log('[scrapers] dimuat: ' + id + ' (' + mod.name + ')');
    } catch (e) {
      console.warn('[scrapers] gagal memuat ' + name + ': ' + e.message);
    }
  }
}

load();

module.exports = {
  get: (id) => sources.get(id) || null,
  // data publik untuk frontend (tanpa fungsi)
  list: () =>
    [...sources.values()].map((s) => ({
      id: s.id,
      name: s.name,
      suggest: Array.isArray(s.suggest) ? s.suggest : []
    }))
};
