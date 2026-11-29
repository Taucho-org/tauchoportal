// Page-level waiting overlay for slow calls to brand services (Govee,
// SwitchBot, LIFX, ...). Loaded on every page by templates/layouts/base.html.
//
//   const result = await TauchoBusy.run(() => apiRequest(...), { key: 'loading.discover', brand: 'Govee' });
//
// The overlay appears only when a call takes longer than SHOW_DELAY_MS, so
// fast calls do not flash it. After SLOW_DELAY_MS it adds a "still waiting"
// line. Nested or parallel calls share one overlay; it hides when the last
// one settles.
(function () {
  'use strict';

  const SHOW_DELAY_MS = 300;
  const SLOW_DELAY_MS = 8000;

  const FALLBACKS = {
    'loading.default': 'Please wait…',
    'loading.brand': 'Waiting for {brand}…',
    'loading.discover': 'Getting your devices from {brand}…',
    'loading.import': 'Adding your device…',
    'loading.test': 'Sending a test command…',
    'loading.connect': 'Checking your {brand} account…',
    'loading.slow': 'The brand\'s service is taking a while. Please keep this page open.'
  };

  let active = 0;
  let showTimer = null;
  let slowTimer = null;
  let overlay = null;

  function text(key, vars) {
    const messages = window._i18nMsg || {};
    let value = messages[key] || FALLBACKS[key] || messages['loading.default'] || FALLBACKS['loading.default'];
    Object.entries(vars || {}).forEach(([name, replacement]) => {
      value = value.split(`{${name}}`).join(String(replacement ?? ''));
    });
    return value;
  }

  function ensureOverlay() {
    if (overlay) return overlay;
    overlay = document.createElement('div');
    overlay.id = 'tauchoBusyOverlay';
    overlay.className = 'busy-overlay';
    overlay.hidden = true;
    overlay.setAttribute('role', 'status');
    overlay.setAttribute('aria-live', 'polite');
    overlay.innerHTML = `
      <div class="busy-overlay-card">
        <div class="busy-overlay-stage" aria-hidden="true">
          <img class="busy-overlay-crab" src="/image/waiting_s.png" alt="" width="147" height="154">
          <div class="busy-overlay-sand"></div>
        </div>
        <p class="busy-overlay-message"></p>
        <div class="busy-overlay-dots" aria-hidden="true"><span></span><span></span><span></span></div>
        <p class="busy-overlay-slow" hidden></p>
      </div>`;
    document.body.appendChild(overlay);
    return overlay;
  }

  function setMessage(message) {
    ensureOverlay().querySelector('.busy-overlay-message').textContent = message;
  }

  function show(options) {
    const opts = typeof options === 'string' ? { message: options } : (options || {});
    const message = opts.message || text(opts.key || (opts.brand ? 'loading.brand' : 'loading.default'), { brand: opts.brand || '' });
    setMessage(message);
    active += 1;
    if (active > 1) return;

    const element = ensureOverlay();
    const slow = element.querySelector('.busy-overlay-slow');
    slow.hidden = true;
    slow.textContent = text('loading.slow');
    showTimer = setTimeout(() => {
      element.hidden = false;
      document.body.classList.add('busy-overlay-open');
    }, SHOW_DELAY_MS);
    slowTimer = setTimeout(() => { slow.hidden = false; }, SLOW_DELAY_MS);
  }

  function hide() {
    if (active === 0) return;
    active -= 1;
    if (active > 0) return;
    clearTimeout(showTimer);
    clearTimeout(slowTimer);
    if (overlay) overlay.hidden = true;
    document.body.classList.remove('busy-overlay-open');
  }

  async function run(task, options) {
    show(options);
    try {
      return await (typeof task === 'function' ? task() : task);
    } finally {
      hide();
    }
  }

  window.TauchoBusy = { show, hide, run, text };
})();
