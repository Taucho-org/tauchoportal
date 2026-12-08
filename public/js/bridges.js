// My Taucho Bridges page (/devices/bridges): pair, rename and remove bridges.
// The "Runs through" pickers on this page are handled by bridge-picker.js.

const bridgesI18n = JSON.parse(document.getElementById('bridgesTranslations').textContent || '{}');
const myBridges = JSON.parse(document.getElementById('myBridges').textContent || '[]') || [];
let renamingBridgeId = null;

function bridgesText(key, fallback) {
    return bridgesI18n[key] || fallback || key;
}

async function bridgeRequest(method, path, body) {
    const opts = { method, credentials: 'include', headers: {} };
    if (body) {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(body);
    }
    const r = await fetch(API_BASE + path, opts);
    if (!r.ok) {
        let code = '';
        const text = await r.text();
        try { code = JSON.parse(text).error || ''; } catch (_) { /* not JSON */ }
        const error = new Error(text || String(r.status));
        error.status = r.status;
        error.code = code;
        throw error;
    }
    return r.status === 204 ? null : r.json();
}

// Maps API error codes to messages people can act on.
function bridgeErrorMessage(err) {
    const byCode = {
        missing_pairing_code: 'errorMissingCode',
        invalid_pairing_code: 'errorInvalidCode',
        bridge_already_paired: 'errorAlreadyPaired',
        too_many_attempts: 'errorTooManyAttempts',
        invalid_name: 'errorInvalidName'
    };
    const key = byCode[err.code];
    if (key) return bridgesText(key);
    if (err.status === 404 && !err.code) return bridgesText('errorNotAvailable');
    return bridgesText('errorGeneric') + ' (' + (err.status || err.message) + ')';
}

function showBridgeFormError(id, message) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = message || '';
    el.hidden = !message;
}

function openBridgeModal(id) {
    document.getElementById(id).style.display = 'block';
    document.body.style.overflow = 'hidden';
}

function closeBridgeModal(id) {
    document.getElementById(id).style.display = 'none';
    document.body.style.overflow = '';
}

function openPairBridgeModal() {
    document.getElementById('pairBridgeForm').reset();
    showBridgeFormError('pairBridgeError', '');
    openBridgeModal('pairBridgeModal');
    document.getElementById('pairingCode').focus();
}

async function pairBridge(event) {
    event.preventDefault();
    const code = document.getElementById('pairingCode').value.trim();
    const name = document.getElementById('pairBridgeName').value.trim();
    const button = document.getElementById('pairBridgeSubmit');
    showBridgeFormError('pairBridgeError', '');
    button.disabled = true;
    try {
        const body = { pairing_code: code };
        if (name) body.name = name;
        await bridgeRequest('POST', '/bridges/pair', body);
        window.location.reload();
    } catch (err) {
        showBridgeFormError('pairBridgeError', bridgeErrorMessage(err));
    } finally {
        button.disabled = false;
    }
}

function openRenameBridgeModal(bridgeId) {
    const bridge = myBridges.find(b => b.id === bridgeId);
    if (!bridge) return;
    renamingBridgeId = bridgeId;
    document.getElementById('renameBridgeName').value = bridge.name || '';
    showBridgeFormError('renameBridgeError', '');
    openBridgeModal('renameBridgeModal');
    document.getElementById('renameBridgeName').select();
}

async function renameBridge(event) {
    event.preventDefault();
    if (!renamingBridgeId) return;
    const name = document.getElementById('renameBridgeName').value.trim();
    const button = document.getElementById('renameBridgeSubmit');
    button.disabled = true;
    try {
        await bridgeRequest('PATCH', '/bridges/' + encodeURIComponent(renamingBridgeId), { name });
        window.location.reload();
    } catch (err) {
        showBridgeFormError('renameBridgeError', bridgeErrorMessage(err));
    } finally {
        button.disabled = false;
    }
}

async function removeBridge(bridgeId) {
    const bridge = myBridges.find(b => b.id === bridgeId);
    if (!bridge) return;
    const message = bridgesText('removeConfirm', 'Remove {0}?').replace('{0}', bridge.name);
    if (!confirm(message)) return;
    try {
        await bridgeRequest('DELETE', '/bridges/' + encodeURIComponent(bridgeId));
        window.location.reload();
    } catch (err) {
        alert(bridgeErrorMessage(err));
    }
}

// Show "last seen" in the visitor's own time zone and language.
function localizeBridgeTimes() {
    const lang = document.documentElement.lang || undefined;
    document.querySelectorAll('time[data-local-time]').forEach(el => {
        const date = new Date(el.getAttribute('datetime'));
        if (!isNaN(date)) {
            el.textContent = date.toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
        }
    });
}

document.addEventListener('click', e => {
    ['pairBridgeModal', 'renameBridgeModal'].forEach(id => {
        const modal = document.getElementById(id);
        if (modal && e.target === modal) closeBridgeModal(id);
    });
});

document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    ['pairBridgeModal', 'renameBridgeModal'].forEach(id => {
        const modal = document.getElementById(id);
        if (modal && modal.style.display === 'block') closeBridgeModal(id);
    });
});

localizeBridgeTimes();
// /devices/bridges#add opens the pairing dialog (linked from brand setup guides).
if (window.location.hash === '#add') {
    openPairBridgeModal();
}
