/* ══════════════════════════════════════════════════════════════
   SHARED ADMIN SESSION
   One owner password, checked on the server (Google Apps Script),
   shared by Civil, Research and the Academy Admin Panel.
   Log in once in a tab and every page in that tab recognises you.
   ══════════════════════════════════════════════════════════════ */
const SITE_GAS_URL = 'https://script.google.com/macros/s/AKfycbyl1RaM9sL_kHY8_ZBGHKmPnvAbi8PFWw0f4yKezlGiDHQKouaIkdZx8poSrE4jy3jw/exec';
const SITE_ADMIN_TOKEN_KEY  = 'shaikh_admin_token_v1';
const SITE_ADMIN_EXPIRY_KEY = 'shaikh_admin_expiry_v1';

function siteIsAdmin() {
  const token  = sessionStorage.getItem(SITE_ADMIN_TOKEN_KEY);
  const expiry = sessionStorage.getItem(SITE_ADMIN_EXPIRY_KEY);
  return !!(token && expiry && Date.now() < parseInt(expiry, 10));
}

/* Returns { ok:true } or { ok:false, message } — never throws */
async function siteAdminLogin(password) {
  try {
    const res = await fetch(SITE_GAS_URL, {
      method: 'POST',
      body: JSON.stringify({ action: 'adminLogin', password }),
      headers: { 'Content-Type': 'text/plain' }
    });
    const data = await res.json();
    if (data.status === 'success' && data.token) {
      // Keep the bearer token only for the current tab session.  A static
      // site cannot protect a token persisted in localStorage from a future
      // script injection, so closing the browser tab now ends this session.
      sessionStorage.setItem(SITE_ADMIN_TOKEN_KEY, data.token);
      sessionStorage.setItem(SITE_ADMIN_EXPIRY_KEY, String(data.expiry));
      return { ok: true };
    }
    return { ok: false, message: data.message || 'Incorrect password.' };
  } catch (e) {
    return { ok: false, message: 'Could not reach the server.' };
  }
}

function siteAdminLogout() {
  try {
    sessionStorage.removeItem(SITE_ADMIN_TOKEN_KEY);
    sessionStorage.removeItem(SITE_ADMIN_EXPIRY_KEY);
    ['site_gh_token','shaikh_gh_token_v1','shaikh_ctrl_token_v1','shaikh_ctrl_expiry_v1'].forEach(k => sessionStorage.removeItem(k));
  } catch (e) {}
}

// One-time cleanup of earlier persistent admin sessions.  This deliberately
// does not migrate them: a fresh sign-in is safer than keeping a bearer token
// available after a browser restart.
try {
  [SITE_ADMIN_TOKEN_KEY, SITE_ADMIN_EXPIRY_KEY, 'site_gh_token', 'gas_admin_token',
    'shaikh_ctrl_token_v1', 'shaikh_ctrl_expiry_v1'].forEach((key) => localStorage.removeItem(key));
} catch (e) {}


/* ══════════════════════════════════════════════════════════════
   FOOTER LOCK  (Civil, 3D, Notice, Research)
   - logged out : lock icon -> admin login, and after login the admin is
                  sent BACK to the page they came from
   - logged in  : shows "Admin ✓"; the same unlocked lock logs out
   ══════════════════════════════════════════════════════════════ */
const SITE_RETURN_PAGES = ['index.html', 'civil.html', 'modeling.html', 'notice.html', 'research.html', 'academy.html', 'teacher_panel.html'];

// Only local, known destinations may be used after login.
function siteSafeReturn(value) {
  if (!value) return null;
  if (value === 'academy') return 'academy.html';
  const name = value.split(/[?#]/)[0];
  if (![...SITE_RETURN_PAGES, 'student_portal.html', 'exam_controller.html'].includes(name)) return null;
  const route = new URL(value, location.origin);
  const params = new URLSearchParams();
  const allowed = { 'civil.html':['semester','folder','resource'], 'modeling.html':['work'], 'research.html':['folder'] };
  for (const key of allowed[name] || []) {
    if (route.searchParams.has(key)) params.set(key, route.searchParams.get(key));
  }
  return name + (params.size ? '?' + params : '') + (/^#[a-z0-9_-]+$/i.test(route.hash) ? route.hash : '');
}

function siteAdminFooterInit() {
  const link = document.querySelector('.footer-admin-link');
  if (!link || link.dataset.ready) return;
  link.dataset.ready = '1';

  if (!siteIsAdmin()) {
    const syncReturn = () => {
      const here = siteSafeReturn((location.pathname.split('/').pop() || 'index.html') + location.search + location.hash);
      link.href = 'admin_panel.html?from=' + encodeURIComponent(here || 'index.html') + '&login=1';
    };
    syncReturn();
    link.addEventListener('click', syncReturn);
    link.addEventListener('contextmenu', syncReturn);
    window.addEventListener('hashchange', syncReturn);
    window.addEventListener('popstate', syncReturn);
    link.title = 'Admin login';
    return;
  }

  // Keep the footer deliberately simple across the entire site: there is no
  // Academy-panel shortcut here. The same lock is the single session control:
  // locked opens the admin login; unlocked logs the admin out.
  link.href = '#admin-logout';
  link.title = 'Log out of admin';
  link.setAttribute('aria-label', 'Log out of admin');
  const icon = link.querySelector('i');
  if (icon) icon.className = 'fas fa-lock-open';
  link.addEventListener('click', event => {
    event.preventDefault();
    siteAdminLogout();
    location.reload();
  });

  const group = document.createElement('span');
  group.className = 'footer-admin-group';
  link.parentNode.insertBefore(group, link);
  const state = document.createElement('span');
  state.className = 'footer-admin-state';
  state.textContent = 'Admin ✓';
  group.appendChild(state);
  group.appendChild(link);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', siteAdminFooterInit);
else siteAdminFooterInit();
