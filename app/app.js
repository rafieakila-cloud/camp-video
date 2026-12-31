/* CAMP — short-form licensed video archive. No uploads. No tracking. */
(() => {
  'use strict';

  const KEY = 'camp.state.v1';
  const OAUTH_KEY = 'camp.gitlab.oauth.v1';
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];

  const DEFAULT = {
    account: null, // { provider:'gitlab'|'local', sub, name, initial, avatar, token, username }
    likes: [],
    saves: [],
    downloads: [],
    gitlabClientId: '',
    gitlabRedirect: '',
    gitlabToken: '',
    gitlabUser: null
  };
  let S = load();
  let items = [];
  let filtered = [];
  let view = 'feed';
  let source = 'ALL';
  let query = '';
  let activeIndex = 0;
  let infoItem = null;
  let toastTimer = null;

  function load() {
    try { return { ...DEFAULT, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; }
    catch { return { ...DEFAULT }; }
  }
  function save() { localStorage.setItem(KEY, JSON.stringify(S)); }

  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
  }

  const esc = (s) => String(s || '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* ---------- Konten aman: filter ketat judol / porno / dewasa ---------- */
  const ALLOW_HOSTS = [
    'rafieakila-cloud.github.io', 'gitlab.com',
    'images-assets.nasa.gov', 'images.nasa.gov',
    'videos.pexels.com', 'images.pexels.com', 'www.pexels.com',
    'upload.wikimedia.org', 'commons.wikimedia.org',
    'creativecommons.org', 'fonts.googleapis.com', 'fonts.gstatic.com'
  ];
  const BLOCK_WORDS = [
    'judol','judi','slot','casino','kasino','togel','lotre','situs slot','maxwin',
    'porno','xnxx','xvideos','pornhub','onlyfans','hentai','nude','naked',
    'seks','sex','dewasa','adult','18+','erotis','erotic','bogon','bokep',
    'violence','gore','blood','kill','murder','weapon','drug','narkoba'
  ];
  function hostAllowed(url) {
    try { return ALLOW_HOSTS.includes(new URL(url).hostname.toLowerCase()); }
    catch { return false; }
  }
  function isSafeItem(x) {
    const blob = [x.title, x.caption, x.credit, x.source, x.tag, x.video, x.poster, x.page].join(' ').toLowerCase();
    if (!hostAllowed(x.video)) return false;
    if (x.poster && !hostAllowed(x.poster)) return false;
    for (const w of BLOCK_WORDS) if (blob.includes(w)) return false;
    return true;
  }

  const IS_LOGGED = () => !!S.account;
  function requireLogin(msg) {
    if (IS_LOGGED()) return true;
    toast(msg || 'Masuk dulu untuk menyimpan, menyukai, atau mengunduh');
    openSheet('accountSheet');
    return false;
  }

  /* ---------- Boot ---------- */
  async function boot() {
    $('#cfgRedirect').value = location.origin + location.pathname;
    S.gitlabRedirect = $('#cfgRedirect').value;
    $('#cfgClientId').value = S.gitlabClientId || '';

    // Handle GitLab OAuth callback (?code=...&state=...)
    await handleOAuthCallback();

    try {
      const r = await fetch('catalog.json', { cache: 'no-cache' });
      const j = await r.json();
      items = (j.items || []).filter((x) => x.video && x.licenseShort && isSafeItem(x));
    } catch (e) {
      $('#bootSub').textContent = 'GAGAL MEMUAT ARSIP';
      console.error(e);
      return;
    }
    renderCounts();
    renderAccount();
    applyFilter();
    $('#boot').classList.add('done');
    setTimeout(() => { $('#boot').hidden = true; }, 500);
    $('#app').hidden = false;
    observeVisible();
  }

  /* ---------- GitLab OAuth (PKCE, permanent config) ---------- */
  function b64url(buf) {
    const bytes = new Uint8Array(buf);
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function rand(n = 32) {
    const a = new Uint8Array(n);
    crypto.getRandomValues(a);
    return b64url(a);
  }
  async function pkceChallenge(verifier) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    return b64url(digest);
  }

  $('#cfgClientId').addEventListener('input', (e) => {
    S.gitlabClientId = e.target.value.trim();
    save();
  });

  $('#btnGitlab').addEventListener('click', async () => {
    const id = S.gitlabClientId;
    if (!id) { toast('Isi Application ID GitLab dulu'); $('#cfgClientId').focus(); return; }
    const verifier = rand();
    const challenge = await pkceChallenge(verifier);
    const state = rand(16);
    sessionStorage.setItem(OAUTH_KEY, JSON.stringify({ verifier, state, redirect: location.origin + location.pathname }));
    const url = new URL('https://gitlab.com/oauth/authorize');
    url.searchParams.set('client_id', id);
    url.searchParams.set('redirect_uri', location.origin + location.pathname);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'read_user');
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    location.href = url.toString();
  });

  async function handleOAuthCallback() {
    const p = new URLSearchParams(location.search);
    const code = p.get('code');
    const state = p.get('state');
    if (!code) return;
    let pending;
    try { pending = JSON.parse(sessionStorage.getItem(OAUTH_KEY) || 'null'); } catch {}
    if (!pending || pending.state !== state) { toast('Sesi GitLab tidak cocok, coba lagi'); return; }
    try {
      const body = new URLSearchParams({
        client_id: S.gitlabClientId,
        code,
        code_verifier: pending.verifier,
        grant_type: 'authorization_code',
        redirect_uri: pending.redirect
      });
      const tr = await fetch('https://gitlab.com/oauth/token', { method: 'POST', body });
      const tok = await tr.json();
      if (!tok.access_token) throw new Error(tok.error_description || tok.error || 'Token gagal');
      const ur = await fetch('https://gitlab.com/api/v4/user', {
        headers: { Authorization: `Bearer ${tok.access_token}` }
      });
      const u = await ur.json();
      if (!u.id) throw new Error('Profil GitLab gagal diambil');
      S.gitlabToken = tok.access_token;
      S.gitlabUser = { sub: String(u.id), username: u.username, name: u.name, avatar: u.avatar_url };
      S.account = {
        provider: 'gitlab',
        sub: String(u.id),
        name: u.name || u.username,
        username: u.username,
        initial: (u.name || u.username || 'G').trim().charAt(0).toUpperCase(),
        avatar: u.avatar_url || ''
      };
      save();
      sessionStorage.removeItem(OAUTH_KEY);
      history.replaceState({}, '', location.pathname);
      toast('Berhasil masuk dengan GitLab');
    } catch (e) {
      console.error(e);
      history.replaceState({}, '', location.pathname);
      toast('GitLab login gagal: ' + e.message);
    }
  }

  /* ---------- Local account ---------- */
  $('#btnLocalLogin').addEventListener('click', () => {
    const name = $('#localName').value.trim();
    const pass = $('#localPass').value;
    if (!name) { toast('Isi nama tampilan dulu'); return; }
    if (pass.length < 4) { toast('Kata sandi minimal 4 karakter'); return; }
    const sub = 'local:' + name.toLowerCase();
    S.account = { provider: 'local', sub, name, initial: name.charAt(0).toUpperCase(), avatar: '' };
    save();
    $('#localPass').value = '';
    renderAccount();
    render();
    toast('Akun lokal aktif: ' + name);
  });

  $('#btnLogout').addEventListener('click', () => {
    S.account = null;
    save();
    renderAccount();
    render();
    toast('Keluar dari akun');
  });

  $('#btnSaveName').addEventListener('click', () => {
    const v = $('#editDisplayName').value.trim();
    if (!v) return toast('Nama tidak boleh kosong');
    S.account.name = v;
    save(); renderAccount(); render();
    toast('Nama akun diperbarui');
  });
  $('#btnSaveInitial').addEventListener('click', () => {
    const v = $('#editInitial').value.trim().slice(0, 2).toUpperCase();
    if (!v) return toast('Isi 1–2 huruf');
    S.account.initial = v;
    save(); renderAccount(); render();
    toast('Logo akun diperbarui');
  });

  function renderAccount() {
    const a = S.account;
    $('#accAvatar').textContent = a ? (a.initial || 'C') : 'G';
    $('#accAvatar').style.background = a ? '' : 'var(--surface)';
    $('#accAvatar').style.color = a ? 'var(--accent-ink)' : 'var(--muted)';
    $('#accAvatar').style.border = a ? 'none' : '1px solid var(--line2)';
    $('#accLabel').textContent = a ? a.name.toUpperCase().slice(0, 14) : 'MASUK';
    $('#accGuest').hidden = !!a;
    $('#accMember').hidden = !a;
    if (a) {
      $('#accBadge').textContent = a.initial || 'C';
      $('#accBadge').style.background = '';
      $('#accBadge').style.color = '';
      if (a.avatar) {
        $('#accBadge').innerHTML = `<img src="${esc(a.avatar)}" alt="" style="width:100%;height:100%;object-fit:cover">`;
      }
      $('#accName').textContent = a.name;
      $('#accMeta').textContent = a.provider === 'gitlab'
        ? `GITLAB @${a.username || a.sub} · TERSIMPAN PERMANEN`
        : 'AKUN LOKAL · TERSIMPAN PERMANEN';
      $('#editDisplayName').value = a.name;
      $('#editInitial').value = a.initial || 'C';
      $('#statLikes').textContent = S.likes.length;
      $('#statSaved').textContent = S.saves.length;
      $('#statDownloads').textContent = S.downloads.length;
      const saved = items.filter((x) => S.saves.includes(x.id));
      $('#savedMini').textContent = saved.length
        ? `${saved.length} vidio tersimpan di perangkat ini. Buka tab SIMPANAN atau filter TERSIMPAN untuk menontonnya.`
        : 'Belum ada vidio tersimpan. Tekan ikon simpan pada vidio yang kamu suka.';
    } else {
      $('#accBadge').innerHTML = 'G';
      $('#accBadge').style.background = 'var(--surface)';
      $('#accBadge').style.color = 'var(--muted)';
      $('#accName').textContent = 'Mode Tamu';
      $('#accMeta').textContent = 'Nonton saja · tanpa akun';
    }
    renderCounts();
  }

  /* ---------- Filters & feed ---------- */
  function renderCounts() {
    $('#cntAll').textContent = items.length;
    $('#cntNasa').textContent = items.filter((x) => x.source === 'NASA').length;
    $('#cntPexels').textContent = items.filter((x) => x.source === 'Pexels').length;
    $('#cntCommons').textContent = items.filter((x) => x.source === 'Wikimedia Commons').length;
    $('#cntSaved').textContent = S.saves.length;
  }

  function applyFilter() {
    const q = query.trim().toLowerCase();
    filtered = items.filter((x) => {
      if (source === 'SAVED' && !S.saves.includes(x.id)) return false;
      if (source !== 'ALL' && source !== 'SAVED' && x.source !== source) return false;
      if (q) {
        const blob = [x.title, x.caption, x.credit, x.source, x.licenseShort, x.tag].join(' ').toLowerCase();
        if (!blob.includes(q)) return false;
      }
      return true;
    });
    activeIndex = 0;
    render();
  }

  function shortHTML(x, i) {
    const liked = S.likes.includes(x.id);
    const saved = S.saves.includes(x.id);
    const canDl = !!x.downloadable;
    const badge = x.source === 'Wikimedia Commons' ? 'WIKIMEDIA' : x.source.toUpperCase();
    return `
      <article class="short" data-id="${esc(x.id)}" data-idx="${i}">
        <video playsinline preload="${i < 2 ? 'auto' : 'none'}" loop muted
          ${x.poster ? `poster="${esc(x.poster)}"` : ''}
          src="${esc(x.video)}"></video>
        <div class="scrim"></div>
        <div class="tapzone" data-act="toggle"></div>
        <div class="playmark"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8V4z"/></svg></div>
        <div class="short-index"><b>${String(i + 1).padStart(2, '0')}</b><span class="src-tag">${badge}</span></div>
        <button class="short-license-btn" data-act="info">LISENSI</button>
        <div class="short-meta">
          <h2 class="short-title">${esc(x.title)}</h2>
          <div class="short-credit">${esc(x.credit)}</div>
          <div class="short-licline"><span></span>${esc(x.licenseShort)}</div>
        </div>
        <div class="short-actions">
          <button class="act ${liked ? 'is-on' : ''}" data-act="like" aria-label="Suka">
            <svg viewBox="0 0 24 24" fill="none"><path d="M12 20.5S3.5 15 3.5 9.2A4.7 4.7 0 0 1 12 6.3a4.7 4.7 0 0 1 8.5 2.9c0 5.8-8.5 11.3-8.5 11.3Z" stroke="currentColor" stroke-width="1.8"/></svg>
            <span>${S.likes.length && liked ? 'SUKA' : 'SUKA'}</span>
          </button>
          <button class="act ${saved ? 'is-on' : ''}" data-act="save" aria-label="Simpan">
            <svg viewBox="0 0 24 24" fill="none"><path d="M6 3.5h12v17l-6-4.2-6 4.2v-17Z" stroke="currentColor" stroke-width="1.8"/></svg>
            <span>SIMPAN</span>
          </button>
          <button class="act ${canDl ? '' : 'is-locked'}" data-act="download" aria-label="Unduh">
            <svg viewBox="0 0 24 24" fill="none"><path d="M12 3.5v12m0 0-4-4m4 4 4-4M4.5 19.5h15" stroke="currentColor" stroke-width="1.8"/></svg>
            <span>UNDUH</span>
          </button>
          <button class="act" data-act="info" aria-label="Detail lisensi">
            <svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.8"/><path d="M12 10.5v6M12 7.5v1" stroke="currentColor" stroke-width="1.8"/></svg>
            <span>DETAIL</span>
          </button>
        </div>
        <div class="progress"><span></span></div>
      </article>`;
  }

  function render() {
    const feed = $('#feed');
    if (view !== 'feed') {
      feed.innerHTML = renderSavedView();
      return;
    }
    if (!filtered.length) {
      feed.innerHTML = `<div class="empty"><div class="empty-mark">CAMP</div>
        <p>${source === 'SAVED'
          ? 'Belum ada vidio tersimpan. Masuk dulu, lalu tekan SIMPAN pada vidio yang ingin disimpan.'
          : 'Tidak ada vidio yang cocok dengan pencarian atau filter ini.'}</p>
        <button id="emptyReset">LIHAT SEMUA</button></div>`;
      $('#emptyReset')?.addEventListener('click', () => {
        source = 'ALL'; query = ''; $('#searchInput').value = '';
        $$('.rail-item').forEach((b) => b.classList.toggle('is-active', b.dataset.source === 'ALL'));
        applyFilter();
      });
      return;
    }
    const head = source === 'SAVED' ? 'SIMPANAN' : source === 'ALL' ? 'ARSIP VIDIO PENDEK' : source.toUpperCase();
    feed.innerHTML = `<div class="feed-head">
        <div><div class="feed-kicker">${IS_LOGGED() ? 'AKUN AKTIF / ' + esc(S.account.name.toUpperCase()) : 'MODE TAMU / NONTON SAJA'}</div>
        <h1 class="feed-title">${head}</h1></div>
        <div class="feed-count">${filtered.length} KLIP<br>SUMBER TERBUKA</div>
      </div><div class="feed-rule"></div>
      <div class="shorts">${filtered.map(shortHTML).join('')}</div>`;
    $$('.bnav').forEach((b) => b.classList.toggle('is-active', b.dataset.view === 'feed'));
    bindShorts();
  }

  function renderSavedView() {
    if (!IS_LOGGED()) {
      return `<div class="saved-view"><div class="feed-head" style="padding-left:0;padding-right:0">
          <div><div class="feed-kicker">AKUN DIPERLUKAN</div><h1 class="feed-title">SIMPANAN</h1></div></div>
          <div class="empty"><div class="empty-mark">CAMP</div>
          <p>Masuk dengan GitLab atau akun lokal untuk melihat vidio yang kamu simpan. Tanpa akun, kamu tetap bisa nonton seluruh arsip.</p>
          <button id="savedLogin">MASUK</button></div></div>`;
    }
    const saved = items.filter((x) => S.saves.includes(x.id));
    if (!saved.length) {
      return `<div class="saved-view"><div class="feed-head" style="padding-left:0;padding-right:0">
          <div><div class="feed-kicker">${esc(S.account.name.toUpperCase())}</div><h1 class="feed-title">SIMPANAN</h1></div></div>
          <div class="empty"><div class="empty-mark">CAMP</div><p>Belum ada vidio tersimpan. Tekan SIMPAN pada vidio yang kamu suka.</p>
          <button id="savedBrowse">JELAJAHI ARSIP</button></div></div>`;
    }
    return `<div class="saved-view"><div class="feed-head" style="padding-left:0;padding-right:0">
        <div><div class="feed-kicker">${esc(S.account.name.toUpperCase())} / ${saved.length} KLIP</div><h1 class="feed-title">SIMPANAN</h1></div></div>
        <div class="saved-grid">${saved.map((x, i) => `
          <div class="saved-card" data-open="${esc(x.id)}">
            ${x.poster ? `<img src="${esc(x.poster)}" alt="" loading="lazy">` : `<video src="${esc(x.video)}" muted preload="metadata"></video>`}
            <div class="sc-tint"></div>
            <div class="sc-no">${String(i + 1).padStart(2, '0')}</div>
            <button class="sc-del" data-unsave="${esc(x.id)}" aria-label="Hapus"><svg viewBox="0 0 24 24" fill="none"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2"/></svg></button>
            <div class="sc-body"><div class="sc-src">${x.source === 'Wikimedia Commons' ? 'WIKIMEDIA' : x.source.toUpperCase()}</div><div class="sc-title">${esc(x.title)}</div></div>
          </div>`).join('')}</div></div>`;
  }

  $('#feed').addEventListener('click', (e) => {
    if (e.target.closest('#savedLogin')) { openSheet('accountSheet'); return; }
    if (e.target.closest('#savedBrowse')) { setView('feed'); return; }
    const del = e.target.closest('[data-unsave]');
    if (del) {
      e.stopPropagation();
      S.saves = S.saves.filter((id) => id !== del.dataset.unsave);
      save(); renderAccount(); render(); toast('Dihapus dari simpanan');
      return;
    }
    const card = e.target.closest('[data-open]');
    if (card) {
      source = 'SAVED'; query = ''; $('#searchInput').value = '';
      $$('.rail-item').forEach((b) => b.classList.toggle('is-active', b.dataset.source === 'SAVED'));
      setView('feed');
      const target = $$('.short').find((el) => el.dataset.id === card.dataset.open);
      target?.scrollIntoView({ behavior: 'instant' });
    }
  });

  /* ---------- Short interactions ---------- */
  function bindShorts() {
    $$('.short').forEach((el) => {
      const v = el.querySelector('video');
      const bar = el.querySelector('.progress span');
      v.addEventListener('timeupdate', () => {
        if (v.duration) bar.style.width = (v.currentTime / v.duration * 100) + '%';
      });
      v.addEventListener('error', () => {
        el.querySelector('.short-meta').insertAdjacentHTML('beforebegin',
          '<div style="position:absolute;top:50%;left:20px;right:20px;z-index:4;font-family:var(--mono);font-size:11px;color:var(--muted);text-align:center">SUMBER SEDANG TIDAK TERSEDIA</div>');
      });
      el.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-act]');
        if (!btn) return;
        e.stopPropagation();
        const act = btn.dataset.act;
        const item = filtered[Number(el.dataset.idx)];
        if (act === 'toggle') return togglePlay(el);
        if (act === 'like') return doLike(item, btn);
        if (act === 'save') return doSave(item, btn);
        if (act === 'download') return doDownload(item);
        if (act === 'info') return openInfo(item);
      });
    });
  }

  function togglePlay(el) {
    const v = el.querySelector('video');
    if (v.paused) { v.play().catch(() => {}); el.classList.remove('paused'); }
    else { v.pause(); el.classList.add('paused'); }
  }

  function doLike(item, btn) {
    if (!requireLogin('Masuk dulu untuk menyukai vidio')) return;
    const on = S.likes.includes(item.id);
    S.likes = on ? S.likes.filter((x) => x !== item.id) : [...S.likes, item.id];
    save();
    btn.classList.toggle('is-on', !on);
    renderAccount();
    toast(on ? 'Suka dihapus' : 'Ditambahkan ke suka');
  }

  function doSave(item, btn) {
    if (!requireLogin('Masuk dulu untuk menyimpan vidio')) return;
    const on = S.saves.includes(item.id);
    S.saves = on ? S.saves.filter((x) => x !== item.id) : [...S.saves, item.id];
    save();
    btn.classList.toggle('is-on', !on);
    renderCounts(); renderAccount();
    if (view === 'saved') render();
    toast(on ? 'Dihapus dari simpanan' : 'Vidio disimpan');
  }

  function doDownload(item) {
    if (!requireLogin('Masuk dulu untuk mengunduh vidio secara legal')) return;
    if (!item.downloadable) { toast('Vidio ini tidak mengizinkan unduhan sesuai lisensinya'); return; }
    const a = document.createElement('a');
    a.href = item.video;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.download = `${item.source}-${item.id}.mp4`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    if (!S.downloads.includes(item.id)) { S.downloads.push(item.id); save(); renderAccount(); }
    toast('Unduh dari CDN resmi ' + item.source);
  }

  /* ---------- Intersection: autoplay active short only ---------- */
  let io;
  function observeVisible() {
    io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const v = e.target.querySelector('video');
        if (e.isIntersecting && e.intersectionRatio > 0.6) {
          activeIndex = Number(e.target.dataset.idx);
          $$('.short').forEach((s) => {
            if (s !== e.target) { s.querySelector('video').pause(); s.classList.add('paused'); }
          });
          e.target.classList.remove('paused');
          v.play().catch(() => { e.target.classList.add('paused'); });
        } else if (!e.isIntersecting) {
          v.pause();
          e.target.classList.add('paused');
        }
      }
    }, { threshold: [0, 0.6, 1] });
    const attach = () => $$('.short').forEach((el) => io.observe(el));
    attach();
    feedMutation = new MutationObserver(attach);
    feedMutation.observe($('#feed'), { childList: true });
  }
  let feedMutation;

  /* ---------- Info sheet ---------- */
  function openInfo(item) {
    if (!item) return;
    infoItem = item;
    $$('.short video').forEach((v) => v.pause());
    $('#infoSource').textContent = item.source.toUpperCase() + ' / LISENSI & KREDIT';
    $('#infoTitle').textContent = item.title;
    $('#infoDesc').textContent = item.caption || 'Vidio pendek berlisensi terbuka dari arsip resmi sumber.';
    $('#infoLicense').innerHTML = `<a href="${esc(item.licenseUrl)}" target="_blank" rel="noopener noreferrer">${esc(item.license)}</a>`;
    $('#infoCredit').textContent = item.credit;
    $('#infoPage').href = item.page;
    $('#infoPage').textContent = 'Buka halaman asli di ' + item.source;
    const canDl = !!item.downloadable;
    $('#infoActions').innerHTML = `
      <button class="btn-primary" id="infoDownload">${canDl ? 'UNDUH VIDIO' : 'UNDUH TIDAK DIIZINKAN'}</button>
      <a class="btn-ghost" href="${esc(item.licenseUrl)}" target="_blank" rel="noopener noreferrer">BACA LISENSI</a>`;
    $('#infoDownload').disabled = !canDl;
    if (!canDl) $('#infoDownload').style.opacity = '.5';
    $('#infoDownload').addEventListener('click', () => doDownload(item));
    $('#infoNote').textContent = IS_LOGGED()
      ? 'Akun aktif. Unduhan diarahkan langsung ke CDN resmi sumber tanpa memuat ulang di server Camp.'
      : 'Mode tamu: kamu bisa menonton, tetapi tidak bisa mengunduh. Masuk untuk menyimpan dan mengunduh sesuai lisensi.';
    openSheet('infoSheet');
  }

  /* ---------- Sheets & nav ---------- */
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="http"]');
    if (a && !hostAllowed(a.href)) { e.preventDefault(); toast('Tautan diblokir filter keamanan Camp'); }
  }, true);

  function openSheet(id) {
    $$('.short video').forEach((v) => v.pause());
    $('#' + id).hidden = false;
  }
  function closeSheet(id) { $('#' + id).hidden = true; }
  $$('[data-close]').forEach((el) => el.addEventListener('click', () => closeSheet(el.dataset.close)));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') $$('.sheet').forEach((s) => { s.hidden = true; });
  });

  function setView(v) {
    view = v;
    if (v === 'saved') { $$('.short video').forEach((x) => x.pause()); }
    $$('.bnav').forEach((b) => b.classList.toggle('is-active', b.dataset.view === v));
    render();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
  $$('.bnav').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.view === 'account') openSheet('accountSheet');
    else setView(b.dataset.view);
  }));
  $('#btnAccount').addEventListener('click', () => openSheet('accountSheet'));
  $('#btnLicenses').addEventListener('click', () => openSheet('licenseSheet'));
  $('#brandHome').addEventListener('click', () => { source = 'ALL'; query = ''; $('#searchInput').value = ''; setView('feed'); });
  $('#brandHome').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#brandHome').click(); });

  $('#btnSearch').addEventListener('click', () => {
    const bar = $('#searchBar');
    bar.hidden = !bar.hidden;
    $('#sourceRail').hidden = !bar.hidden;
    if (!bar.hidden) $('#searchInput').focus();
    else { query = ''; $('#searchInput').value = ''; applyFilter(); }
  });
  $('#searchClose').addEventListener('click', () => {
    $('#searchBar').hidden = true; $('#sourceRail').hidden = false;
    query = ''; $('#searchInput').value = ''; applyFilter();
  });
  $('#searchInput').addEventListener('input', (e) => {
    query = e.target.value;
    if (view !== 'feed') setView('feed');
    applyFilter();
  });

  $$('.rail-item').forEach((b) => b.addEventListener('click', () => {
    source = b.dataset.source;
    $$('.rail-item').forEach((x) => x.classList.toggle('is-active', x === b));
    if (view !== 'feed') setView('feed');
    else applyFilter();
  }));

  boot();
})();
