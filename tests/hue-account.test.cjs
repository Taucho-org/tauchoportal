const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const root = path.join(__dirname, '..');
const hueAccountSource = fs.readFileSync(path.join(root, 'public', 'js', 'hue-account.js'), 'utf8');
const brandSettingsSource = fs.readFileSync(path.join(root, 'public', 'js', 'brand-settings.js'), 'utf8');
const locale = lang => JSON.parse(fs.readFileSync(path.join(root, 'internal', 'i18n', 'locales', `${lang}.json`), 'utf8'));
const english = locale('en');

const { startHueAccountConnect, hueAccountResult } = require(path.join(root, 'public', 'js', 'hue-account.js'));

test('Connect Hue account asks the API for the Hue sign-in and goes there', async () => {
    const calls = [];
    const visited = [];
    const url = await startHueAccountConnect({
        fetch: async (requestUrl, options) => {
            calls.push({ requestUrl, options });
            return { ok: true, status: 200, json: async () => ({ auth_url: 'https://api.meethue.com/v2/oauth2/authorize?client_id=c&state=s', state: 's' }) };
        },
        go: target => visited.push(target)
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].requestUrl, '/api/auth/brand/hue/oauth-start');
    assert.equal(calls[0].options.credentials, 'include');
    assert.deepEqual(visited, ['https://api.meethue.com/v2/oauth2/authorize?client_id=c&state=s']);
    assert.equal(url, visited[0]);
});

test('Connect Hue account reports a server without Hue app keys and stays on the page', async () => {
    const visited = [];
    await assert.rejects(
        startHueAccountConnect({
            fetch: async () => ({ ok: false, status: 503, json: async () => ({ error: 'not configured', error_code: 'hue_cloud_not_configured' }) }),
            go: target => visited.push(target)
        }),
        error => error.code === 'not_configured' && error.status === 503
    );
    assert.deepEqual(visited, []);
});

test('Connect Hue account reports a network failure as failed', async () => {
    await assert.rejects(
        startHueAccountConnect({ fetch: async () => { throw new Error('offline'); }, go: () => assert.fail('must not navigate') }),
        error => error.code === 'failed'
    );
});

test('reads the Hue sign-in result the API callback puts in the URL', () => {
    assert.equal(hueAccountResult(''), null);
    assert.equal(hueAccountResult('?connected=govee'), null);
    assert.deepEqual(hueAccountResult('?hue_cloud=connected'), { connected: true, error: '' });
    assert.deepEqual(hueAccountResult('?hue_cloud=error&hue_error=bridge'), { connected: false, error: 'bridge' });
    assert.deepEqual(hueAccountResult('?hue_cloud=error&hue_error=something-new'), { connected: false, error: 'failed' });
});

// Brand settings page in a VM with the Hue helper loaded, as the page does.
function loadBrandSettings(search, messages) {
    const documentListeners = {};
    const toasts = [];
    const replaced = [];
    const element = id => ({
        id, value: '', textContent: '', disabled: false, style: {}, listeners: {},
        addEventListener(type, fn) { this.listeners[type] = fn; },
        appendChild() {}, focus() {}, classList: { add() {}, remove() {} }, remove() {}
    });
    const document = {
        addEventListener(type, fn) { (documentListeners[type] ||= []).push(fn); },
        getElementById: element,
        querySelectorAll() { return []; },
        querySelector() { return null; },
        createElement: element,
        body: { appendChild(node) { toasts.push(node.textContent); } }
    };
    const window = { _allBrands: [], _i18nMsg: messages, location: { search, reload() {} } };
    const context = vm.createContext({
        AbortController, document, window, URLSearchParams,
        fetch: async () => assert.fail('no request expected'),
        history: { replaceState(_s, _t, url) { replaced.push(url); } },
        setTimeout() {}
    });
    vm.runInContext(hueAccountSource, context);
    vm.runInContext(brandSettingsSource, context);
    for (const fn of documentListeners.DOMContentLoaded || []) fn();
    return { toasts, replaced, window };
}

test('Brand settings shows the Hue result after the sign-in and cleans the URL', () => {
    const connected = loadBrandSettings('?hue_cloud=connected', english);
    assert.deepEqual(connected.toasts, [english['brandSettings.hueAccount.connected']]);
    assert.deepEqual(connected.replaced, ['/brand-settings']);

    const bridge = loadBrandSettings('?hue_cloud=error&hue_error=bridge', english);
    assert.deepEqual(bridge.toasts, [english['brandSettings.hueAccount.bridge']]);

    const notConfigured = loadBrandSettings('?hue_cloud=error&hue_error=not_configured', english);
    assert.deepEqual(notConfigured.toasts, [english['brandSettings.hueAccount.notConfigured']]);
});

test('every locale translates the Hue account texts', () => {
    const keys = Object.keys(english).filter(key =>
        key.startsWith('brandSettings.hueAccount.') || key.startsWith('devices.viaHueAccount') ||
        ['catalog.hue.hueBridgeBannerTitle', 'catalog.hue.hueBridgeBannerText', 'catalog.hue.connectAccount',
         'catalog.hue.needsHueBridge', 'catalog.hue.needsHueBridgeHint', 'catalog.hue.connectUnavailable',
         'catalog.hue.connectFailed'].includes(key));
    assert.ok(keys.length >= 18, `expected the Hue account keys in en.json, found ${keys.length}`);
    for (const lang of ['ja', 'de', 'fr', 'es', 'zh', 'ko']) {
        const messages = locale(lang);
        for (const key of keys) {
            assert.ok(typeof messages[key] === 'string' && messages[key].trim() !== '', `${lang} is missing ${key}`);
            assert.notEqual(messages[key], english[key], `${lang} ${key} is not translated`);
        }
    }
});
