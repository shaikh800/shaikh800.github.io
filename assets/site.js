/* ── SHARED FEEDBACK UI ─────────────────────────────────────── */
/* Kept here so the public site never falls back to browser-native dialogs. */
(() => {
  const ensure = () => {
    if (document.getElementById('site-dialog-overlay')) return;
    const style = document.createElement('style');
    style.textContent = `
      #site-notice{position:fixed;z-index:10020;left:50%;bottom:26px;transform:translate(-50%,18px);opacity:0;pointer-events:none;max-width:min(92vw,520px);padding:13px 18px;border-radius:14px;background:#1c1a16;color:#fff;font:600 14px/1.4 Inter,system-ui,sans-serif;box-shadow:0 16px 40px rgba(23,20,14,.24);transition:.2s ease;text-align:center}#site-notice.show{opacity:1;transform:translate(-50%,0)}#site-notice.error{background:#9f2e29}
      #site-dialog-overlay{position:fixed;inset:0;z-index:10021;display:none;align-items:center;justify-content:center;padding:20px;background:rgba(22,20,16,.45)}#site-dialog-overlay.open{display:flex}.site-dialog{width:min(100%,430px);padding:24px;border:1px solid #e1ddd4;border-radius:20px;background:#fffdf9;box-shadow:0 24px 70px rgba(20,18,14,.28);font-family:Inter,system-ui,sans-serif}.site-dialog h2{margin:0 0 8px;font-size:20px;color:#1b1915}.site-dialog p{margin:0;color:#716c63;line-height:1.55}.site-dialog input{box-sizing:border-box;width:100%;margin-top:18px;padding:12px 13px;border:1px solid #d8d2c8;border-radius:10px;background:#fff;font:inherit;color:#1b1915}.site-dialog-actions{display:flex;justify-content:flex-end;gap:10px;margin-top:22px}.site-dialog-btn{border:1px solid #d8d2c8;border-radius:10px;padding:10px 15px;background:#fffdf9;color:#403c35;font:700 14px Inter,system-ui,sans-serif;cursor:pointer}.site-dialog-btn.primary{border-color:#1c1a16;background:#1c1a16;color:#fff}.site-dialog-btn.danger{border-color:#a93e36;background:#a93e36;color:#fff}@media(max-width:480px){.site-dialog{padding:20px;border-radius:16px}.site-dialog-actions{flex-direction:column-reverse}.site-dialog-btn{width:100%}}
    `;
    document.head.appendChild(style);
    document.body.insertAdjacentHTML('beforeend', '<div id="site-notice" role="status" aria-live="polite"></div><div id="site-dialog-overlay" aria-hidden="true"><section class="site-dialog" role="dialog" aria-modal="true" aria-labelledby="site-dialog-title"><h2 id="site-dialog-title"></h2><p id="site-dialog-message"></p><input id="site-dialog-input" type="text"><div class="site-dialog-actions"><button type="button" class="site-dialog-btn" data-site-dialog="cancel">Cancel</button><button type="button" class="site-dialog-btn primary" data-site-dialog="confirm">Continue</button></div></section></div>');
  };
  let noticeTimer;
  window.siteNotify = (message, type = 'info') => {
    ensure();
    const notice = document.getElementById('site-notice');
    notice.textContent = message;
    notice.className = `show ${type === 'error' ? 'error' : ''}`;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { notice.className = ''; }, 4200);
  };
  const ask = ({ title = 'Please confirm', message = '', value, placeholder = '', confirmLabel = 'Continue', danger = false } = {}) => new Promise((resolve) => {
    ensure();
    const overlay = document.getElementById('site-dialog-overlay');
    const titleEl = document.getElementById('site-dialog-title');
    const messageEl = document.getElementById('site-dialog-message');
    const input = document.getElementById('site-dialog-input');
    const confirm = overlay.querySelector('[data-site-dialog="confirm"]');
    const returnFocus = document.activeElement;
    const finish = (result) => {
      overlay.classList.remove('open'); overlay.setAttribute('aria-hidden', 'true');
      document.removeEventListener('keydown', onKey);
      if (returnFocus && typeof returnFocus.focus === 'function') returnFocus.focus();
      resolve(result);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') finish(value === undefined ? false : null);
      if (event.key === 'Enter' && event.target === input) { event.preventDefault(); finish(input.value); }
      if (event.key === 'Tab') {
        const focusable = Array.from(overlay.querySelectorAll('button, input:not([hidden])'));
        const first = focusable[0], last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    titleEl.textContent = title;
    messageEl.textContent = message;
    input.hidden = value === undefined;
    input.value = value ?? '';
    input.placeholder = placeholder;
    confirm.textContent = confirmLabel;
    confirm.className = `site-dialog-btn ${danger ? 'danger' : 'primary'}`;
    overlay.classList.add('open'); overlay.setAttribute('aria-hidden', 'false');
    overlay.onclick = (event) => { if (event.target === overlay || event.target.closest('[data-site-dialog="cancel"]')) finish(value === undefined ? false : null); if (event.target.closest('[data-site-dialog="confirm"]')) finish(value === undefined ? true : input.value); };
    document.addEventListener('keydown', onKey);
    setTimeout(() => (value === undefined ? confirm : input).focus(), 0);
  });
  window.siteConfirm = (options) => ask(options);
  window.sitePrompt = (options) => ask(options);
})();

/* Make existing visual labels programmatically associated with their controls.
   The site uses many compact .field blocks; this keeps their current markup
   and styling while giving keyboard and screen-reader users a real label. */
(() => {
  let fieldNumber = 0;
  document.querySelectorAll('.field').forEach((field) => {
    const label = field.querySelector('label');
    const control = field.querySelector('input, select, textarea');
    if (!label || !control) return;
    if (!control.id) control.id = `site-field-${++fieldNumber}`;
    if (!label.htmlFor) label.htmlFor = control.id;
  });
})();

/* ── NAV TOGGLE (mobile slide-in sidebar) ─────────────────── */
const navToggle = document.querySelector(".nav-toggle");
const siteNav   = document.querySelector(".site-nav");
const mobileNavQuery = window.matchMedia("(max-width: 900px)");
let navScrim = document.querySelector(".nav-scrim");
if (siteNav && !navScrim) {
  navScrim = document.createElement('div');
  navScrim.className = 'nav-scrim';
  siteNav.after(navScrim);
}
function syncNavFocus() {
  if (!siteNav) return;
  siteNav.inert = mobileNavQuery.matches && !siteNav.classList.contains('is-open');
  siteNav.querySelectorAll('.nav-sub').forEach(sub => {
    sub.inert = !sub.closest('.nav-group').classList.contains('is-open');
  });
}

function setNavOpen(isOpen) {
  siteNav.classList.toggle("is-open", isOpen);
  if (navScrim) navScrim.classList.toggle("is-open", isOpen);
  document.body.classList.toggle("nav-open", isOpen);
  navToggle.setAttribute("aria-expanded", String(isOpen));
  navToggle.setAttribute("aria-label", isOpen ? "Close navigation" : "Open navigation");
  syncNavFocus();
  if (isOpen) {
    const firstTarget = siteNav.querySelector('a, button');
    if (firstTarget) requestAnimationFrame(() => firstTarget.focus());
  } else {
    if (mobileNavQuery.matches) navToggle.focus({preventScroll:true});
  }
}

if (navToggle && siteNav) {
  navToggle.addEventListener("click", () => {
    setNavOpen(!siteNav.classList.contains("is-open"));
  });
  if (navScrim) navScrim.addEventListener("click", () => setNavOpen(false));
  document.addEventListener("click", (e) => {
    if (!siteNav.classList.contains("is-open")) return;
    if (siteNav.contains(e.target) || navToggle.contains(e.target)) return;
    setNavOpen(false);
  });
  siteNav.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab' || !mobileNavQuery.matches || !siteNav.classList.contains('is-open')) return;
    const focusable = Array.from(siteNav.querySelectorAll('a, button:not([disabled])'))
      .filter((el) => !el.hidden && !el.closest('[inert]') && el.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  });
  document.querySelectorAll(".site-nav a").forEach((link) => {
    // A group's own label (Civil / 3D / Academy / Research) only toggles its
    // dropdown — it's handled by the NAV ACCORDION block below. If this loop
    // also closed the drawer on that same click, the whole sidebar would
    // vanish the instant someone tapped a group label (the dropdown opens
    // internally for a frame, then the drawer closes over it) — so it's
    // excluded here and only real navigation links close the drawer.
    if (link.closest(".nav-group-head")) return;
    link.addEventListener("click", () => {
      if (mobileNavQuery.matches) setNavOpen(false);
      else document.querySelectorAll('.nav-group.is-open').forEach(closeNavGroup);
    });
  });
}

/* ── NAV ACCORDION / DROPDOWN (Civil / 3D / Academy / Research sub-menus) ──
   A group's own label (Civil, 3D, Academy, Research) only opens its
   sub-menu — it never jumps straight into the first sub-item. Picking
   where to go is always a second, deliberate tap on one of the sub-links
   On mobile this expands inline inside the slide-in drawer; on desktop
   (>=901px) theme.css turns the same .nav-sub markup into a floating
   dropdown panel instead — same markup, same JS, different CSS
   presentation per breakpoint. */
function closeNavGroup(group) {
  group.classList.remove("is-open");
  syncNavFocus();
  const caret = group.querySelector(".nav-caret");
  if (caret) caret.setAttribute("aria-expanded", "false");
}
function toggleNavGroup(group) {
  if (!group) return;
  const willOpen = !group.classList.contains("is-open");
  // Only one dropdown/accordion open at a time -- opening a new one closes
  // any sibling that was already open.
  document.querySelectorAll(".nav-group.is-open").forEach((g) => {
    if (g !== group) closeNavGroup(g);
  });
  group.classList.toggle("is-open", willOpen);
  syncNavFocus();
  const caret = group.querySelector(".nav-caret");
  if (caret) caret.setAttribute("aria-expanded", String(willOpen));
}
document.querySelectorAll(".nav-caret").forEach((btn) => {
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    toggleNavGroup(btn.closest(".nav-group"));
  });
});
document.querySelectorAll(".nav-group-head > .nav-link").forEach((link) => {
  link.addEventListener("click", (e) => {
    e.preventDefault();
    toggleNavGroup(link.closest(".nav-group"));
  });
});

// Clicking anywhere outside an open group (its label, caret or dropdown)
// closes it -- desktop only: that's the floating-dropdown presentation,
// which has no scrim behind it the way the mobile drawer has. Inside the
// mobile drawer this same rule would be wrong -- e.g. tapping the hamburger
// to OPEN the drawer is itself a click "outside" any nav-group, which would
// instantly collapse the current page's pre-expanded accordion before the
// drawer even finished opening. Mobile already closes everything together
// via the drawer's own scrim/outside-click handling above.
document.addEventListener("click", (e) => {
  if (mobileNavQuery.matches) return;
  document.querySelectorAll(".nav-group.is-open").forEach((g) => {
    if (!g.contains(e.target)) closeNavGroup(g);
  });
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (siteNav?.classList.contains('is-open')) setNavOpen(false);
    document.querySelectorAll(".nav-group.is-open").forEach(closeNavGroup);
  }
});

/* ── HASH-TO-SECTION FOCUS ─────────────────────────────────
   Hub pages (civil/modeling/academy) list several independent
   topics in their nav dropdown, each a hash link to one of the
   page's own <section data-focus-section id="..."> children.
   Opening one of those links should show ONLY that topic -- not
   the page's hero or its other sections, sitting above/below it
   to scroll past. So: a matching hash hides every sibling section
   and shows just the target.
   With no hash (a bare visit, or a hash this page didn't opt in),
   every section shows by default EXCEPT one explicitly marked
   data-focus-default="hidden" -- e.g. Civil's own "Academic Tools"
   section, kept out of the way so it never sits stacked on top of
   "Semester Resources" on a plain civil.html visit. A page that
   marks nothing this way keeps the old "show everything" fallback
   unchanged.
   Only sections explicitly marked data-focus-section take part,
   so this never touches research.html -- its hash values name
   internal tabs, not top-level sections, and it already runs its
   own show-one-panel-at-a-time logic. ─────────────────────────── */
(function () {
  const sections = Array.from(document.querySelectorAll("main.page > section[data-focus-section]"));
  if (sections.length < 2) return;

  function focusHashSection() {
    const hash = (window.location.hash || "").slice(1);
    const target = hash && sections.find((sec) => sec.id === hash);
    if (target) {
      sections.forEach((sec) => { sec.hidden = sec !== target; });
      target.scrollIntoView({ block: "start" });
    } else {
      sections.forEach((sec) => {
        sec.hidden = sec.getAttribute("data-focus-default") === "hidden";
      });
    }
  }

  window.addEventListener("hashchange", focusHashSection);
  focusHashSection();
})();


mobileNavQuery.addEventListener('change', () => {
  if (siteNav && navToggle) setNavOpen(false);
  document.querySelectorAll('.nav-group.is-open').forEach(closeNavGroup);
  if (mobileNavQuery.matches && activeTopLink) markActiveNav(activeTopLink);
  syncNavFocus();
});

/* ── ACTIVE NAV LINK ─────────────────────────────────────── */
const pagePath = window.location.pathname.split("/").pop() || "index.html";
const topNavLinks = Array.from(document.querySelectorAll(".site-nav a[data-page]"));
const contextualNavGroups = {
  "notice.html": "civil.html",
  "teacher_panel.html": "academy.html",
  "student_portal.html": "academy.html",
  "admin_panel.html": "academy.html"
};
function markActiveNav(link) {
  if (!link) return;
  link.classList.add("is-active");
  link.setAttribute("aria-current", "page");
  const group = link.closest(".nav-group");
  group?.classList.add("has-active-link");
  // Pre-expand the current page's group so it reads as "you are here"
  // the moment the mobile drawer opens. Desktop keeps the dropdown closed,
  // because the selected navigation box already identifies the section.
  if (group && mobileNavQuery.matches) {
    group.classList.add("is-open");
    const caret = group.querySelector(".nav-caret");
    if (caret) caret.setAttribute("aria-expanded", "true");
  }
}
let activeTopLink = topNavLinks.find((link) => link.getAttribute("data-page") === pagePath);
if (!activeTopLink) {
  // A sub-page such as Notice Board belongs to the group that links to it
  // from its dropdown. Highlight that group's label instead of leaving the
  // header with no active section.
  const parentSubLink = Array.from(document.querySelectorAll(".site-nav .nav-sub a"))
    .find((link) => (link.getAttribute("href") || "").split("#")[0] === pagePath);
  activeTopLink = parentSubLink?.closest(".nav-group")?.querySelector(".nav-group-head .nav-link") || null;
}
if (!activeTopLink && contextualNavGroups[pagePath]) {
  activeTopLink = topNavLinks.find((link) => link.getAttribute("data-page") === contextualNavGroups[pagePath]);
}
markActiveNav(activeTopLink);
syncNavFocus();

/* ── ACTIVE NAV SUB-LINK (matches the current page + hash) ──
   Hash links swap sections without reloading the page, so this must run on
   every hash change as well as on the first paint. Otherwise the item that
   was selected first (for example, Exam Tools) stays highlighted after the
   visitor moves to Access & Management. */
function syncActiveNavSubLink() {
  const hash = window.location.hash;
  document.querySelectorAll(".nav-sub a").forEach((link) => {
    link.classList.remove("is-active");
    link.removeAttribute("aria-current");
    const href = link.getAttribute("href") || "";
    const [hrefPage, hrefHash] = href.split("#");
    const linkPage = hrefPage || pagePath;
    if ((hash && linkPage === pagePath && hrefHash && hash === "#" + hrefHash) ||
        (pagePath === 'notice.html' && href === 'civil.html#notices') ||
        (linkPage.split('?')[0] === pagePath && !hrefHash && !link.dataset.page)) {
      link.classList.add("is-active");
      link.setAttribute("aria-current", "location");
    }
  });
}
window.addEventListener("hashchange", syncActiveNavSubLink);
syncActiveNavSubLink();


/* ── SCROLL REVEAL ───────────────────────────────────────── */
const observer = new IntersectionObserver(
  (entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        entry.target.classList.add("is-visible");
        observer.unobserve(entry.target);
      }
    });
  },
  { threshold: 0.12 }
);

document.querySelectorAll(".reveal, .reveal-grid").forEach((el) => {
  observer.observe(el);
});


/* ── SHARED DRIVE FOLDER PICKER ─────────────────────────────────────
   Used by Civil / 3D / Research's "upload to Drive" flows so a signed-in
   uploader can browse their own Drive (via their own OAuth token) and
   either walk into an existing folder or create a new one, instead of
   blindly typing a path and hoping it matches what's already there.
   Self-contained: injects its own modal + styles once, namespaced
   (drv-pk-*) so it never collides with a page's own CSS. Usage:
     DrivePicker.open({ token, rootId, rootLabel, onChoose(path, folderId) })
   onChoose receives both a '/'-joined display path (e.g. "CE 501 / Books")
   AND the real Drive id of the folder the user landed on. Callers that just
   want a human-readable path (e.g. to show in a text field) can use the
   first argument; callers that want to upload directly into the exact
   folder the user picked -- including a folder that already existed,
   like a top-level "Research Papers" folder -- should upload straight
   into folderId instead of re-resolving the path by name, which would
   otherwise re-create it nested under whatever app-specific root the
   caller normally defaults to. ─────── */
const DrivePicker = (function () {
  let overlay = null;
  let state = null; // { token, stack: [{id,name}], onChoose }

  function esc(s) { return String(s).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m])); }

  function ensureUI() {
    if (overlay) return;
    const style = document.createElement("style");
    style.textContent = `
.drv-pk-overlay{position:fixed;inset:0;background:rgba(15,23,42,0.55);backdrop-filter:blur(3px);display:none;align-items:center;justify-content:center;z-index:9999;padding:16px;}
.drv-pk-overlay.open{display:flex;}
.drv-pk-box{background:#fff;border-radius:16px;width:100%;max-width:480px;max-height:82vh;display:flex;flex-direction:column;box-shadow:0 20px 60px rgba(0,0,0,0.3);font-family:inherit;}
.drv-pk-head{padding:16px 20px;border-bottom:1px solid #e5e7eb;display:flex;align-items:center;justify-content:space-between;gap:10px;}
.drv-pk-head h3{margin:0;font-size:15px;font-weight:700;color:#0f172a;}
.drv-pk-close{width:28px;height:28px;border-radius:8px;border:1px solid #e5e7eb;background:none;cursor:pointer;color:#64748b;flex:none;}
.drv-pk-close:hover{background:#f8fafc;}
.drv-pk-crumb{padding:10px 20px;font-size:12.5px;color:#64748b;border-bottom:1px solid #f1f5f9;display:flex;flex-wrap:wrap;gap:5px;align-items:center;}
.drv-pk-crumb a{color:#2563eb;cursor:pointer;text-decoration:none;}
.drv-pk-crumb a:hover{text-decoration:underline;}
.drv-pk-crumb span{color:#0f172a;font-weight:600;}
.drv-pk-list{flex:1;overflow-y:auto;padding:8px;min-height:160px;}
.drv-pk-row{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:10px;cursor:pointer;font-size:13.5px;color:#334155;}
.drv-pk-row:hover{background:#f8fafc;}
.drv-pk-row i{color:#f5b942;width:16px;}
.drv-pk-empty,.drv-pk-loading{text-align:center;color:#94a3b8;font-size:13px;padding:34px 16px;line-height:1.5;}
.drv-pk-new{display:flex;gap:8px;padding:12px 20px;border-top:1px solid #f1f5f9;}
.drv-pk-new input{flex:1;padding:9px 12px;border:1px solid #e5e7eb;border-radius:8px;font-size:13px;min-width:0;}
.drv-pk-new button{padding:9px 14px;border-radius:8px;border:none;background:#f1f5f9;color:#334155;font-size:13px;font-weight:600;cursor:pointer;white-space:nowrap;}
.drv-pk-new button:hover{background:#e2e8f0;}
.drv-pk-foot{padding:14px 20px;border-top:1px solid #e5e7eb;display:flex;justify-content:space-between;align-items:center;gap:10px;}
.drv-pk-here{font-size:12px;color:#64748b;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.drv-pk-foot button.primary{padding:10px 18px;border-radius:9px;border:none;background:#2563eb;color:#fff;font-weight:700;font-size:13.5px;cursor:pointer;flex:none;}
.drv-pk-foot button.primary:hover{background:#1d4ed8;}
`;
    document.head.appendChild(style);

    overlay = document.createElement("div");
    overlay.className = "drv-pk-overlay";
    overlay.innerHTML = `
<div class="drv-pk-box">
  <div class="drv-pk-head"><h3><i class="fab fa-google-drive" style="color:#0f9d58;"></i> Choose a folder</h3><button type="button" class="drv-pk-close"><i class="fas fa-xmark"></i></button></div>
  <div class="drv-pk-crumb" id="drvPkCrumb"></div>
  <div class="drv-pk-list" id="drvPkList"></div>
  <div class="drv-pk-new"><input id="drvPkNewName" placeholder="New folder name…"><button type="button" id="drvPkNewBtn"><i class="fas fa-folder-plus"></i> Create</button></div>
  <div class="drv-pk-foot"><span class="drv-pk-here" id="drvPkHere"></span><button type="button" class="primary" id="drvPkChooseBtn"><i class="fas fa-check"></i> Use this folder</button></div>
</div>`;
    document.body.appendChild(overlay);
    overlay.querySelector(".drv-pk-close").addEventListener("click", close);
    overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
    document.getElementById("drvPkChooseBtn").addEventListener("click", () => {
      if (!state) return;
      const path = state.stack.map((s) => s.name).join("/");
      const folderId = state.stack[state.stack.length - 1].id;
      const cb = state.onChoose;
      close();
      // Pass the REAL folder's id along with the display path, so callers can
      // upload straight into the exact folder the user picked (e.g. an existing
      // top-level "Research Papers" folder) instead of re-creating it by name
      // nested under some app-specific wrapper folder.
      if (cb) cb(path, folderId);
    });
    document.getElementById("drvPkNewBtn").addEventListener("click", createFolder);
    document.getElementById("drvPkNewName").addEventListener("keydown", (e) => { if (e.key === "Enter") createFolder(); });
  }

  function renderCrumb() {
    const el = document.getElementById("drvPkCrumb");
    el.innerHTML = state.stack.map((f, i) => {
      const last = i === state.stack.length - 1;
      return (i > 0 ? '<i class="fas fa-chevron-right" style="font-size:9px;"></i> ' : "") +
        (last ? `<span>${esc(f.name)}</span>` : `<a data-i="${i}">${esc(f.name)}</a>`);
    }).join(" ");
    el.querySelectorAll("a[data-i]").forEach((a) => a.addEventListener("click", () => {
      state.stack = state.stack.slice(0, parseInt(a.dataset.i, 10) + 1);
      load();
    }));
    document.getElementById("drvPkHere").textContent = "Uploading to: " + state.stack.map((s) => s.name).join(" / ");
  }

  async function load() {
    renderCrumb();
    const list = document.getElementById("drvPkList");
    list.innerHTML = '<div class="drv-pk-loading"><i class="fas fa-circle-notch fa-spin"></i> Loading folders…</div>';
    const cur = state.stack[state.stack.length - 1];
    try {
      const q = encodeURIComponent(`'${cur.id}' in parents and trashed=false and mimeType='application/vnd.google-apps.folder'`);
      const res = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&orderBy=name&pageSize=200`, {
        headers: { Authorization: "Bearer " + state.token },
      });
      const data = await res.json();
      if (data.error) throw new Error(data.error.message || "drive-error");
      const folders = data.files || [];
      if (!folders.length) {
        list.innerHTML = '<div class="drv-pk-empty">No subfolders here yet — create one below, or just use this folder as-is.</div>';
        return;
      }
      list.innerHTML = folders.map((f) => `<div class="drv-pk-row" data-id="${esc(f.id)}" data-name="${esc(f.name)}"><i class="fas fa-folder"></i> ${esc(f.name)}</div>`).join("");
      list.querySelectorAll(".drv-pk-row").forEach((row) => row.addEventListener("click", () => {
        state.stack.push({ id: row.dataset.id, name: row.dataset.name });
        load();
      }));
    } catch (e) {
      list.innerHTML = `<div class="drv-pk-empty">Couldn't load folders — ${esc(e.message || "check your connection")}.</div>`;
    }
  }

  async function createFolder() {
    const input = document.getElementById("drvPkNewName");
    const name = input.value.trim();
    if (!name || !state) return;
    const btn = document.getElementById("drvPkNewBtn");
    btn.disabled = true;
    try {
      const cur = state.stack[state.stack.length - 1];
      const res = await fetch("https://www.googleapis.com/drive/v3/files?fields=id,name", {
        method: "POST",
        headers: { Authorization: "Bearer " + state.token, "Content-Type": "application/json" },
        body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder", parents: [cur.id] }),
      });
      const folder = await res.json();
      if (!folder.id) throw new Error((folder.error && folder.error.message) || "Could not create the folder.");
      input.value = "";
      state.stack.push({ id: folder.id, name: folder.name });
      load();
    } catch (e) {
      window.siteNotify(e.message || "Could not create the folder.", 'error');
    } finally {
      btn.disabled = false;
    }
  }

  function open({ token, rootId, rootLabel, onChoose }) {
    if (!token || !rootId) { window.siteNotify("Sign in with Google first.", 'error'); return; }
    ensureUI();
    state = { token, stack: [{ id: rootId, name: rootLabel || "Drive" }], onChoose };
    overlay.classList.add("open");
    document.body.style.overflow = "hidden";
    load();
  }
  function close() {
    if (overlay) overlay.classList.remove("open");
    document.body.style.overflow = "";
    state = null;
  }

  return { open, close };
})();

/* ── SERVICE WORKER: faster repeat visits on slow mobile data (see sw.js) ── */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  });
}

// Keep closed overlays out of keyboard navigation even during opacity transitions.
document.querySelectorAll('#modal-work, #modal-img, #modal-project, #modal-resource, #modal-edit, #modal-image, #modal-confirm, #pdf-fullscreen').forEach(overlay => {
  const sync = () => { overlay.inert = !overlay.classList.contains('open'); };
  sync();
  new MutationObserver(sync).observe(overlay, { attributes:true, attributeFilter:['class'] });
  overlay.querySelectorAll('button.modal-close').forEach(b => {
    if (!b.hasAttribute('aria-label')) b.setAttribute('aria-label', 'Close');
  });
});

// Show required-field errors in the same place on all content forms.
window.siteFieldError = (field, message) => {
  const errorId = field.id + '-error';
  let error = document.getElementById(errorId);
  if (!error) {
    error = document.createElement('div');
    error.id = errorId;
    error.className = 'field-error';
    error.setAttribute('role', 'alert');
    field.after(error);
    field.addEventListener('input', () => {
      field.setCustomValidity('');
      field.removeAttribute('aria-invalid');
      field.removeAttribute('aria-errormessage');
      error.textContent = '';
    });
  }
  field.setCustomValidity(message);
  field.setAttribute('aria-invalid', 'true');
  field.setAttribute('aria-errormessage', errorId);
  error.textContent = message;
  field.focus();
};
