// Hue account connection (Remote Hue API). With a connected Hue account,
// Taucho reaches the user's Hue Bridge through Hue's cloud, so Hue lights
// need no Taucho Bridge. The API answers oauth-start with the Hue sign-in
// URL; Hue sends the browser back to /brand-settings?hue_cloud=...
(function (global) {
  'use strict';

  // Starts the Hue sign-in: asks the API for the Hue URL and goes there.
  // Rejects with error.code 'not_configured' when the server has no Hue
  // app keys, 'failed' otherwise.
  async function startHueAccountConnect(options = {}) {
    const fetchFn = options.fetch || global.fetch.bind(global);
    const go = options.go || (url => { global.location.href = url; });
    let response;
    let payload = null;
    try {
      response = await fetchFn('/api/auth/brand/hue/oauth-start', { credentials: 'include' });
      payload = await response.json();
    } catch (cause) {
      payload = null;
    }
    if (!response || !response.ok || !payload || !payload.auth_url) {
      const error = new Error(payload?.error || 'Could not start the Hue sign-in');
      error.code = payload?.error_code === 'hue_cloud_not_configured' ? 'not_configured' : 'failed';
      error.status = response ? response.status : 0;
      throw error;
    }
    go(payload.auth_url);
    return payload.auth_url;
  }

  // Reads the result the API callback put in the URL: null when there is
  // none, else { connected, error } with error one of denied, expired,
  // not_configured, bridge, failed.
  function hueAccountResult(search) {
    const params = new URLSearchParams(search || '');
    const result = params.get('hue_cloud');
    if (!result) return null;
    if (result === 'connected') return { connected: true, error: '' };
    const known = ['denied', 'expired', 'not_configured', 'bridge', 'failed'];
    const error = params.get('hue_error');
    return { connected: false, error: known.includes(error) ? error : 'failed' };
  }

  global.startHueAccountConnect = startHueAccountConnect;
  global.hueAccountResult = hueAccountResult;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { startHueAccountConnect, hueAccountResult };
  }
})(typeof window !== 'undefined' ? window : globalThis);
