/* Civil's notice board stays inside civil.html so its three Civil views
   switch with one hash navigation, just like Academy's sections. */
(() => {
  const list = document.getElementById('civilNoticeList');
  if (!list) return;
  const byId = (id) => document.getElementById(id);
  const safe = (value) => String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const proxy = 'https://du-exam-proxy.md-shaikh-alam-005.workers.dev';
  const cacheKey = 'civil_ex_api_v1';
  const base = 'https://bk.eco.du.ac.bd/get-notice-file/';
  let notices = [];

  const banglaDigits = (s) => String(s || '').replace(/[০-৯]/g, (d) => '০১২৩৪৫৬৭৮৯'.indexOf(d));
  const civilOnly = (n) => {
    const text = `${n.title || ''} ${n.file || ''}`;
    return /civil|সিভিল/i.test(text) && !/leather|textile|medical|dental|nursing|software|masters|phd|recruitment|tender|vacanc/i.test(text);
  };
  const yearOf = (title) => { const m = banglaDigits(title).match(/(\d{1,2})[^\d]{0,5}(?:বর্ষ|year)/i); return m ? +m[1] : null; };
  const published = (value) => value ? new Date(String(value).slice(0, 10)) : null;
  const stateOf = (n) => {
    const d = published(n.published); if (!d || Number.isNaN(d)) return 'past';
    const days = Math.floor((Date.now() - d.getTime()) / 86400000);
    return days <= 30 ? 'new' : 'past';
  };
  const normalise = (item) => ({
    id: item.id || item.notice_id || item.title,
    title: String(item.title || item.notice_title || 'Untitled notice').replace(/\s+/g, ' ').trim(),
    file: item.file || item.notice_file || '',
    published: item.published || item.create_at || '',
    year: item.year || yearOf(item.title || item.notice_title || ''),
    source: 'api'
  });
  const displayDate = (value) => {
    const d = published(value);
    return d && !Number.isNaN(d) ? d.toLocaleDateString('en-GB', { day:'2-digit', month:'short', year:'numeric' }) : 'Date unavailable';
  };
  const fileUrl = (n) => n.file ? `${base}${n.file}` : `https://eco.du.ac.bd/notice-details?id=${encodeURIComponent(n.id || '')}`;

  function render() {
    const status = byId('civilNoticeStatus').value;
    const year = byId('civilNoticeYear').value;
    const source = byId('civilNoticeSource').value;
    let items = notices.map((n) => ({ ...n, state: stateOf(n) }));
    items = items.filter((n) => (status === 'all' || n.state === status) && (year === 'all' || String(n.year) === year) && (source === 'all' || n.source === source));
    items.sort((a, b) => new Date(b.published || 0) - new Date(a.published || 0));
    if (!items.length) { list.innerHTML = '<div class="notice-empty"><i class="fas fa-calendar-xmark"></i><p>No Civil notices match these filters.</p></div>'; return; }
    list.innerHTML = items.map((n) => `<article class="civil-notice is-${safe(n.state)}">
      <span class="notice-state">${safe(n.state === 'new' ? 'new notice' : n.state)}</span>
      <div class="notice-main"><div class="notice-title"><a href="${safe(fileUrl(n))}" target="_blank" rel="noopener" style="color:inherit;text-decoration:none;">${safe(n.title)}</a></div>
      <div class="notice-meta">${n.year ? `<span class="notice-chip">Year ${safe(n.year)}</span>` : ''}<span class="notice-chip">DU feed</span></div></div>
      <div class="notice-date">${safe(displayDate(n.published))}<br><a href="${safe(fileUrl(n))}" target="_blank" rel="noopener" style="color:inherit;">Open PDF</a></div>
    </article>`).join('');
  }
  function loadCache() { try { notices = JSON.parse(localStorage.getItem(cacheKey) || '[]').map(normalise).filter(civilOnly); } catch (_) { notices = []; } }
  async function refresh() {
    try {
      const response = await fetch(proxy, { cache:'no-store' });
      if (!response.ok) throw new Error('feed unavailable');
      const data = await response.json();
      const items = Array.isArray(data.items) ? data.items : (Array.isArray(data.data) ? data.data : []);
      if (items.length) { notices = items.map(normalise).filter(civilOnly); localStorage.setItem(cacheKey, JSON.stringify(notices)); render(); }
    } catch (_) { render(); }
  }
  ['civilNoticeStatus','civilNoticeYear','civilNoticeSource'].forEach((id) => byId(id).addEventListener('change', render));
  byId('civilNoticeAlert').addEventListener('click', () => {
    if (!('Notification' in window)) return;
    Notification.requestPermission();
  });
  loadCache(); render(); refresh();
  setInterval(refresh, 5 * 60 * 1000);
})();
