(function () {
  // Use catalog brands directly from backend
  const BRANDS = window._allBrands || [];
  const BRAND_LOOKUP = Object.fromEntries(BRANDS.map((brand) => [brand.id, brand]));
  const BRAND_ALIASES = {
    philipshue: 'hue',
    hue: 'hue',
    kasa: 'kasa',
    tplinkkasa: 'kasa',
    tplink: 'kasa',
    alexa: 'amazon-alexa',
    amazonalexa: 'amazon-alexa'
  };

  // Cache for setup guides (brand_id -> { steps, helpFields })
  const setupGuidesCache = new Map();
  // Track pending guide fetches to avoid duplicate requests
  const pendingGuideFetches = new Map();

  let activeApiKeyBrand = null;
  let activeLocalBrand = null;
  let activeUnicornBrand = null;
  let activeUnicornConnectController = null;
  let pendingDisconnectBrand = null;
  let setupWizardState = { brandId: null, currentStep: 0, credentials: {} };
  let setupWizardCredentialsSaved = false;

  function escapeHtml(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function normalizeBrandId(value) {
    if (!value) return '';
    const compact = String(value).trim().toLowerCase().replace(/[\s_]/g, '').replace(/-/g, '');
    return BRAND_ALIASES[compact] || String(value).trim().toLowerCase().replace(/_/g, '-').replace(/\s+/g, '-');
  }

  function getBrandMeta(brandId) {
    return BRAND_LOOKUP[normalizeBrandId(brandId)] || null;
  }

  function getConnectionAuthType(brandId, meta = getBrandMeta(brandId)) {
    const normalizedId = normalizeBrandId(brandId);
    const userBrand = (window._myBrands || []).find(
      brand => normalizeBrandId(brand.id) === normalizedId
    );
    const authType = userBrand?.auth_type || meta?.authentication_type || 'unknown';
    return authType === 'api-key' ? 'api_key' : authType;
  }

  function getBrandName(brandId) {
    const normalizedId = normalizeBrandId(brandId);
    for (const brand of BRANDS) {
      if (normalizeBrandId(brand.id) === normalizedId) {
        return brand.name || brand.id.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
      }
    }
    return brandId;
  }

  function showToast(message) {
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = message;
    document.body.appendChild(toast);
    setTimeout(() => toast.classList.add('toast-visible'), 10);
    setTimeout(() => {
      toast.classList.remove('toast-visible');
      setTimeout(() => toast.remove(), 300);
    }, 2800);
  }

  function setUnicornConnectError(message = '') {
    const errorElement = document.getElementById('unicornConnectError');
    errorElement.textContent = message;
    errorElement.hidden = !message;
  }

  function localizeUnicornConnectError(message, status) {
    const i18n = window._i18nMsg || {};
    const errorMessage = String(message || '').trim();
    const normalizedMessage = errorMessage.toLowerCase().replace(/[.!]+$/, '').replace(/\s+/g, ' ');

    if (status === 400) return i18n['brandSettings.sso.invalidRequest'] || 'Check the connection details and try again.';
    if (status === 401) return i18n['brandSettings.sso.sessionExpired'] || 'Please sign in again.';
    if (status === 422 || [
      'unicorn id or password was not accepted',
      'unicorn id or password not accepted',
      'invalid unicorn id or password'
    ].includes(normalizedMessage)) {
      return i18n['brandSettings.sso.invalidCredentials'] || 'Unicorn ID or password was not accepted.';
    }
    if (status === 500) return i18n['brandSettings.sso.connectionFailed'] || 'Could not save the Unicorn connection. Please try again.';
    if (status === 503) return i18n['brandSettings.sso.serviceUnavailable'] || 'The Unicorn login service is temporarily unavailable.';
    if (status == null || !errorMessage || /^HTTP \d+$/.test(errorMessage) || normalizedMessage === 'invalid response from server') {
      return i18n['brandSettings.sso.connectionFailed'] || 'Could not connect to Unicorn. Please try again.';
    }
    return errorMessage;
  }

  function openModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) {
      modal.style.display = 'block';
    }
  }

  function closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) {
      modal.style.display = 'none';
    }

    if (modalId === 'unicornConnectModal') {
      document.getElementById('unicornPassword').value = '';
      setUnicornConnectError();
      activeUnicornBrand = null;
      activeUnicornConnectController?.abort();
      activeUnicornConnectController = null;
    }
    
    // If setupWizardModal was closed and credentials were saved, reload page
    if (modalId === 'setupWizardModal' && setupWizardCredentialsSaved) {
      setupWizardCredentialsSaved = false; // Reset flag
      setTimeout(() => {
        window.location.reload();
      }, 800);
    }
  }

  // Calls that change or test a brand connection reach the brand's own
  // service, which can be slow, so they run under the page-level waiting
  // overlay (public/js/busy-overlay.js). GETs (setup guides) do not.
  function withBusyOverlay(task, options) {
    return window.TauchoBusy ? window.TauchoBusy.run(task, options) : task();
  }

  function brandFromPath(path) {
    const match = /^\/auth\/brand\/([^/]+)\//.exec(path);
    return match ? getBrandName(decodeURIComponent(match[1])) : '';
  }

  function apiRequest(method, path, body) {
    if (method === 'GET') return sendApiRequest(method, path, body);
    const brand = brandFromPath(path);
    return withBusyOverlay(() => sendApiRequest(method, path, body), {
      key: /\/connect$/.test(path) ? 'loading.connect' : 'loading.brand',
      brand
    });
  }

  async function sendApiRequest(method, path, body) {
    const options = {
      method,
      credentials: 'include',
      headers: {}
    };
    if (body !== undefined) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    const response = await fetch(`/api${path}`, options);
    const contentType = response.headers.get('content-type') || '';
    const payload = response.status === 204 ? null : contentType.includes('application/json')
      ? await response.json()
      : await response.text();

    if (!response.ok) {
      let error;
      if (payload && typeof payload === 'object') {
        error = new Error(payload.error || payload.validation?.error || payload.message || JSON.stringify(payload));
      } else {
        error = new Error(payload || `${response.status}`);
      }
      error.payload = payload;
      throw error;
    }
    return payload;
  }

  async function fetchSetupGuide(brandId) {
    const normalizedId = normalizeBrandId(brandId);
    
    // Check cache first
    if (setupGuidesCache.has(normalizedId)) {
      return setupGuidesCache.get(normalizedId);
    }

    // Check if we're already fetching this guide
    if (pendingGuideFetches.has(normalizedId)) {
      return pendingGuideFetches.get(normalizedId);
    }

    // Fetch from backend API
    const fetchPromise = (async () => {
      try {
        const lang = document.documentElement.lang || 'en';
        const result = await apiRequest('GET', `/brand/${encodeURIComponent(normalizedId)}/setup-guide?lang=${encodeURIComponent(lang)}`);
        
        // Store the full API response with new credential_fields structure
        const guide = {
          id: result.id,
          brand_id: result.brand_id,
          steps: (result.steps || []).map(step => ({
            order: step.order || 0,
            title: step.title || '',
            content: step.content || '',
            step_type: step.step_type || 'info',
            requires_credentials: step.requires_credentials || false,
            allow_credential_test: step.allow_credential_test || false,  // Deprecated, kept for compat
            allow_device_test: step.allow_device_test || false,  // NEW
            device_test_label: step.device_test_label || 'Test Connection',  // NEW
            device_test_help: step.device_test_help || '',  // NEW
            credential_fields: step.credential_fields || []
          })),
          helpFields: result.help_fields || {}
        };
        
        setupGuidesCache.set(normalizedId, guide);
        pendingGuideFetches.delete(normalizedId);
        return guide;
      } catch (error) {
        console.warn(`Failed to fetch setup guide for ${normalizedId}:`, error);
        pendingGuideFetches.delete(normalizedId);
        return null;
      }
    })();

    pendingGuideFetches.set(normalizedId, fetchPromise);
    return fetchPromise;
  }

  async function setOAuthModalContent(result, meta) {
    const link = document.getElementById('oauthLink');
    const qrContainer = document.getElementById('oauthQrContainer');
    qrContainer.innerHTML = '';

    if (result?.qr_code_data_url || result?.qr_code_url || result?.qr_code_image) {
      const img = document.createElement('img');
      img.src = result.qr_code_data_url || result.qr_code_url || result.qr_code_image;
      img.alt = `${getBrandName(meta.id)} QR Code`;
      img.style.maxWidth = '300px';
      qrContainer.appendChild(img);
    }

    const authUrl = result?.auth_url || result?.authorization_url || result?.url || '';
    link.href = authUrl || '#';
    link.style.display = authUrl ? 'inline-flex' : 'none';
  }

  async function openOAuthFlow(brand) {
    const meta = getBrandMeta(brand);
    if (!meta) return;

    try {
      await fetch(`/set-oauth-return?url=${encodeURIComponent('/brand-settings')}`, { credentials: 'include' });
      const result = await apiRequest('POST', `/auth/brand/${encodeURIComponent(meta.id)}/connect`);
      await setOAuthModalContent(result, meta);
      openModal('oauthModal');
    } catch (error) {
      showToast(`${error.message}`);
    }
  }

  function openApiKeyModal(brand) {
    const meta = getBrandMeta(brand);
    if (!meta) return;
    activeApiKeyBrand = meta;
    document.getElementById('apiKeyInput').value = '';
    openModal('apiKeyModal');
    document.getElementById('apiKeyInput').focus();
  }

  async function saveApiKey(brand, key) {
    if (!key) {
      showToast(window._i18nMsg?.['brandSettings.validation.apiKeyRequired'] || 'Please enter an API key or token.');
      return;
    }

    try {
      await apiRequest('POST', `/auth/brand/${encodeURIComponent(brand)}/connect`, {
        auth_type: 'api_key',
        credentials: {
          api_key: key
        }
      });
      closeModal('apiKeyModal');
      showToast((window._i18nMsg?.['brandSettings.status.saved'] || 'Brand authentication saved.') + ' Please refresh to see updated status.');
    } catch (error) {
      showToast(`${error.message}`);
    }
  }

  function openLocalDeviceModal(brand) {
    const meta = getBrandMeta(brand);
    if (!meta) return;
    activeLocalBrand = meta;
    document.getElementById('deviceIpInput').value = '';
    document.getElementById('deviceTokenInput').value = '';
    const tokenGroup = document.getElementById('deviceTokenGroup');
    if (tokenGroup) {
      tokenGroup.style.display = meta.requires_token ? 'block' : 'none';
    }
    openModal('localDeviceModal');
    document.getElementById('deviceIpInput').focus();
  }

  async function saveLocalDeviceAuth(brand, ip, token) {
    if (!ip) {
      showToast(window._i18nMsg?.['brandSettings.validation.ipRequired'] || 'Please enter a device IP address.');
      return;
    }

    try {
      await apiRequest('POST', `/auth/brand/${encodeURIComponent(brand)}/connect`, {
        auth_type: 'local',
        credentials: {
          bridge_ip: ip,
          api_key: token
        }
      });
      closeModal('localDeviceModal');
      showToast((window._i18nMsg?.['brandSettings.status.saved'] || 'Brand authentication saved.') + ' Please refresh to see updated status.');
    } catch (error) {
      showToast(`${error.message}`);
    }
  }

  function promptDisconnect(brand) {
    const meta = getBrandMeta(brand);
    if (!meta) return;
    pendingDisconnectBrand = meta;
    document.getElementById('disconnectModalDescription').textContent = (window._i18nMsg?.['brandSettings.modal.confirmDisconnectDescription'] || 'Are you sure you want to disconnect {brand}?').replace("{brand}", getBrandName(meta.id));
    openModal('disconnectModal');
  }

  async function disconnectBrand(brandId) {
    try {
      await apiRequest('POST', `/auth/brand/${encodeURIComponent(brandId)}/disconnect`);
      closeModal('disconnectModal');
      showToast((window._i18nMsg?.['brandSettings.status.disconnected'] || 'Brand disconnected.'));
      // Reload page to reflect updated status
      setTimeout(() => {
        window.location.reload();
      }, 800);
    } catch (error) {
      showToast(`${error.message}`);
    }
  }

  async function openSetupWizard(brandId) {
    const guide = await fetchSetupGuide(brandId);
    if (!guide || !guide.steps || guide.steps.length === 0) return;
    
    setupWizardState = { brandId, currentStep: 0, credentials: {} };
    showSetupWizardStep(brandId, 0, guide);
    openModal('setupWizardModal');
  }

  // Generic single-step credential modal for brands that don't have a rich
  // multi-step setup guide yet, but do expose `credential_fields` (e.g. a
  // brand new brand like Unicorn using email/password auth). Reuses the
  // setup wizard modal with a synthetic single step so the form is always
  // driven by the brand's actual credential_fields, regardless of auth_type.
  function openGenericCredentialWizard(brandId) {
    const meta = getBrandMeta(brandId);
    if (!meta) return;

    const guide = {
      steps: [{
        title: `Connect ${getBrandName(brandId)}`,
        content: ''
      }],
      helpFields: {}
    };
    // Cache under the normalized brand id so the wizard's back/next/test/save
    // button handlers (which look up the guide from the cache) can find it.
    setupGuidesCache.set(normalizeBrandId(brandId), guide);

    setupWizardState = { brandId, currentStep: 0, credentials: {} };
    showSetupWizardStep(brandId, 0, guide);
    openModal('setupWizardModal');
  }

  function showSetupWizardStep(brandId, stepIndex, guide) {
    if (stepIndex < 0 || stepIndex >= guide.steps.length) return;
    setupWizardState.currentStep = stepIndex;

    const step = guide.steps[stepIndex];
    const titleEl = document.getElementById('setupWizardTitle');
    const contentEl = document.getElementById('setupWizardContent');
    const progressEl = document.getElementById('setupWizardProgress');
    const credentialsSection = document.getElementById('setupWizardCredentials');
    const backBtn = document.querySelector('[data-wizard-action="back"]');
    const nextBtn = document.querySelector('[data-wizard-action="next"]');
    const testBtn = document.querySelector('[data-wizard-action="test"]');
    const saveBtn = document.querySelector('[data-wizard-action="save"]');

    if (titleEl) titleEl.textContent = step.title;
    if (contentEl) contentEl.innerHTML = step.content;
    if (progressEl) {
      const progressTemplate = window._i18nMsg?.['brandSettings.wizard.progress'] || 'Step {0} of {1}';
      progressEl.innerHTML = progressTemplate
        .replace('{0}', stepIndex + 1)
        .replace('{1}', guide.steps.length);
    }

    if (backBtn) backBtn.style.display = stepIndex > 0 ? 'block' : 'none';
    
    // Show next button only if NOT the last step AND this step doesn't require credentials
    // If this step requires credentials, user must save before proceeding
    const isLastStep = stepIndex === guide.steps.length - 1;
    if (nextBtn) {
      nextBtn.style.display = (stepIndex < guide.steps.length - 1 && !step.requires_credentials) ? 'block' : 'none';
    }
    
    // Show test button only if using OLD credential test approach
    // If allow_device_test is true, the device test section handles it inline
    if (testBtn) {
      // Only show old test button if:
      // - allow_credential_test is true AND
      // - allow_device_test is NOT being used (new approach)
      testBtn.style.display = (step.allow_credential_test && !step.allow_device_test) ? 'block' : 'none';
    }
    
    // Show save button if this step requires credentials (can save on any step that needs them)
    if (saveBtn) {
      saveBtn.style.display = step.requires_credentials ? 'block' : 'none';
      saveBtn.disabled = false;
      saveBtn.textContent = wizardSaveLabel(step);
    }

    // Render credentials form if this step requires credentials
    if (step.requires_credentials && credentialsSection) {
      renderCredentialsForm(step, credentialsSection);
    } else if (credentialsSection) {
      credentialsSection.innerHTML = '';
    }

    // Render device test section independently (regardless of requires_credentials)
    if ((step.allow_device_test || step.allow_credential_test) && credentialsSection) {
      renderDeviceTestSection(step, credentialsSection);
    }

    // LAN brands: a 'bridge' step links to My Taucho Bridges and shows how many
    // bridges the user has registered.
    const isBridgeStep = step.step_type === 'bridge';
    if (isBridgeStep && credentialsSection) {
      // Hue: a Hue account connection reaches the Hue Bridge through Hue's
      // cloud, so it comes first as the option without extra hardware.
      if (normalizeBrandId(brandId) === 'hue') {
        renderHueAccountPanel(credentialsSection);
      }
      renderBridgeStep(credentialsSection);
    }

    credentialsSection.style['display'] = (step.requires_credentials || step.allow_device_test || step.allow_credential_test || isBridgeStep) ? 'block' : 'none';
  }

  const BRIDGES_PAGE = '/devices/bridges';

  function hueAccountMsg(key, fallback) {
    return window._i18nMsg?.[`brandSettings.hueAccount.${key}`] || fallback;
  }

  const HUE_ACCOUNT_FALLBACKS = {
    connected: 'Hue account connected. Your Hue lights appear under Discover Devices in the Philips Hue catalog.',
    notConfigured: 'Connecting a Hue account is not available yet.',
    denied: 'The Hue sign-in was cancelled.',
    expired: 'The Hue sign-in took too long. Try again.',
    bridge: 'Taucho could not register on your Hue Bridge. Check in the Hue app that the Hue Bridge is online, then try again.',
    failed: 'Could not connect your Hue account. Try again.'
  };

  // Message for a Hue sign-in result or start error code.
  function hueAccountResultMessage(code) {
    const key = code === 'not_configured' ? 'notConfigured' : code;
    return hueAccountMsg(key, HUE_ACCOUNT_FALLBACKS[key] || HUE_ACCOUNT_FALLBACKS.failed);
  }

  function renderHueAccountPanel(container) {
    const panel = document.createElement('div');
    panel.className = 'wizard-bridge-panel wizard-hue-account-panel';

    const heading = document.createElement('h3');
    heading.className = 'wizard-bridge-heading';
    heading.textContent = hueAccountMsg('heading', 'Hue account (no extra hardware)');
    panel.appendChild(heading);

    const text = document.createElement('p');
    text.className = 'wizard-bridge-status';
    text.textContent = hueAccountMsg('text', 'Sign in with your Hue account and allow Taucho. Your Hue Bridge must be online.');
    panel.appendChild(text);

    const actions = document.createElement('div');
    actions.className = 'wizard-bridge-actions';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn-primary';
    button.textContent = hueAccountMsg('connect', 'Connect Hue account');
    button.addEventListener('click', () => connectHueAccount(button));
    actions.appendChild(button);
    panel.appendChild(actions);

    container.appendChild(panel);
  }

  async function connectHueAccount(button) {
    if (typeof window.startHueAccountConnect !== 'function') {
      showToast(hueAccountResultMessage('failed'));
      return;
    }
    if (button) button.disabled = true;
    try {
      await window.startHueAccountConnect();
    } catch (error) {
      showToast(hueAccountResultMessage(error?.code));
      if (button) button.disabled = false;
    }
  }

  function bridgeMsg(key, fallback) {
    return window._i18nMsg?.[`brandSettings.bridge.${key}`] || fallback;
  }

  function renderBridgeStep(container) {
    const panel = document.createElement('div');
    panel.className = 'wizard-bridge-panel';

    const heading = document.createElement('h3');
    heading.className = 'wizard-bridge-heading';
    heading.textContent = bridgeMsg('heading', 'Your Taucho Bridges');
    panel.appendChild(heading);

    const status = document.createElement('p');
    status.className = 'wizard-bridge-status';
    status.textContent = bridgeMsg('checking', 'Checking your bridges…');
    panel.appendChild(status);

    const actions = document.createElement('div');
    actions.className = 'wizard-bridge-actions';
    const openLink = document.createElement('a');
    openLink.className = 'btn-secondary';
    openLink.href = BRIDGES_PAGE;
    openLink.textContent = bridgeMsg('open', 'Open My Taucho Bridges');
    const addLink = document.createElement('a');
    addLink.className = 'btn-primary';
    addLink.href = `${BRIDGES_PAGE}#add`;
    addLink.textContent = bridgeMsg('add', 'Add a bridge');
    actions.appendChild(openLink);
    actions.appendChild(addLink);
    panel.appendChild(actions);

    container.appendChild(panel);
    loadBridgeStatus(status, panel);
  }

  // The bridge registry API may not be deployed yet: any failure counts as
  // "no bridges", which only changes the status line.
  async function loadBridgeStatus(statusEl, panel) {
    let bridges = [];
    try {
      const result = await sendApiRequest('GET', '/bridges');
      bridges = Array.isArray(result?.bridges) ? result.bridges : [];
    } catch (error) {
      bridges = [];
    }
    if (!panel.isConnected) return;

    if (bridges.length === 0) {
      statusEl.textContent = bridgeMsg('none', 'You have not registered a Taucho Bridge yet.');
      panel.classList.add('is-empty');
      return;
    }
    const online = bridges.filter(b => String(b?.status || '').toLowerCase() === 'online').length;
    statusEl.textContent = bridgeMsg('some', 'You have {0} Taucho Bridge(s) registered.').replace('{0}', bridges.length)
      + ' ' + bridgeMsg('online', '{0} online.').replace('{0}', online);
    panel.classList.toggle('is-online', online > 0);
  }

  // Builds the list of credential fields to render/submit for a brand.
  // Fully data-driven from the brand's `credential_fields` (from /catalog/brands via /auth/brands),
  // so any auth_type (api_key, local, oauth, or new ones like Unicorn's email+password) works
  // without brand-specific JS branches.
  function getCredentialFieldDefs(meta) {
    return (meta && Array.isArray(meta.credential_fields)) ? meta.credential_fields : [];
  }

  // Sign-in brands with an emailed code (Hubspace) split the form over two
  // steps: 'sign_in' shows every field except the code, 'verification_code'
  // shows only the code, which is required there.
  const VERIFICATION_CODE_FIELD = 'verification_code';

  function getStepCredentialFields(step, meta = getBrandMeta(setupWizardState.brandId)) {
    const stepFields = Array.isArray(step?.credential_fields) ? step.credential_fields : [];
    const fields = stepFields.length ? stepFields : getCredentialFieldDefs(meta);
    if (step?.step_type === 'sign_in') {
      return fields.filter(field => field.id !== VERIFICATION_CODE_FIELD);
    }
    if (step?.step_type === 'verification_code') {
      return fields
        .filter(field => field.id === VERIFICATION_CODE_FIELD)
        .map(field => ({ ...field, required: true }));
    }
    return fields;
  }

  function isSignInStepType(step) {
    return step?.step_type === 'sign_in' || step?.step_type === 'verification_code';
  }

  // Labels for the sign-in steps come from the portal's translations; other
  // brands keep the labels and help from their credential_fields.
  function credentialFieldLabel(field, step) {
    if (isSignInStepType(step)) {
      const translated = window._i18nMsg?.[`brandSettings.signIn.field.${field.id}`];
      if (translated) return translated;
    }
    return field.label || field.id.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
  }

  function renderCredentialsForm(step, container) {
    container.innerHTML = '';
    const meta = getBrandMeta(setupWizardState.brandId);
    const credentialFields = getStepCredentialFields(step, meta);
    if (!credentialFields.length) {
      return;
    }

    const fieldset = document.createElement('fieldset');
    fieldset.className = 'wizard-credentials-fieldset';
    
    const legend = document.createElement('legend');
    legend.textContent = window._i18nMsg?.['brandSettings.modal.enterCredentials'] || 'Enter Your Credentials';
    fieldset.appendChild(legend);

    const guide = setupGuidesCache.get(normalizeBrandId(setupWizardState.brandId));
    if (!meta) return;

    credentialFields.forEach(field => {
      if (!field.id || field.type === 'info') return;
      const fieldId = field.id;
      const group = document.createElement('div');
      group.className = 'form-group';

      // Label
      const label = document.createElement('label');
      label.htmlFor = fieldId;
      label.textContent = credentialFieldLabel(field, step);

      // Input
      const input = document.createElement('input');
      const isPassword = field.type === 'password' || fieldId.includes('password') || fieldId === 'api_key';
      input.type = field.type === 'email' ? 'email' : isPassword ? 'password' : 'text';
      input.id = fieldId;
      input.autocomplete = 'new-password';
      input.required = field.required !== false;
      input.placeholder = field.placeholder || fieldId.replace(/_/g, ' ');
      input.value = setupWizardState.credentials[fieldId] || '';
      if (fieldId === VERIFICATION_CODE_FIELD) {
        input.autocomplete = 'one-time-code';
        input.inputMode = 'numeric';
      }
      input.addEventListener('input', (e) => {
        setupWizardState.credentials[field.id] = e.target.value;
        if (field.id === 'email' || field.id === 'username' || field.id === 'password') {
          setupWizardState.loginTicket = '';
        }
      });

      // The sign-in steps have no field help, so they show the labels.
      if (isSignInStepType(step)) group.appendChild(label);
      group.appendChild(input);

      // The sign-in steps explain the fields in the step text.
      if (!isSignInStepType(step) && (field.help || guide?.helpFields?.[fieldId])) {
        const hint = document.createElement('span');
        hint.className = 'field-hint';
        hint.textContent = field.help || guide?.helpFields?.[fieldId];
        group.appendChild(hint);
      }

      fieldset.appendChild(group);
    });

    container.appendChild(fieldset);
  }

  function renderDeviceTestSection(step, container) {
    const section = document.createElement('div');
    section.className = 'wizard-device-test-section';
    section.id = 'wizardDeviceTestSection';

    // Heading
    const heading = document.createElement('h3');
    heading.className = 'device-test-heading';
    heading.textContent = (window._i18nMsg?.['brandSettings.modal.optionalDeviceTest'] || 'Optional: Test Device Connection');
    section.appendChild(heading);

    // Help text
    if (step.device_test_help) {
      const help = document.createElement('p');
      help.className = 'device-test-help';
      help.textContent = step.device_test_help;
      section.appendChild(help);
    }

    // Get brand-specific device identification requirements
    const brandMeta = getBrandMeta(setupWizardState.brandId);
    const deviceIdentifiers = brandMeta?.device_identification_required || [];
    
    // If no device identifiers required for this brand, don't show test section
    if (!deviceIdentifiers || deviceIdentifiers.length === 0) {
      return;
    }

    // Checkbox container
    const checkboxContainer = document.createElement('div');
    checkboxContainer.className = 'device-test-controls';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.id = 'wizardDeviceTestCheckbox';
    checkbox.className = 'device-test-checkbox';
    
    const checkboxLabel = document.createElement('label');
    checkboxLabel.htmlFor = 'wizardDeviceTestCheckbox';
    checkboxLabel.className = 'device-test-label';
    checkboxLabel.textContent = window._i18nMsg?.['brandSettings.modal.testSpecificDevice'] || 'Test specific device';

    checkboxContainer.appendChild(checkbox);
    checkboxContainer.appendChild(checkboxLabel);
    section.appendChild(checkboxContainer);

    // Device test form (shown when checkbox is checked)
    const deviceTestForm = document.createElement('div');
    deviceTestForm.className = 'device-test-form';
    deviceTestForm.style.display = 'none';
    deviceTestForm.style.marginTop = '12px';
    deviceTestForm.style.padding = '12px';
    deviceTestForm.style.borderLeft = '3px solid #0969da';
    deviceTestForm.style.backgroundColor = '#f6f8fa';

    // Create input fields for all device identifiers (support multiple parameters)
    const identifierInputs = {};
    
    deviceIdentifiers.forEach((identifier, index) => {
      const inputId = `wizardDeviceIdentifier_${identifier.type}`;
      
      const inputLabel = document.createElement('label');
      inputLabel.htmlFor = inputId;
      inputLabel.style.display = 'block';
      inputLabel.style.marginBottom = '6px';
      inputLabel.style.fontWeight = '500';
      inputLabel.textContent = identifier.label || identifier.type;
      deviceTestForm.appendChild(inputLabel);

      const deviceInput = document.createElement('input');
      deviceInput.type = 'text';
      deviceInput.id = inputId;
      deviceInput.className = 'form-control';
      deviceInput.placeholder = identifier.placeholder || `Enter ${identifier.label || identifier.type}...`;
      deviceInput.style.width = '100%';
      deviceInput.style.marginBottom = '6px';
      deviceInput.style.padding = '6px 8px';
      deviceInput.style.border = '1px solid #d0d7de';
      deviceInput.style.borderRadius = '4px';
      
      // Store reference to input
      identifierInputs[identifier.type] = deviceInput;
      deviceTestForm.appendChild(deviceInput);

      // Add description if available
      if (identifier.description) {
        const description = document.createElement('p');
        description.style.fontSize = '12px';
        description.style.color = '#666';
        description.style.marginBottom = index === deviceIdentifiers.length - 1 ? '12px' : '8px';
        description.style.marginTop = '0';
        description.textContent = identifier.description;
        deviceTestForm.appendChild(description);
      } else if (index < deviceIdentifiers.length - 1) {
        // Add spacing between fields if no description
        const spacer = document.createElement('div');
        spacer.style.marginBottom = '8px';
        deviceTestForm.appendChild(spacer);
      }
    });

    // Test button
    const testButton = document.createElement('button');
    testButton.type = 'button';
    testButton.id = 'wizardDeviceTestButton';
    testButton.className = 'btn-secondary btn-device-test';
    testButton.textContent = step.device_test_label || window._i18nMsg?.['brandSettings.modal.testDevice'] || 'Test Device';
    testButton.style.width = '100%';

    testButton.addEventListener('click', () => {
      // Build device identifiers object with all parameters
      const deviceInfo = {};
      deviceIdentifiers.forEach(identifier => {
        const value = identifierInputs[identifier.type]?.value || '';
        if (value.trim()) {
          deviceInfo[identifier.type] = value.trim();
        }
      });
      
      testSpecificDevice(step, deviceInfo);
    });

    deviceTestForm.appendChild(testButton);
    section.appendChild(deviceTestForm);

    // Show/hide device test form based on checkbox
    checkbox.addEventListener('change', () => {
      deviceTestForm.style.display = checkbox.checked ? 'block' : 'none';
    });

    // Results container
    const resultsContainer = document.createElement('div');
    resultsContainer.id = 'wizardDeviceTestResults';
    resultsContainer.className = 'device-test-results';
    resultsContainer.style.display = 'none';
    section.appendChild(resultsContainer);

    container.appendChild(section);
  }

  async function testDeviceConnection(step) {
    const checkbox = document.getElementById('wizardDeviceTestCheckbox');
    const button = document.getElementById('wizardDeviceTestButton');
    const resultsContainer = document.getElementById('wizardDeviceTestResults');
    
    if (!checkbox.checked) return;

    // Validate credentials first
    const credentialFields = getStepCredentialFields(step);
    const missingFields = credentialFields.filter(
      field => isMissingCredential(field)
    );

    if (missingFields.length > 0) {
      const fieldNames = missingFields.map(f => f.label || f.id).join(', ');
      showToast((window._i18nMsg?.['brandSettings.validation.fillAllFields'] || 'Please fill in: ') + fieldNames);
      return;
    }

    // Update button state
    button.disabled = true;
    const originalText = button.textContent;
    button.textContent = window._i18nMsg?.['brandSettings.modal.testing'] || 'Testing...';

    try {
      // Build credentials payload
      const credentialsPayload = {};
      credentialFields.forEach(field => {
        credentialsPayload[field.id] = setupWizardState.credentials[field.id];
      });

      const result = await apiRequest('POST', `/auth/brand/${encodeURIComponent(setupWizardState.brandId)}/test`, {
        credentials: credentialsPayload,
        auth_type: getConnectionAuthType(setupWizardState.brandId)
      });

      // Render results
      resultsContainer.innerHTML = '';
      resultsContainer.style.display = 'block';

      if (result && (result.is_valid || result.is_connected)) {
        // Success
        const successDiv = document.createElement('div');
        successDiv.className = 'device-test-success';
        
        const message = result.message || result.is_connected
          ? `${window._i18nMsg?.['brandSettings.modal.connectionSuccess'] || 'Connected successfully!'}`
          : `${result.message || 'Credentials verified!'}`;
        
        successDiv.innerHTML = `<p><span class="ti ti-circle-check" aria-hidden="true"></span> ${escapeHtml(message)}</p>`;

        if (result.device_count !== undefined && result.device_count > 0) {
          const deviceList = document.createElement('ul');
          deviceList.className = 'device-list';
          
          if (Array.isArray(result.devices)) {
            result.devices.forEach(device => {
              const li = document.createElement('li');
              li.textContent = `${escapeHtml(device.name || device.id)} (${device.status || 'unknown'})`;
              deviceList.appendChild(li);
            });
          }
          
          successDiv.appendChild(deviceList);
        }

        resultsContainer.appendChild(successDiv);
      } else {
        // Failure
        const errorDiv = document.createElement('div');
        errorDiv.className = 'device-test-error';
        
        const error = result?.error || window._i18nMsg?.['brandSettings.error.testFailed'] || 'Connection test failed';
        const suggestion = result?.suggestion || '';
        
        errorDiv.innerHTML = `<p><span class="ti ti-circle-x" aria-hidden="true"></span> ${escapeHtml(error)}</p>`;
        if (suggestion) {
          errorDiv.innerHTML += `<p class="test-suggestion">${escapeHtml(suggestion)}</p>`;
        }
        
        resultsContainer.appendChild(errorDiv);
      }
    } catch (error) {
      resultsContainer.innerHTML = '';
      resultsContainer.style.display = 'block';
      
      const errorDiv = document.createElement('div');
      errorDiv.className = 'device-test-error';
      errorDiv.innerHTML = `<p><span class="ti ti-circle-x" aria-hidden="true"></span> ${escapeHtml(window._i18nMsg?.['brandSettings.error.testFailed'] || 'Test failed')}: ${escapeHtml(error.message)}</p>`;
      
      resultsContainer.appendChild(errorDiv);
    } finally {
      button.disabled = false;
      button.textContent = originalText;
    }
  }

  async function testSpecificDevice(step, deviceInfo) {
    const resultsContainer = document.getElementById('wizardDeviceTestResults');
    const testButton = document.getElementById('wizardDeviceTestButton');

    // Validate input - at least one identifier must be provided
    const identifierValues = Object.values(deviceInfo);
    if (!identifierValues || identifierValues.length === 0 || identifierValues.every(v => !v)) {
      showToast(window._i18nMsg?.['brandSettings.validation.enterDeviceIdentifier'] || 'Please enter device identifiers');
      return;
    }

    // Validate credentials
    const credentialFields = getStepCredentialFields(step);
    const missingFields = credentialFields.filter(
      field => isMissingCredential(field)
    );

    if (missingFields.length > 0) {
      const fieldNames = missingFields.map(f => f.label || f.id).join(', ');
      showToast((window._i18nMsg?.['brandSettings.validation.fillAllFields'] || 'Please fill in: ') + fieldNames);
      return;
    }

    // Update button state
    testButton.disabled = true;
    const originalText = testButton.textContent;
    testButton.textContent = window._i18nMsg?.['brandSettings.modal.testing'] || 'Testing...';

    try {
      // Build credentials payload
      const credentialsPayload = {};
      credentialFields.forEach(field => {
        credentialsPayload[field.id] = setupWizardState.credentials[field.id];
      });

      // Call device-specific test endpoint with all device identifiers
      const result = await apiRequest('POST', `/auth/brand/${encodeURIComponent(setupWizardState.brandId)}/test-device`, {
        credentials: credentialsPayload,
        auth_type: getConnectionAuthType(setupWizardState.brandId),
        device_info: deviceInfo  // Pass all identifiers: { device_id: "...", mac_address: "...", sku: "..." }
      });

      // Render results
      resultsContainer.innerHTML = '';
      resultsContainer.style.display = 'block';

      if (result && result.is_found && result.is_reachable) {
        // Success
        const successDiv = document.createElement('div');
        successDiv.className = 'device-test-success';
        
        const message = `${result.message || 'Device found and reachable'}`;
        successDiv.innerHTML = `<p style="font-weight: 500; margin-bottom: 8px;"><span class="ti ti-circle-check" aria-hidden="true"></span> ${escapeHtml(message)}</p>`;

        // Device details
        const details = document.createElement('div');
        details.style.fontSize = '14px';
        details.style.lineHeight = '1.6';

        if (result.device_name) {
          details.innerHTML += `<div><strong>Name:</strong> ${escapeHtml(result.device_name)}</div>`;
        }
        if (result.device_id) {
          details.innerHTML += `<div><strong>ID:</strong> ${escapeHtml(result.device_id)}</div>`;
        }
        if (result.device_type) {
          details.innerHTML += `<div><strong>Type:</strong> ${escapeHtml(result.device_type)}</div>`;
        }
        if (result.status) {
          details.innerHTML += `<div><strong>Status:</strong> ${escapeHtml(result.status)}</div>`;
        }
        if (result.mac_address) {
          details.innerHTML += `<div><strong>MAC:</strong> ${escapeHtml(result.mac_address)}</div>`;
        }
        if (result.ip_address) {
          details.innerHTML += `<div><strong>IP:</strong> ${escapeHtml(result.ip_address)}</div>`;
        }
        if (result.signal_strength !== undefined && result.signal_strength !== null) {
          details.innerHTML += `<div><strong>Signal:</strong> ${result.signal_strength} dBm</div>`;
        }
        if (result.last_seen) {
          details.innerHTML += `<div><strong>Last Seen:</strong> ${escapeHtml(result.last_seen)}</div>`;
        }

        successDiv.appendChild(details);
        resultsContainer.appendChild(successDiv);
      } else if (result && result.is_found === false) {
        // Device not found
        const notFoundDiv = document.createElement('div');
        notFoundDiv.className = 'device-test-error';
        
        const message = result.message || 'Device not found';
        notFoundDiv.innerHTML = `<p style="font-weight: 500; margin-bottom: 8px;"><span class="ti ti-triangle-alert" aria-hidden="true"></span> ${escapeHtml(message)}</p>`;
        
        if (result.suggestion) {
          notFoundDiv.innerHTML += `<p class="test-suggestion">${escapeHtml(result.suggestion)}</p>`;
        }
        
        resultsContainer.appendChild(notFoundDiv);
      } else {
        // Other failure
        const errorDiv = document.createElement('div');
        errorDiv.className = 'device-test-error';
        
        const error = result?.error || result?.message || window._i18nMsg?.['brandSettings.error.deviceTestFailed'] || 'Device test failed';
        const suggestion = result?.suggestion || '';
        
        errorDiv.innerHTML = `<p style="font-weight: 500; margin-bottom: 8px;"><span class="ti ti-circle-x" aria-hidden="true"></span> ${escapeHtml(error)}</p>`;
        if (suggestion) {
          errorDiv.innerHTML += `<p class="test-suggestion">${escapeHtml(suggestion)}</p>`;
        }
        
        resultsContainer.appendChild(errorDiv);
      }
    } catch (error) {
      resultsContainer.innerHTML = '';
      resultsContainer.style.display = 'block';
      
      const errorDiv = document.createElement('div');
      errorDiv.className = 'device-test-error';
      errorDiv.innerHTML = `<p style="font-weight: 500; margin-bottom: 8px;"><span class="ti ti-circle-x" aria-hidden="true"></span> ${escapeHtml(window._i18nMsg?.['brandSettings.error.deviceTestFailed'] || 'Device test failed')}</p>`;
      errorDiv.innerHTML += `<p class="test-suggestion">${escapeHtml(error.message || 'Unknown error')}</p>`;
      
      resultsContainer.appendChild(errorDiv);
    } finally {
      testButton.disabled = false;
      testButton.textContent = originalText;
    }
  }

  // Builds the { fieldId: value } credentials payload directly from the brand's
  // credential_fields, skipping "info" fields (which have no input). A pending
  // multi-step sign-in (Hubspace's emailed verification code) adds the
  // login_ticket the API returned.
  function buildCredentialsPayload(meta, step) {
    const payload = {};
    // The code step sends the email and password from the sign-in step too.
    const fields = isSignInStepType(step) ? getCredentialFieldDefs(meta) : getStepCredentialFields(step, meta);
    fields.forEach(field => {
      if (!field.id || field.type === 'info') return;
      payload[field.id] = setupWizardState.credentials[field.id] || '';
    });
    if (setupWizardState.loginTicket) {
      payload.login_ticket = setupWizardState.loginTicket;
    }
    return payload;
  }

  // Fields marked "required": false (for example a verification code that is
  // only needed when the brand asks for one) may stay empty.
  function isMissingCredential(field) {
    if (!field || !field.id || field.type === 'info' || field.required === false) return false;
    const value = setupWizardState.credentials[field.id];
    return !value || String(value).trim() === '';
  }

  // Keeps the login ticket from a test/connect answer (or its error body) and,
  // when the brand emailed a verification code, says so and focuses the field.
  // Returns true when a code is needed.
  function handleLoginTicket(result) {
    const answer = result?.validation || result || {};
    if (answer.login_ticket) {
      setupWizardState.loginTicket = answer.login_ticket;
    }
    if (!answer.needs_verification_code) return false;
    const template = window._i18nMsg?.['brandSettings.validation.verificationCodeSent']
      || '{brand} emailed you a verification code. Enter it in "Verification code" and press the button again.';
    showToast(template.replace('{brand}', getBrandName(setupWizardState.brandId) || setupWizardState.brandId));
    const codeInput = document.getElementById('verification_code');
    if (codeInput) {
      codeInput.value = '';
      setupWizardState.credentials.verification_code = '';
      codeInput.focus();
    }
    return true;
  }

  async function testWizardCredentials(brandId) {
    const meta = getBrandMeta(brandId);
    if (!meta) {
      showToast(window._i18nMsg?.['brandSettings.error.invalidBrand'] || 'Brand not found.');
      return;
    }

    const guide = setupGuidesCache.get(normalizeBrandId(brandId));
    if (!guide || !guide.steps) {
      showToast(window._i18nMsg?.['brandSettings.error.loadingGuide'] || 'Error loading setup guide.');
      return;
    }

    const currentStep = guide.steps[setupWizardState.currentStep];
    // Only allow old test approach if allow_credential_test is true AND allow_device_test is NOT true
    if (!currentStep || (!currentStep.allow_credential_test || currentStep.allow_device_test)) {
      showToast(window._i18nMsg?.['brandSettings.error.testNotAvailable'] || 'Credential testing is not available for this step. Use the device test section below.');
      return;
    }

    // Validate that all required credential fields have values
    const credentialFields = getStepCredentialFields(currentStep, meta);
    if (!credentialFields.length) {
      showToast(window._i18nMsg?.['brandSettings.error.noCredentialsRequired'] || 'No credentials to test.');
      return;
    }

    const missingFields = credentialFields.filter(
      field => isMissingCredential(field)
    );

    if (missingFields.length > 0) {
      const fieldNames = missingFields.map(f => f.label || f.id).join(', ');
      showToast((window._i18nMsg?.['brandSettings.validation.fillAllFields'] || 'Please fill in: ') + fieldNames);
      return;
    }

    const testBtn = document.querySelector('[data-wizard-action="test"]');
    if (testBtn) {
      testBtn.disabled = true;
      testBtn.textContent = window._i18nMsg?.['brandSettings.modal.testing'] || 'Testing...';
    }

    try {
      const credentialsPayload = buildCredentialsPayload(meta, currentStep);

      const result = await apiRequest('POST', `/auth/brand/${encodeURIComponent(brandId)}/test`, {
        auth_type: getConnectionAuthType(brandId, meta),
        credentials: credentialsPayload
      });

      if (handleLoginTicket(result)) {
        return;
      }
      if (result && result.is_valid) {
        const deviceCount = result.device_count || 0;
        const msg = result.message || `Credentials verified! Found ${deviceCount} device(s).`;
        showToast(msg);
      } else {
        const error = result?.error || window._i18nMsg?.['brandSettings.error.validationFailed'] || 'Credentials validation failed';
        showToast(`${error}`);
      }
    } catch (error) {
      if (handleLoginTicket(error.payload)) {
        return;
      }
      showToast(`${window._i18nMsg?.['brandSettings.error.testFailed'] || 'Test failed'}: ${error.message}`);
    } finally {
      if (testBtn) {
        testBtn.disabled = false;
        testBtn.textContent = window._i18nMsg?.['brandSettings.wizard.testCredentials'] || 'Test Credentials';
      }
    }
  }

  async function saveWizardCredentials(brandId) {
    const meta = getBrandMeta(brandId);
    if (!meta) {
      showToast(window._i18nMsg?.['brandSettings.error.invalidBrand'] || 'Brand not found.');
      return;
    }

    const guide = setupGuidesCache.get(normalizeBrandId(brandId));
    if (!guide || !guide.steps) {
      showToast(window._i18nMsg?.['brandSettings.error.loadingGuide'] || 'Error loading setup guide.');
      return;
    }

    const currentStep = guide.steps[setupWizardState.currentStep];
    if (!currentStep || !currentStep.requires_credentials) {
      showToast(window._i18nMsg?.['brandSettings.error.invalidStep'] || 'Invalid step.');
      return;
    }

    // Validate that all required credential fields have values
    const credentialFields = getStepCredentialFields(currentStep, meta);
    if (!credentialFields.length) {
      showToast(window._i18nMsg?.['brandSettings.error.noCredentialsRequired'] || 'No credentials required for this step.');
      return;
    }

    const missingFields = credentialFields.filter(
      field => isMissingCredential(field)
    );

    if (missingFields.length > 0) {
      const fieldNames = missingFields.map(f => credentialFieldLabel(f, currentStep)).join(', ');
      showToast((window._i18nMsg?.['brandSettings.validation.fillAllFields'] || 'Please fill in: ') + fieldNames);
      return;
    }

    try {
      const credentialsPayload = buildCredentialsPayload(meta, currentStep);

      await apiRequest('POST', `/auth/brand/${encodeURIComponent(brandId)}/connect`, {
        auth_type: getConnectionAuthType(brandId, meta),
        credentials: credentialsPayload
      });

      setupWizardCredentialsSaved = true;
      setupWizardState.loginTicket = '';
      closeModal('setupWizardModal');
      showToast((window._i18nMsg?.['brandSettings.savedSuccess'] || 'Brand credentials saved successfully!'));
    } catch (error) {
      if (handleLoginTicket(error.payload)) {
        return;
      }
      showToast(`${error.message}`);
    } finally {
      const saveBtn = document.querySelector('[data-wizard-action="save"]');
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = wizardSaveLabel(guide.steps[setupWizardState.currentStep]);
      }
    }
  }

  function wizardSaveLabel(step) {
    if (step?.step_type === 'sign_in') {
      return window._i18nMsg?.['brandSettings.wizard.signIn'] || 'Sign In';
    }
    return window._i18nMsg?.['brandSettings.wizard.saveConnect'] || 'Save & Connect';
  }

  // 'sign_in' step: signs in with email + password. When the brand emails a
  // verification code, moves on to the 'verification_code' step; when it
  // does not, the sign-in is already done and the connection is saved.
  async function signInWizardStep(brandId) {
    const meta = getBrandMeta(brandId);
    const guide = setupGuidesCache.get(normalizeBrandId(brandId));
    const step = guide?.steps?.[setupWizardState.currentStep];
    if (!meta || !step) return;

    const missingFields = getStepCredentialFields(step, meta).filter(field => isMissingCredential(field));
    if (missingFields.length > 0) {
      const fieldNames = missingFields.map(f => credentialFieldLabel(f, step)).join(', ');
      showToast((window._i18nMsg?.['brandSettings.validation.fillAllFields'] || 'Please fill in: ') + fieldNames);
      return;
    }

    // Every press starts a new sign-in, so going back to get a new code works.
    setupWizardState.loginTicket = '';
    setupWizardState.credentials[VERIFICATION_CODE_FIELD] = '';

    const saveBtn = document.querySelector('[data-wizard-action="save"]');
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = window._i18nMsg?.['brandSettings.wizard.signingIn'] || 'Signing in...';
    }

    let answer = null;
    try {
      answer = await apiRequest('POST', `/auth/brand/${encodeURIComponent(brandId)}/test`, {
        auth_type: getConnectionAuthType(brandId, meta),
        credentials: buildCredentialsPayload(meta, step)
      });
    } catch (error) {
      answer = error.payload || { error: error.message };
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = wizardSaveLabel(step);
      }
    }

    const result = answer?.validation || answer || {};
    if (result.login_ticket) {
      setupWizardState.loginTicket = result.login_ticket;
    }
    if (result.needs_verification_code) {
      const codeStep = guide.steps.findIndex(s => s.step_type === 'verification_code');
      if (codeStep >= 0) {
        showSetupWizardStep(brandId, codeStep, guide);
        document.getElementById(VERIFICATION_CODE_FIELD)?.focus();
        return;
      }
    }
    if (result.is_valid) {
      await saveWizardCredentials(brandId);
      return;
    }
    showToast(result.error || result.message || window._i18nMsg?.['brandSettings.error.validationFailed'] || 'Credentials validation failed');
  }

  // Handle SSO (Single Sign-On) authentication
  async function openSSOModal(brand) {
    const meta = getBrandMeta(brand);
    if (!meta) return;

    const busyOptions = { key: 'loading.connect', brand: getBrandName(meta.id) };
    let busy = Boolean(window.TauchoBusy);
    window.TauchoBusy?.show(busyOptions);
    try {
      // Step 1: Check if user exists in the brand's system
      // This endpoint is handled by main.go which adds X-User-ID from session
      // If the user exists in the brand but is not registered with us, the
      // registration response determines whether they need to be reconnected.
      const checkUrl = `/auth/brand/${encodeURIComponent(meta.id)}/check-sso`;
      const checkResponse = await fetch(checkUrl, {
        method: 'GET',
        credentials: 'include'
      }).then(async r => {
        if (!r.ok) {
          let errorMessage = `HTTP ${r.status}`;
          try {
            const payload = await r.json();
            errorMessage = payload.message || payload.error || errorMessage;
          } catch (e) {
            // Response wasn't JSON, use status code only
          }
          throw new Error(errorMessage);
        }
        return r.json();
      });

      // Case 1: User exists in brand (and we auto-registered them, so registered_with_us will be true)
      if (checkResponse.exists_in_brand && checkResponse.registered_with_us) {
        showToast(`${(window._i18nMsg?.['brandSettings.sso.alreadyConnected'] || 'Connected to {brand}!').replace('{brand}', getBrandName(meta.id))}`);
        setTimeout(() => window.location.reload(), 1000);
        return;
      }

      // Case 2: User doesn't exist in brand - ask to create account
      if (!checkResponse.exists_in_brand) {
        // Do not keep the overlay up behind the browser's confirm dialog.
        if (busy) {
          window.TauchoBusy.hide();
          busy = false;
        }
        const shouldRegister = confirm(
          (window._i18nMsg?.['brandSettings.sso.createAccount'] || 'Create a new {brand} account with your email?').replace('{brand}', getBrandName(meta.id))
        );

        if (!shouldRegister) {
          return;
        }
        if (window.TauchoBusy) {
          window.TauchoBusy.show(busyOptions);
          busy = true;
        }
      }

      // Register/Create the user, including when they already exist in the brand
      // but were disconnected from our service.
      const registerUrl = `/auth/brand/${encodeURIComponent(meta.id)}/register-sso`;
      const registerResponse = await fetch(registerUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: '{}',
        credentials: 'include'
      }).then(async r => {
        if (!r.ok) {
          let errorMessage = `HTTP ${r.status}`;
          try {
            const payload = await r.json();
            errorMessage = payload.message || payload.error || errorMessage;
          } catch (e) {
            // Response wasn't JSON, use status code only
          }
          throw new Error(errorMessage);
        }
        return r.json();
      });

      if (!registerResponse.success) {
        showToast(`${registerResponse.message || window._i18nMsg?.['brandSettings.sso.registerError'] || 'Registration failed'}`);
        return;
      }

      showToast(`${(window._i18nMsg?.['brandSettings.sso.success'] || 'Connected to {brand}!').replace('{brand}', getBrandName(meta.id))}`);
      setTimeout(() => window.location.reload(), 1500);

    } catch (error) {
      showToast(`${window._i18nMsg?.['brandSettings.sso.error'] || 'SSO authentication failed'}: ${error.message}`);
    } finally {
      if (busy) window.TauchoBusy.hide();
    }
  }

  function openUnicornConnectModal(brandId) {
    const meta = getBrandMeta(brandId);
    if (!meta) return;

    activeUnicornBrand = meta;
    const userIdInput = document.getElementById('unicornUserId');
    userIdInput.value = window.__user?.email || '';
    document.getElementById('unicornPassword').value = '';
    setUnicornConnectError();
    const connectButton = document.getElementById('unicornConnectButton');
    connectButton.disabled = false;
    connectButton.textContent = window._i18nMsg?.['brandSettings.sso.connect'] || 'Connect';
    openModal('unicornConnectModal');
    document.getElementById(userIdInput.value ? 'unicornPassword' : 'unicornUserId').focus();
  }

  async function connectUnicornBrand(event) {
    event.preventDefault();
    if (!activeUnicornBrand) return;

    const brand = activeUnicornBrand;
    const userIdInput = document.getElementById('unicornUserId');
    const passwordInput = document.getElementById('unicornPassword');
    const connectButton = document.getElementById('unicornConnectButton');
    const userId = userIdInput.value.trim();
    const password = passwordInput.value;
    if (!userId) {
      setUnicornConnectError(window._i18nMsg?.['brandSettings.sso.userIdRequired'] || 'Please enter your Unicorn user ID.');
      userIdInput.focus();
      return;
    }
    if (!password) {
      setUnicornConnectError(window._i18nMsg?.['brandSettings.sso.passwordRequired'] || 'Please enter your Unicorn password.');
      passwordInput.focus();
      return;
    }

    setUnicornConnectError();
    const controller = new AbortController();
    activeUnicornConnectController = controller;
    connectButton.disabled = true;
    connectButton.textContent = window._i18nMsg?.['brandSettings.sso.connecting'] || 'Connecting...';
    let responseStatus = null;

    try {
      const response = await fetch(`/auth/brand/${encodeURIComponent(brand.id)}/connect-sso`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          user_id: userId,
          password
        }),
        credentials: 'include',
        signal: controller.signal
      });
      responseStatus = response.status;

      let payload = null;
      try {
        payload = await response.json();
      } catch (error) {
        if (response.ok) {
          throw new Error('Invalid response from server');
        }
      }

      const errorMessage = payload && typeof payload === 'object'
        ? payload.message || payload.reason || payload.error
        : '';
      if (!response.ok) {
        throw new Error(errorMessage || `HTTP ${response.status}`);
      }
      if (!payload || typeof payload !== 'object' || payload.success !== true) {
        throw new Error(errorMessage || window._i18nMsg?.['brandSettings.sso.error'] || 'Could not connect to Unicorn');
      }

      closeModal('unicornConnectModal');
      showToast(`${(window._i18nMsg?.['brandSettings.sso.success'] || 'Connected to {brand}!').replace('{brand}', getBrandName(brand.id))}`);
      setTimeout(() => window.location.reload(), 1500);
    } catch (error) {
      if (error.name !== 'AbortError') {
        setUnicornConnectError(localizeUnicornConnectError(error.message, responseStatus));
      }
    } finally {
      if (activeUnicornConnectController === controller) {
        passwordInput.value = '';
        activeUnicornConnectController = null;
        connectButton.disabled = false;
        connectButton.textContent = window._i18nMsg?.['brandSettings.sso.connect'] || 'Connect';
      }
    }
  }

  async function handleBrandAction(brandId) {
    const meta = getBrandMeta(brandId);
    if (!meta) return;

    // SSO brands never use a setup guide
    if (meta.authentication_type === 'sso') {
      if (normalizeBrandId(meta.id) === 'unicorn') {
        openUnicornConnectModal(meta.id);
      } else {
        openSSOModal(meta.id);
      }
      return;
    }

    // Try to fetch and show setup wizard if available
    const guide = await fetchSetupGuide(brandId);
    if (guide && guide.steps && guide.steps.length > 0) {
      await openSetupWizard(brandId);
      return;
    }

    // Fall back to direct auth methods if no guide
    if (meta.authentication_type === 'oauth') {
      openOAuthFlow(meta.id);
      return;
    }
    if (meta.authentication_type === 'api-key' || meta.authentication_type === 'api_key') {
      openApiKeyModal(meta.id);
      return;
    }
    if (meta.authentication_type === 'local') {
      openLocalDeviceModal(meta.id);
      return;
    }

    // Any other/new auth_type falls back to a generic credential form driven entirely by the brand's
    // credential_fields, so new brands work without brand-specific JS.
    if (getCredentialFieldDefs(meta).length > 0) {
      openGenericCredentialWizard(meta.id);
    }
  }

  function bindEvents() {
    document.addEventListener('click', (event) => {
      const closeButton = event.target.closest('[data-close-modal]');
      if (closeButton) {
        closeModal(closeButton.getAttribute('data-close-modal'));
        return;
      }
    });

    document.querySelectorAll('.modal').forEach((modal) => {
      modal.addEventListener('click', (event) => {
        if (event.target === modal) {
          closeModal(modal.id);
        }
      });
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        document.querySelectorAll('.modal').forEach((modal) => {
          if (modal.style.display !== 'none') {
            closeModal(modal.id);
          }
        });
      }
    });

    const saveApiKeyButton = document.getElementById('saveApiKeyButton');
    if (saveApiKeyButton) {
      saveApiKeyButton.addEventListener('click', () => {
        if (!activeApiKeyBrand) return;
        saveApiKey(activeApiKeyBrand.id, document.getElementById('apiKeyInput').value.trim());
      });
    }

    const saveLocalDeviceButton = document.getElementById('saveLocalDeviceButton');
    if (saveLocalDeviceButton) {
      saveLocalDeviceButton.addEventListener('click', () => {
        if (!activeLocalBrand) return;
        saveLocalDeviceAuth(
          activeLocalBrand.id,
          document.getElementById('deviceIpInput').value.trim(),
          document.getElementById('deviceTokenInput').value.trim()
        );
      });
    }

    const confirmDisconnectButton = document.getElementById('confirmDisconnectButton');
    if (confirmDisconnectButton) {
      confirmDisconnectButton.addEventListener('click', () => {
        if (!pendingDisconnectBrand) return;
        disconnectBrand(pendingDisconnectBrand.id);
      });
    }

    const unicornConnectForm = document.getElementById('unicornConnectForm');
    if (unicornConnectForm) {
      unicornConnectForm.addEventListener('submit', connectUnicornBrand);
      ['unicornUserId', 'unicornPassword'].forEach(id => {
        document.getElementById(id).addEventListener('input', () => setUnicornConnectError());
      });
    }

    document.addEventListener('click', (event) => {
      const wizardAction = event.target.getAttribute('data-wizard-action');
      if (!wizardAction) return;

      const brandId = setupWizardState.brandId;
      const cacheKey = normalizeBrandId(brandId);
      const guide = setupGuidesCache.get(cacheKey);
      if (!guide) return;

      if (wizardAction === 'back') {
        if (setupWizardState.currentStep > 0) {
          showSetupWizardStep(brandId, setupWizardState.currentStep - 1, guide);
        }
      } else if (wizardAction === 'next') {
        if (setupWizardState.currentStep < guide.steps.length - 1) {
          showSetupWizardStep(brandId, setupWizardState.currentStep + 1, guide);
        }
      } else if (wizardAction === 'test') {
        testWizardCredentials(brandId);
      } else if (wizardAction === 'save') {
        const step = guide.steps[setupWizardState.currentStep];
        if (step?.step_type === 'sign_in') {
          signInWizardStep(brandId);
        } else {
          saveWizardCredentials(brandId);
        }
      }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();

    const params = new URLSearchParams(window.location.search);
    const connected = params.get('connected');
    if (connected) {
      showToast(`${getBrandName(connected)} connected. Please refresh to see updated status.`);
      history.replaceState({}, '', '/brand-settings');
    }

    // Back from the Hue sign-in (GET /auth/callback/hue on the API).
    const hueResult = typeof window.hueAccountResult === 'function'
      ? window.hueAccountResult(window.location.search)
      : null;
    if (hueResult) {
      showToast(hueAccountResultMessage(hueResult.connected ? 'connected' : hueResult.error));
      history.replaceState({}, '', '/brand-settings');
    }
  });

  window.handleBrandAction = handleBrandAction;
  window.connectHueAccount = connectHueAccount;
  window.promptDisconnect = promptDisconnect;
})();
