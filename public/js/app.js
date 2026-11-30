/* ==========================================================
   Komik Reader — app.js (multi-sumber)
   Routing memakai hash, id sumber selalu jadi segmen pertama:
     #/                          beranda (lanjut baca + favorit)
     #/<sumber>/search/<kata>    hasil pencarian
     #/<sumber>/manga/<url>      detail komik + daftar chapter
     #/<sumber>/read/<url>       halaman baca chapter
   Daftar sumber diambil dari server (/api/sources), jadi
   menambah scraper baru tidak perlu mengubah file ini.
   ========================================================== */
(() => {
  'use strict';

  const $ = (s, el = document) => el.querySelector(s);
  const view = $('#view');
  const enc = encodeURIComponent;
  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const DEFAULT_SUGGEST = [];

  /* ---------- State sumber ---------- */
  let sources = [];
  let current = null; // id sumber aktif

  const srcById = (id) => sources.find((s) => s.id === id) || null;
  const hash = (src, name, arg) => '#/' + src + '/' + name + '/' + enc(arg);

  // Semua gambar lewat proxy server (menghindari hotlink protection)
  const proxy = (src, u) => (u ? '/api/' + src + '/image?url=' + enc(u) : '');

  /* ---------- Penyimpanan lokal ---------- */
  const store = {
    get(key, fallback) {
      try {
        const v = localStorage.getItem('kr:' + key);
        return v ? JSON.parse(v) : fallback;
      } catch (e) {
        return fallback;
      }
    },
    set(key, value) {
      try {
        localStorage.setItem('kr:' + key, JSON.stringify(value));
      } catch (e) {}
    }
  };

  /* ---------- Helper API ---------- */
  async function api(path) {
    const res = await fetch(path);
    let data = null;
    try { data = await res.json(); } catch (e) {}
    if (!res.ok || !data || data.error) {
      throw new Error((data && data.error) || 'Permintaan gagal (' + res.status + ')');
    }
    return data;
  }

  /* ---------- Favorit (dikunci per sumber + link) ---------- */
  const favKey = (src, link) => src + '|' + link;
  const isFav = (src, link) => store.get('favs', []).some((f) => favKey(f.src, f.link) === favKey(src, link));
  function toggleFav(item) {
    let favs = store.get('favs', []);
    const k = favKey(item.src, item.link);
    if (favs.some((f) => favKey(f.src, f.link) === k)) favs = favs.filter((f) => favKey(f.src, f.link) !== k);
    else favs.unshift(item);
    store.set('favs', favs);
    return isFav(item.src, item.link);
  }

  /* ---------- Cover lazy-load (antrian 2 request sekaligus) ---------- */
  const coverQueue = [];
  let coverActive = 0;

  function setCover(el, src, cover) {
    el.innerHTML = '<img src="' + esc(proxy(src, cover)) + '" alt="" loading="lazy">';
    el.classList.add('has-img');
  }

  async function fetchCover(src, link) {
    const covers = store.get('covers', {});
    const k = favKey(src, link);
    if (covers[k]) return covers[k];
    const data = await api('/api/' + src + '/cover?url=' + enc(link));
    if (data.cover) {
      covers[k] = data.cover;
      store.set('covers', covers);
    }
    return data.cover;
  }

  function pumpCovers() {
    while (coverActive < 2 && coverQueue.length) {
      const el = coverQueue.shift();
      if (!el.isConnected) continue;
      coverActive++;
      const src = el.dataset.src;
      fetchCover(src, el.dataset.link)
        .then((c) => { if (c && el.isConnected) setCover(el, src, c); })
        .catch(() => {})
        .finally(() => { coverActive--; pumpCovers(); });
    }
  }

  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((e) => {
        if (!e.isIntersecting) return;
        io.unobserve(e.target);
        coverQueue.push(e.target);
      });
      pumpCovers();
    },
    { rootMargin: '200px' }
  );

  function hydrateCovers(root) {
    root.querySelectorAll('.cover[data-link]').forEach((el) => {
      if (el.dataset.cover) setCover(el, el.dataset.src, el.dataset.cover);
      else io.observe(el);
    });
  }

  /* ---------- Template kecil ---------- */
  function grid(items, defaultSrc) {
    const covers = store.get('covers', {});
    return (
      '<div class="grid">' +
      items
        .map((m) => {
          const src = m.src || defaultSrc;
          const cover = m.cover || covers[favKey(src, m.link)] || '';
          return (
            '<a class="card" href="' + hash(src, 'manga', m.link) + '">' +
            '<div class="cover" data-src="' + esc(src) + '" data-link="' + esc(m.link) + '"' + (cover ? ' data-cover="' + esc(cover) + '"' : '') + '>' +
            '<span class="ph">' + esc((m.title || '?').slice(0, 1).toUpperCase()) + '</span></div>' +
            '<h3>' + esc(m.title) + '</h3></a>'
          );
        })
        .join('') +
      '</div>'
    );
  }

  function skeletonGrid(n = 10) {
    return (
      '<div class="grid skeleton">' +
      Array.from({ length: n }, () => '<div><div class="cover"></div><div class="line"></div></div>').join('') +
      '</div>'
    );
  }

  function errorView(msg) {
    view.innerHTML =
      '<div class="notice error"><p>' + esc(msg) + '</p>' +
      '<button class="btn" id="retry">Coba lagi</button></div>';
    $('#retry').addEventListener('click', route);
  }

  /* ---------- Router ---------- */
  let renderId = 0;
  let cleanup = null;

  function route() {
    renderId++;
    if (cleanup) { cleanup(); cleanup = null; }
    window.scrollTo(0, 0);

    const parts = location.hash.replace(/^#\/?/, '').split('/');
    const srcId = parts[0] || '';
    const name = parts[1] || '';
    let arg = '';
    try { arg = decodeURIComponent(parts.slice(2).join('/')); } catch (e) {}

    if (srcId && srcById(srcId)) setCurrent(srcId);

    document.body.classList.toggle('reading', name === 'read' && !!srcById(srcId));

    if (srcById(srcId) && arg) {
      if (name === 'search') return renderSearch(arg);
      if (name === 'manga') return renderManga(arg);
      if (name === 'read') return renderReader(arg);
    }
    return renderHome();
  }

  function setCurrent(id) {
    current = id;
    store.set('source', id);
    $('#source').value = id;
  }

  /* ---------- Halaman: Beranda ---------- */
  function renderHome() {
    document.title = 'Komik Reader';
    const src = srcById(current);
    const suggest = (src && src.suggest) || DEFAULT_SUGGEST;
    const favs = store.get('favs', []).map((f) => ({ ...f, src: f.src || sources[0].id }));
    const recent = Object.values(store.get('last', {}))
      .filter((r) => r && r.chapterLink && srcById(r.src))
      .sort((a, b) => b.at - a.at)
      .slice(0, 6);

    view.innerHTML =
      '<section class="hero"><div class="bubble">' +
      '<h1>Mau baca apa hari ini?</h1>' +
      '<p>Cari judul di <strong>' + esc(src ? src.name : '') + '</strong>, lanjutkan chapter terakhir, dan simpan komik favoritmu.</p></div>' +
      (suggest.length
        ? '<div class="chips">' +
          suggest.map((s) => '<a class="chip" href="' + hash(current, 'search', s) + '">' + esc(s) + '</a>').join('') +
          '</div>'
        : '') +
      '</section>' +
      (recent.length
        ? '<section><h2>Lanjut baca</h2><div class="resume-list">' +
          recent
            .map(
              (r) =>
                '<a class="resume" href="' + hash(r.src, 'read', r.chapterLink) + '"><strong>' + esc(r.title) + '</strong>' +
                '<span>' + esc(r.chapterTitle) + ' · ' + esc((srcById(r.src) || {}).name) + '</span></a>'
            )
            .join('') +
          '</div></section>'
        : '') +
      (favs.length ? '<section><h2>Favorit</h2>' + grid(favs, current) + '</section>' : '') +
      (!recent.length && !favs.length
        ? '<p class="empty">Belum ada riwayat. Ketik judul di kolom pencarian' + (suggest.length ? ' atau pilih salah satu saran di atas' : '') + '.</p>'
        : '');

    hydrateCovers(view);
  }

  /* ---------- Halaman: Pencarian ---------- */
  async function renderSearch(q) {
    const t = renderId;
    const src = current;
    document.title = 'Cari: ' + q + ' · Komik Reader';
    $('#q').value = q;
    view.innerHTML = '<section><h2>Mencari “' + esc(q) + '”…</h2>' + skeletonGrid() + '</section>';

    try {
      const data = await api('/api/' + src + '/search?q=' + enc(q));
      if (t !== renderId) return;
      if (!data.results || !data.results.length) {
        view.innerHTML = '<p class="empty">Tidak ada hasil untuk “' + esc(q) + '” di ' + esc(srcById(src).name) + '. Coba kata kunci lain atau ganti sumber.</p>';
        return;
      }
      view.innerHTML =
        '<section><h2>' + data.results.length + ' hasil untuk “' + esc(q) + '”</h2>' + grid(data.results, src) + '</section>';
      hydrateCovers(view);
    } catch (e) {
      if (t === renderId) errorView(e.message);
    }
  }

  /* ---------- Halaman: Detail komik ---------- */
  async function renderManga(link) {
    const t = renderId;
    const src = current;
    view.innerHTML = '<p class="loading">Memuat detail komik…</p>';

    try {
      const m = await api('/api/' + src + '/manga?url=' + enc(link));
      if (t !== renderId) return;

      const mLink = m.source || link;
      document.title = m.title + ' · Komik Reader';
      store.set('ctx', { src, link: mLink, title: m.title });

      const last = store.get('last', {})[favKey(src, mLink)];
      const chapters = m.chapters || [];
      const firstChapter = chapters.length ? chapters[chapters.length - 1] : null; // daftar urut terbaru → lama

      const infoHtml = Object.entries(m.info || {})
        .slice(0, 8)
        .map(([k, v]) => '<div><dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd></div>')
        .join('');

      view.innerHTML =
        '<div class="detail">' +
        '<div class="cover" id="dcover"><span class="ph">' + esc((m.title || '?').slice(0, 1).toUpperCase()) + '</span></div>' +
        '<div>' +
        '<h1>' + esc(m.title) + '</h1>' +
        '<div class="actions">' +
        (last ? '<a class="btn primary" href="' + hash(src, 'read', last.chapterLink) + '">Lanjut: ' + esc(last.chapterTitle) + '</a>' : '') +
        (firstChapter
          ? '<a class="btn ' + (last ? '' : 'primary') + '" href="' + hash(src, 'read', firstChapter.link) + '">Mulai dari awal</a>'
          : '') +
        '<button class="btn" id="fav"></button>' +
        '</div>' +
        (infoHtml ? '<dl class="info">' + infoHtml + '</dl>' : '') +
        (m.synopsis
          ? '<p class="synopsis clamp" id="syn">' + esc(m.synopsis) + '</p><button class="link-btn" id="syn-toggle">Selengkapnya</button>'
          : '') +
        '</div></div>' +
        '<section><div class="chapters-head"><h2>' + chapters.length + ' chapter</h2>' +
        '<div class="chapters-tools"><input id="cf" type="search" placeholder="Cari nomor…" aria-label="Cari chapter">' +
        '<button class="btn" id="sort">Terbaru dulu</button></div></div>' +
        '<ul class="chapter-list" id="clist"></ul></section>';

      // cover
      if (m.cover) setCover($('#dcover'), src, m.cover);

      // favorit
      const favBtn = $('#fav');
      const favItem = { src, link: mLink, title: m.title, cover: m.cover || null };
      const paintFav = () => {
        const on = isFav(src, mLink);
        favBtn.textContent = on ? '♥ Tersimpan' : '♡ Simpan ke favorit';
        favBtn.classList.toggle('on', on);
      };
      paintFav();
      favBtn.addEventListener('click', () => { toggleFav(favItem); paintFav(); });

      // sinopsis
      const syn = $('#syn');
      const synBtn = $('#syn-toggle');
      if (syn && synBtn) {
        synBtn.addEventListener('click', () => {
          const clamped = syn.classList.toggle('clamp');
          synBtn.textContent = clamped ? 'Selengkapnya' : 'Ringkas';
        });
      }

      // daftar chapter (filter + urutan)
      let asc = false;
      let filter = '';
      const readMap = store.get('read', {});
      const list = $('#clist');

      function drawChapters() {
        let items = chapters.slice();
        if (asc) items.reverse();
        if (filter) items = items.filter((c) => (c.title || '').toLowerCase().includes(filter));
        list.innerHTML = items.length
          ? items
              .map(
                (c) =>
                  '<li class="' + (readMap[favKey(src, c.link)] ? 'read' : '') + '"><a href="' + hash(src, 'read', c.link) + '">' +
                  '<span class="name">' + esc(c.title) + '</span>' +
                  (c.date ? '<span class="date">' + esc(c.date) + '</span>' : '') +
                  '</a></li>'
              )
              .join('')
          : '<li class="empty">Chapter tidak ditemukan.</li>';
      }
      drawChapters();

      $('#cf').addEventListener('input', (e) => { filter = e.target.value.trim().toLowerCase(); drawChapters(); });
      $('#sort').addEventListener('click', (e) => {
        asc = !asc;
        e.target.textContent = asc ? 'Terlama dulu' : 'Terbaru dulu';
        drawChapters();
      });
    } catch (e) {
      if (t === renderId) errorView(e.message);
    }
  }

  /* ---------- Halaman: Reader ---------- */
  async function renderReader(chLink) {
    const t = renderId;
    const src = current;
    view.innerHTML = '<p class="loading">Memuat chapter…</p>';

    try {
      const ch = await api('/api/' + src + '/chapter?url=' + enc(chLink));
      if (t !== renderId) return;

      const chSource = ch.source || chLink;
      document.title = ch.title + ' · Komik Reader';

      // link halaman komik: dari scraper bila ada, kalau tidak dari konteks terakhir
      const ctx = store.get('ctx', null);
      const mangaLink = ch.mangaLink || (ctx && ctx.src === src ? ctx.link : '');
      const mangaTitle = ctx && ctx.src === src && ctx.link === mangaLink ? ctx.title : ch.title;
      const backHref = mangaLink ? hash(src, 'manga', mangaLink) : '#/';

      // simpan riwayat
      const last = store.get('last', {});
      last[favKey(src, mangaLink || chSource)] = { src, title: mangaTitle, chapterTitle: ch.title, chapterLink: chSource, at: Date.now() };
      store.set('last', last);
      const read = store.get('read', {});
      read[favKey(src, chSource)] = 1;
      store.set('read', read);

      const navBtn = (item, label, arrow) => {
        const left = arrow === '‹' ? '‹ ' : '';
        const right = arrow === '›' ? ' ›' : '';
        return item
          ? '<a class="btn" href="' + hash(src, 'read', item.link) + '">' + left + '<span>' + label + '</span>' + right + '</a>'
          : '<span class="btn disabled">' + left + '<span>' + label + '</span>' + right + '</span>';
      };

      let wide = store.get('wide', false);

      const pagesHtml = ch.images && ch.images.length
        ? ch.images
            .map(
              (im) =>
                '<figure class="page" style="margin:0"><img src="' + esc(proxy(src, im.url)) + '" alt="' + esc(im.alt || 'Halaman ' + im.index) + '" loading="lazy" data-src="' + esc(im.url) + '">' +
                '<button class="retry" type="button">Muat ulang gambar</button></figure>'
            )
            .join('')
        : '<div class="notice error"><p>Gambar chapter tidak ditemukan. Chapter ini mungkin belum tersedia.</p>' +
          '<a class="btn" href="' + backHref + '">Kembali</a></div>';

      view.innerHTML =
        '<div class="progress"><i id="prog"></i></div>' +
        '<div class="reader-bar" id="rbar">' +
        '<a class="icon-btn" href="' + backHref + '" aria-label="Kembali ke daftar chapter">←</a>' +
        '<div class="rtitle">' + esc(ch.title) + '</div>' +
        '<button class="icon-btn" id="wtoggle" aria-label="Ganti lebar halaman" title="Ganti lebar halaman">⇔</button>' +
        '<div class="rnav">' + navBtn(ch.prev, 'Sebelumnya', '‹') + navBtn(ch.next, 'Berikutnya', '›') + '</div>' +
        '</div>' +
        '<div class="pages' + (wide ? ' wide' : '') + '" id="pages">' + pagesHtml + '</div>' +
        '<nav class="reader-end">' + navBtn(ch.prev, 'Chapter sebelumnya', '‹') + navBtn(ch.next, 'Chapter berikutnya', '›') + '</nav>';

      // status gambar: loaded / failed / retry
      view.querySelectorAll('.page').forEach((fig) => {
        const img = $('img', fig);
        img.addEventListener('load', () => { fig.classList.add('loaded'); fig.classList.remove('failed'); });
        img.addEventListener('error', () => fig.classList.add('failed'));
        $('.retry', fig).addEventListener('click', () => {
          fig.classList.remove('failed');
          img.src = proxy(src, img.dataset.src) + '&r=' + Date.now();
        });
      });

      // lebar halaman
      $('#wtoggle').addEventListener('click', () => {
        wide = !wide;
        store.set('wide', wide);
        $('#pages').classList.toggle('wide', wide);
      });

      // progress bar + sembunyikan bar saat scroll turun
      const bar = $('#rbar');
      const prog = $('#prog');
      let lastY = window.scrollY;
      const onScroll = () => {
        const y = window.scrollY;
        const max = document.documentElement.scrollHeight - window.innerHeight;
        prog.style.width = (max > 0 ? Math.min(100, (y / max) * 100) : 0) + '%';
        if (y > lastY + 6 && y > 120) bar.classList.add('hide');
        else if (y < lastY - 6) bar.classList.remove('hide');
        lastY = y;
      };
      window.addEventListener('scroll', onScroll, { passive: true });

      // keyboard: ← sebelumnya, → berikutnya
      const onKey = (e) => {
        if (e.target && /input|textarea|select/i.test(e.target.tagName)) return;
        if (e.key === 'ArrowLeft' && ch.prev) location.hash = hash(src, 'read', ch.prev.link);
        if (e.key === 'ArrowRight' && ch.next) location.hash = hash(src, 'read', ch.next.link);
      };
      window.addEventListener('keydown', onKey);

      cleanup = () => {
        window.removeEventListener('scroll', onScroll);
        window.removeEventListener('keydown', onKey);
      };
    } catch (e) {
      if (t === renderId) errorView(e.message);
    }
  }

  /* ---------- Form pencarian & dropdown sumber ---------- */
  $('#search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('#q').value.trim();
    if (q && current) location.hash = hash(current, 'search', q);
  });

  $('#source').addEventListener('change', (e) => {
    setCurrent(e.target.value);
    const q = $('#q').value.trim();
    // bila sedang di halaman pencarian, ulangi pencarian di sumber baru; selain itu ke beranda
    if (q && /\/search\//.test(location.hash)) location.hash = hash(current, 'search', q);
    else location.hash = '#/';
    if (location.hash === '#/') route();
  });

  window.addEventListener('hashchange', route);

  /* ---------- Mulai: ambil daftar sumber dari server ---------- */
  (async function init() {
    try {
      const data = await api('/api/sources');
      sources = data.sources || [];
      if (!sources.length) {
        view.innerHTML = '<div class="notice error"><p>Belum ada scraper yang termuat. Tambahkan file scraper di folder <code>scrapers/</code>, lalu restart server.</p></div>';
        return;
      }
      $('#source').innerHTML = sources.map((s) => '<option value="' + esc(s.id) + '">' + esc(s.name) + '</option>').join('');
      const saved = store.get('source', null);
      setCurrent(srcById(saved) ? saved : sources[0].id);
      route();
    } catch (e) {
      errorView(e.message);
    }
  })();
})();
