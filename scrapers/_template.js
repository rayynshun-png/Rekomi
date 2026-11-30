'use strict';

/*
  TEMPLATE SCRAPER BARU
  Cara pakai:
    1. Salin file ini, ganti namanya tanpa awalan "_"   (mis. scrapers/mangaku.js)
    2. Isi metadata dan 3 fungsi di bawah
    3. Restart server  ->  sumber otomatis muncul di dropdown website

  Tes tanpa website:  node scrapers/mangaku.js search "judul"
*/

const cheerio = require('cheerio');

const HOST = 'contoh-komik.com';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

// Helper kecil: ambil HTML (Node 18+ punya fetch bawaan)
async function getHTML(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://' + HOST + '/' } });
  if (!res.ok) throw new Error('HTTP ' + res.status + ' pada ' + url);
  return res.text();
}

/* 1) Cari komik.
   Kembalikan: { count, results: [{ title, link, cover }] }  (cover boleh null) */
async function search(query) {
  const html = await getHTML('https://' + HOST + '/?s=' + encodeURIComponent(query));
  const $ = cheerio.load(html);
  const results = [];
  $('.item-komik').each((_, el) => {
    const a = $(el).find('a').first();
    results.push({
      title: $(el).find('.judul').text().trim(),
      link: new URL(a.attr('href'), 'https://' + HOST).toString(),
      cover: $(el).find('img').attr('src') || null
    });
  });
  return { count: results.length, results };
}

/* 2) Detail komik.
   Kembalikan: { source, title, cover, synopsis, info, chapters: [{ title, link, date }] }
   - info: objek bebas, mis. { status: 'Ongoing', pengarang: '...' }
   - chapters: urutan terbaru -> terlama */
async function getManga(url) {
  const html = await getHTML(url);
  const $ = cheerio.load(html);
  const chapters = [];
  $('.daftar-chapter a').each((_, a) => {
    chapters.push({
      title: $(a).text().trim(),
      link: new URL($(a).attr('href'), url).toString(),
      date: null
    });
  });
  return {
    source: url,
    title: $('h1').first().text().trim(),
    cover: $('meta[property="og:image"]').attr('content') || null,
    synopsis: $('.sinopsis').text().trim() || null,
    info: {},
    chapters
  };
}

/* 3) Halaman chapter.
   Kembalikan: { source, title, images: [{ index, url, alt }], prev, next }
   - prev / next: { title, link } atau null */
async function getChapter(url) {
  const html = await getHTML(url);
  const $ = cheerio.load(html);
  const images = [];
  $('#reader img').each((i, img) => {
    const src = $(img).attr('data-src') || $(img).attr('src');
    if (src) images.push({ index: images.length + 1, url: new URL(src, url).toString(), alt: null });
  });
  const prevHref = $('a.prev').attr('href');
  const nextHref = $('a.next').attr('href');
  return {
    source: url,
    title: $('h1').first().text().trim(),
    images,
    prev: prevHref ? { title: 'Sebelumnya', link: new URL(prevHref, url).toString() } : null,
    next: nextHref ? { title: 'Berikutnya', link: new URL(nextHref, url).toString() } : null
  };
}

module.exports = {
  // ---- metadata wajib ----
  id: 'contoh',                       // unik, huruf kecil/angka/strip
  name: 'Contoh Komik',               // tampil di dropdown
  hosts: [HOST],                      // domain situs (validasi URL + proxy gambar)
  referer: 'https://' + HOST + '/',   // dikirim saat mengambil gambar

  // ---- opsional ----
  // imageHosts: ['cdn.contoh-komik.com'],      // domain CDN gambar bila berbeda
  // suggest: ['judul a', 'judul b'],           // saran di beranda
  // mangaLinkFromChapter: (url) => '...',      // untuk tombol "kembali ke daftar chapter"
  // resolveDomain: async (host) => '1.2.3.4',  // bypass DNS bila perlu

  // ---- fungsi wajib ----
  search,
  getManga,
  getChapter
};
