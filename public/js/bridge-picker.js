// "Runs through" picker shown on LAN-only devices (devices page and
// My Taucho Bridges page). Markup: templates/partials/bridge-picker.html.
(function () {
  'use strict';

  function t(key, fallback) {
    const dict = window._i18nMsg || {};
    return dict['bridges.' + key] || fallback;
  }

  async function assignBridge(deviceId, bridgeId) {
    const r = await fetch(API_BASE + '/devices/bridge', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_id: deviceId, bridge_id: bridgeId || null })
    });
    if (!r.ok) {
      const error = new Error((await r.text()) || String(r.status));
      error.status = r.status;
      throw error;
    }
    return r.json();
  }

  document.addEventListener('change', async (event) => {
    const select = event.target;
    if (!(select instanceof HTMLSelectElement) || !select.hasAttribute('data-device-bridge-picker')) return;
    const previous = select.dataset.current || '';
    select.disabled = true;
    try {
      await assignBridge(select.dataset.deviceId, select.value);
      select.dataset.current = select.value;
      // Badges, Test button and bridge device counts depend on the assignment.
      window.location.reload();
    } catch (err) {
      select.value = previous;
      alert(t('assignFailed', 'Could not change the bridge: ') + err.message);
    } finally {
      select.disabled = false;
    }
  });

  // On the devices page "Buy one" opens the Taucho catalog in place instead of reloading.
  document.addEventListener('click', (event) => {
    const link = event.target.closest && event.target.closest('[data-buy-bridge]');
    if (!link) return;
    if (typeof window.showTauchoBridgeCard === 'function') {
      event.preventDefault();
      window.showTauchoBridgeCard();
    } else if (typeof window.openAddModalForBrand === 'function' && document.getElementById('deviceModal')) {
      event.preventDefault();
      window.openAddModalForBrand('taucho');
    }
  });
})();
