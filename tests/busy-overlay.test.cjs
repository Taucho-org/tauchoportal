const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'busy-overlay.js'), 'utf8');

function element() {
    const children = new Map();
    return {
        hidden: false,
        textContent: '',
        attributes: {},
        setAttribute(name, value) { this.attributes[name] = value; },
        querySelector(selector) {
            if (!children.has(selector)) children.set(selector, { hidden: false, textContent: '' });
            return children.get(selector);
        },
        set innerHTML(_) {},
        children
    };
}

function load(messages) {
    const timers = [];
    const bodyClasses = new Set();
    let overlay = null;
    const context = vm.createContext({
        window: { _i18nMsg: messages || {} },
        document: {
            createElement() { overlay = element(); return overlay; },
            body: {
                appendChild() {},
                classList: { add: c => bodyClasses.add(c), remove: c => bodyClasses.delete(c) }
            }
        },
        setTimeout(fn, ms) { timers.push({ fn, ms, cleared: false }); return timers.length; },
        clearTimeout(id) { if (timers[id - 1]) timers[id - 1].cleared = true; }
    });
    vm.runInContext(source, context);
    const fire = maxMs => timers.filter(t => !t.cleared && t.ms <= maxMs && !t.fired).forEach(t => { t.fired = true; t.fn(); });
    return { busy: context.window.TauchoBusy, overlay: () => overlay, fire, bodyClasses };
}

test('overlay waits before showing, so fast calls do not flash it', async () => {
    const { busy, overlay, fire, bodyClasses } = load();
    busy.show({ key: 'loading.discover', brand: 'Govee' });
    assert.equal(overlay().hidden, true);
    assert.equal(overlay().querySelector('.busy-overlay-message').textContent, 'Getting your devices from Govee…');
    fire(300);
    assert.equal(overlay().hidden, false);
    assert.ok(bodyClasses.has('busy-overlay-open'));
    assert.equal(overlay().querySelector('.busy-overlay-slow').hidden, true);
    fire(8000);
    assert.equal(overlay().querySelector('.busy-overlay-slow').hidden, false);
    busy.hide();
    assert.equal(overlay().hidden, true);
    assert.equal(bodyClasses.has('busy-overlay-open'), false);
});

test('nested calls keep the overlay until the last one settles', async () => {
    const { busy, overlay, fire } = load({ 'loading.test': 'テスト中…' });
    busy.show({ key: 'loading.import' });
    busy.show({ key: 'loading.test' });
    assert.equal(overlay().querySelector('.busy-overlay-message').textContent, 'テスト中…');
    fire(300);
    busy.hide();
    assert.equal(overlay().hidden, false);
    busy.hide();
    assert.equal(overlay().hidden, true);
    busy.hide(); // extra hide is harmless
    busy.show();
    assert.equal(overlay().querySelector('.busy-overlay-message').textContent, 'Please wait…');
});

test('run hides the overlay when the call fails', async () => {
    const { busy, overlay, fire } = load();
    const pending = busy.run(async () => { fire(300); throw new Error('boom'); }, { brand: 'SwitchBot' });
    await assert.rejects(pending, /boom/);
    assert.equal(overlay().hidden, true);
    assert.equal(await busy.run(() => 42), 42);
});

test('every locale has the overlay strings', () => {
    const dir = path.join(__dirname, '..', 'internal', 'i18n', 'locales');
    const keys = ['default', 'brand', 'discover', 'import', 'test', 'connect', 'slow'].map(k => `loading.${k}`);
    for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.json'))) {
        const messages = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
        for (const key of keys) assert.ok(messages[key], `${file} lacks ${key}`);
    }
});
