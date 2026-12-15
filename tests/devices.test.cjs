const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'devices.js'), 'utf8');
const template = fs.readFileSync(path.join(__dirname, '..', 'templates', 'pages', 'devices.html'), 'utf8');

function loadPage(devices, groups = [], brands = [{ id: 'brand-a', name: 'Brand A' }]) {
    const elements = {};
    const radios = Array.from(template.matchAll(/<input type="radio" name="(groupDeviceTargeting|groupConcurrencyMode)" value="([^"]+)"([^>]*)>/g),
        ([, name, value, attributes]) => ({ name, value, defaultChecked: attributes.includes('checked'), checked: attributes.includes('checked') }));
    const element = id => elements[id] ||= {
        value: '',
        innerHTML: '',
        style: {},
        reset() {},
        focus() {}
    };
    const context = vm.createContext({
        console,
        alert(message) { throw new Error(message); },
        location: { search: '', reload() {} },
        URLSearchParams,
        allBrands: brands,
        myBrands: [],
        devicesI18n: new Proxy({}, { get: (_, key) => `${key}: {0}` }),
        document: {
            body: { style: {} },
            addEventListener() {},
            getElementById: element,
            querySelector: selector => {
                const match = selector.match(/^input\[name="([^"]+)"\](?:\[value="([^"]+)"\]|(:checked))$/);
                return match ? radios.find(radio => radio.name === match[1] &&
                    (match[3] ? radio.checked : radio.value === match[2])) : null;
            },
            querySelectorAll: selector => {
                const match = selector.match(/^input\[name="([^"]+)"\]$/);
                return match ? radios.filter(radio => radio.name === match[1]) : [];
            }
        }
    });
    context.window = context;
    element('groupForm').reset = () => radios.forEach(radio => { radio.checked = radio.defaultChecked; });
    const data = { mydevices: devices, mydevicegroups: groups, mybrands: [] };
    const scripts = template.slice(template.indexOf('{{define "scripts"}}'));
    for (const [, attributes, body] of scripts.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
        const id = attributes.match(/\bid="([^"]+)"/)?.[1];
        if (attributes.includes('type="application/json"')) {
            element(id).textContent = JSON.stringify(data[id]);
        } else if (attributes.includes('src="/js/devices.js"')) {
            vm.runInContext(source, context);
        } else {
            vm.runInContext(body, context);
        }
    }
    function select(name, value) {
        radios.filter(radio => radio.name === name).forEach(radio => { radio.checked = radio.value === value; });
    }
    return { context, elements, radios, select };
}

function device(id, overrides = {}) {
    return {
        id,
        name: id,
        brand: 'brand-a',
        supported_actions: ['on', 'off'],
        group_key: 'brand-a|off,on',
        device_group_id: `own-${id}`,
        ...overrides
    };
}

function row(html, id) {
    return html.match(new RegExp(`<label[^>]*>[\\s\\S]*?value="${id}"[\\s\\S]*?</label>`))?.[0];
}

test('remove and ungroup confirmations replace repeated placeholders in every locale', async () => {
    const localesPath = path.join(__dirname, '..', 'internal', 'i18n', 'locales');
    for (const file of fs.readdirSync(localesPath).filter(file => file.endsWith('.json'))) {
        const locale = JSON.parse(fs.readFileSync(path.join(localesPath, file), 'utf8'));
        const deviceName = 'Device $&';
        const groupName = 'Group $&';
        const { context } = loadPage([
            device('one', { name: deviceName, device_group_id: 'group' })
        ], [{ id: 'group', name: groupName }]);
        context.devicesI18n = {
            removeFromGroupConfirm: locale['devices.removeFromGroupConfirm'],
            ungroupConfirm: locale['devices.ungroupConfirm']
        };
        const messages = [];
        context.confirm = message => {
            messages.push(message);
            return false;
        };
        context.apiRequest = () => { throw new Error('Cancellation must not modify devices'); };
        await context.removeFromGroup('one');
        await context.ungroupGroup('group');
        assert.equal(messages[0], locale['devices.removeFromGroupConfirm']
            .split('{0}').join(deviceName).split('{1}').join(groupName), file);
        assert.equal(messages[1], locale['devices.ungroupConfirm'].split('{0}').join(groupName), file);
        for (const message of messages) assert.doesNotMatch(message, /\{\d+\}/, file);
    }
});

test('catalog registration is blocked when the brand has no device identifier fields', async () => {
    const { context, elements } = loadPage([], [], [{
        id: 'brand-a', name: 'Brand A', device_identification_required: []
    }]);
    vm.runInContext("selectedBrand = 'brand-a';", context);

    const alerts = [];
    const apiCalls = [];
    context.alert = message => alerts.push(message);
    context.apiRequest = async (...args) => apiCalls.push(args);

    await context.saveDevice({ preventDefault() {} });

    assert.equal(apiCalls.length, 0);
    assert.equal(elements.devSaveBtn.disabled, true);
    assert.match(alerts[0], /identifierRequirementsMissing/);
});

test('catalog registration is blocked when a required identifier input is missing', async () => {
    const { context, elements } = loadPage([], [], [{
        id: 'brand-a',
        name: 'Brand A',
        device_identification_required: [{
            type: 'mac_address', label: 'MAC Address', required: true
        }]
    }]);
    vm.runInContext("selectedBrand = 'brand-a';", context);

    const alerts = [];
    const apiCalls = [];
    context.alert = message => alerts.push(message);
    context.apiRequest = async (...args) => apiCalls.push(args);

    await context.saveDevice({ preventDefault() {} });

    assert.equal(apiCalls.length, 0);
    assert.equal(elements.devSaveBtn.disabled, true);
    assert.match(alerts[0], /MAC Address/);
});

test('catalog registration buttons are hidden when the brand provides no identifier configuration', () => {
    const { context } = loadPage([], [], [{
        id: 'brand-a', name: 'Brand A', device_identification_required: []
    }]);
    const button = {
        hidden: false,
        closest: () => ({ dataset: { brand: 'brand-a' } })
    };
    context.document.querySelectorAll = () => [button];

    context.updateCatalogRegistrationButtons();

    assert.equal(button.hidden, true);
});

test('the Add Device button enables only after required identifiers are entered', () => {
    const { context, elements } = loadPage([], [], [{
        id: 'brand-a',
        name: 'Brand A',
        device_identification_required: [{
            type: 'mac_address', label: 'MAC Address', required: true
        }]
    }]);
    const input = {
        dataset: { brand: 'brand-a', type: 'mac_address' },
        value: ''
    };
    const originalQuerySelectorAll = context.document.querySelectorAll;
    context.document.querySelectorAll = selector => selector === '.brand-required-fields input[data-type]'
        ? [input]
        : originalQuerySelectorAll(selector);
    vm.runInContext("selectedBrand = 'brand-a';", context);

    context.updateDeviceSaveButtonState();
    assert.equal(elements.devSaveBtn.disabled, true);

    input.value = 'aa:bb:cc:dd:ee:ff';
    context.updateDeviceSaveButtonState();
    assert.equal(elements.devSaveBtn.disabled, false);
});

function credentialBrandPage(myBrands = []) {
    const page = loadPage([], [], [{
        id: 'brand-a',
        name: 'Brand A',
        credential_fields: [
            { id: 'token', label: 'Open Token', type: 'password', help: '' },
            { id: 'device_id', label: 'Device ID (Optional)', type: 'text', help: '' }
        ],
        device_identification_required: [{ type: 'device_id', label: 'Device ID', required: true }]
    }]);
    const { context, elements } = page;
    elements.credDocsLink = { innerHTML: '', replaceChildren() {} };
    elements.credFields = { innerHTML: '', replaceChildren() {} };
    context.MY_BRANDS = {};
    for (const brand of myBrands) context.MY_BRANDS[brand.id] = brand;
    const identifierInput = { dataset: { brand: 'brand-a', type: 'device_id' }, value: '' };
    const originalQuerySelectorAll = context.document.querySelectorAll;
    context.document.querySelectorAll = selector => selector === '.brand-required-fields input[data-type]'
        ? [identifierInput]
        : originalQuerySelectorAll(selector);
    vm.runInContext("selectedBrand = 'brand-a';", context);
    context.renderCredFields('brand-a');
    return { ...page, identifierInput };
}

test('an unconnected brand requires its credentials before the device can be added', async () => {
    const { context, elements, identifierInput } = credentialBrandPage();

    assert.match(elements.credFields.innerHTML, /cred_token/);
    assert.doesNotMatch(elements.credFields.innerHTML, /cred_device_id/, 'per-device ids are not asked as brand credentials');
    assert.match(elements.credFields.innerHTML, /brandCredentialsRequiredNotice/);
    assert.equal(elements.credFieldset.style.display, 'block');

    identifierInput.value = 'C271111EC0AB';
    context.updateDeviceSaveButtonState();
    assert.equal(elements.devSaveBtn.disabled, true);

    const alerts = [];
    const apiCalls = [];
    context.alert = message => alerts.push(message);
    context.apiRequest = async (...args) => { apiCalls.push(args); return {}; };
    await context.saveDevice({ preventDefault() {} });
    assert.equal(apiCalls.length, 0);
    assert.match(alerts[0], /Open Token/);

    elements.cred_token.value = 'secret-token';
    context.updateDeviceSaveButtonState();
    assert.equal(elements.devSaveBtn.disabled, false);

    context.document.getElementById('devProduct').value = 'brand-a-model';
    await context.saveDevice({ preventDefault() {} });
    const created = apiCalls.find(([method, url]) => method === 'POST' && url === '/devices');
    assert.ok(created, 'device is created');
    assert.deepEqual(JSON.parse(JSON.stringify(created[2].credentials)), { token: 'secret-token' });
    assert.deepEqual(JSON.parse(JSON.stringify(created[2].device_identifier)), { device_id: 'C271111EC0AB' });
});

test('a connected brand does not ask for credentials again', () => {
    const { context, elements, identifierInput } = credentialBrandPage([{ id: 'brand-a', is_connected: true }]);
    elements.brandCredentialsConnected = { style: {} };

    assert.equal(elements.credFieldset.style.display, 'none');
    identifierInput.value = 'C271111EC0AB';
    context.updateDeviceSaveButtonState();
    assert.equal(elements.devSaveBtn.disabled, false);
});

test('new group lists all same-brand, same-capability devices after page initialization', () => {
    const { context, elements } = loadPage([
        device('anchor'),
        device('compatible', { group_key: '', supported_actions: ['off', 'on', 'on'] }),
        device('other-brand', { brand: 'brand-b', group_key: 'brand-b|off,on' }),
        device('other-actions', { group_key: 'brand-a|brightness' }),
        device('custom', { brand: 'custom', group_key: '', supported_actions: ['on', 'off'] })
    ]);
    context.openGroupModal('', 'anchor');
    const html = elements.groupDeviceList.innerHTML;
    assert.match(html, /value="anchor" checked/);
    assert.match(html, /value="compatible"/);
    assert.doesNotMatch(html, /value="compatible" checked/);
    assert.doesNotMatch(html, /value="(?:other-brand|other-actions|custom)"/);
    assert.match(elements.groupCompatNote.innerHTML, /Brand A/);
    assert.equal(elements.groupModal.style.display, 'block');
});

test('editing a group checks existing members and offers compatible devices from other groups', () => {
    const { context, elements } = loadPage([
        device('member-one', { device_group_id: 'group' }),
        device('member-two', { device_group_id: 'group' }),
        device('incompatible-member', { device_group_id: 'group', group_key: 'brand-b|off,on', brand: 'brand-b' }),
        device('standalone'),
        device('other-one', { device_group_id: 'other-group' }),
        device('other-two', { device_group_id: 'other-group' }),
        device('excluded', { group_key: 'brand-a|brightness' })
    ], [
        { id: 'group', name: 'Current group', device_targeting: 'ROUND_ROBIN', concurrency_mode: 'queued' },
        { id: 'other-group', name: 'Other group', device_targeting: 'ALL', concurrency_mode: 'exclusive' }
    ]);
    context.openGroupModal('group');
    const html = elements.groupDeviceList.innerHTML;
    for (const id of ['member-one', 'member-two', 'incompatible-member']) {
        assert.match(html, new RegExp(`value="${id}" checked`));
    }
    assert.match(row(html, 'incompatible-member'), /groupIncompatibleMember/);
    for (const id of ['standalone', 'other-one', 'other-two']) {
        assert.match(html, new RegExp(`value="${id}"`));
        assert.doesNotMatch(html, new RegExp(`value="${id}" checked`));
    }
    assert.match(row(html, 'other-one'), /Other group/);
    assert.doesNotMatch(html, /value="excluded"/);
    assert.equal(elements.groupName.value, 'Current group');
});

test('group modal restores both independent modes and resets defaults for a new group', () => {
    for (const deviceTargeting of ['ALL', 'ROUND_ROBIN', 'USER_AFFINITY']) {
        for (const concurrencyMode of ['exclusive', 'queued']) {
            const { context, radios } = loadPage([
                device('one', { device_group_id: 'group' }),
                device('two', { device_group_id: 'group' })
            ], [{ id: 'group', name: 'Group', device_targeting: deviceTargeting, concurrency_mode: concurrencyMode }]);
            context.openGroupModal('group');
            assert.equal(radios.find(radio => radio.name === 'groupDeviceTargeting' && radio.checked).value, deviceTargeting);
            assert.equal(radios.find(radio => radio.name === 'groupConcurrencyMode' && radio.checked).value, concurrencyMode);
            context.openGroupModal('', 'one');
            assert.equal(radios.find(radio => radio.name === 'groupDeviceTargeting' && radio.checked).value, 'ALL');
            assert.equal(radios.find(radio => radio.name === 'groupConcurrencyMode' && radio.checked).value, 'exclusive');
        }
    }
});

test('creating, reusing an implicit group, and editing send the renamed modes for every combination', async () => {
    for (const mode of ['create', 'reuse', 'edit']) {
        for (const deviceTargeting of ['ALL', 'ROUND_ROBIN', 'USER_AFFINITY']) {
            for (const concurrencyMode of ['exclusive', 'queued']) {
                const existingGroupId = mode === 'edit' ? 'existing' : mode === 'reuse' ? 'own-one' : '';
                const devices = [
                    device('one', { device_group_id: existingGroupId }),
                    device('two', { device_group_id: mode === 'edit' ? existingGroupId : '' })
                ];
                const { context, elements, select } = loadPage(devices, mode === 'edit' ? [{
                    id: 'existing', name: 'Group', device_targeting: 'ALL', concurrency_mode: 'exclusive'
                }] : []);
                context.openGroupModal(mode === 'edit' ? existingGroupId : '', 'one');
                elements.groupName.value = 'Updated group';
                select('groupDeviceTargeting', deviceTargeting);
                select('groupConcurrencyMode', concurrencyMode);
                context.document.querySelectorAll = () => devices.map(dev => ({ value: dev.id }));
                const calls = [];
                context.apiRequest = async (method, url, body) => {
                    calls.push({ method, url, body });
                    return { id: 'created' };
                };
                await context.saveGroup({ preventDefault() {} });
                assert.equal(calls[0].method, mode === 'create' ? 'POST' : 'PATCH');
                assert.equal(calls[0].url, mode === 'create' ? '/device-groups' : `/device-groups/update?id=${existingGroupId}`);
                assert.deepEqual(JSON.parse(JSON.stringify(calls[0].body)), {
                    name: 'Updated group', device_targeting: deviceTargeting, concurrency_mode: concurrencyMode
                });
            }
        }
    }
});

test('implicit single-device groups use explicit defaults and name-only updates preserve modes', async () => {
    const { context } = loadPage([device('one', { device_group_id: 'old-group' })]);
    const calls = [];
    context.apiRequest = async (method, url, body) => {
        calls.push({ method, url, body });
        return { id: 'new-group' };
    };
    await context.giveDeviceOwnGroup('one', 'One');
    assert.deepEqual(JSON.parse(JSON.stringify(calls[0].body)), {
        name: 'One', device_targeting: 'ALL', concurrency_mode: 'exclusive'
    });
    await context.tidyGroupAfterLeave('new-group');
    assert.deepEqual(JSON.parse(JSON.stringify(calls[2].body)), { name: 'one' });
});

test('saving requires both mode selections', async () => {
    const { context, elements, select } = loadPage([device('one'), device('two')]);
    context.openGroupModal('', 'one');
    elements.groupName.value = 'Group';
    select('groupDeviceTargeting', '');
    await assert.rejects(context.saveGroup({ preventDefault() {} }), /groupModesRequired/);
});

test('all locales contain the new group controls and no misleading legacy descriptions', () => {
    const localesPath = path.join(__dirname, '..', 'internal', 'i18n', 'locales');
    const keys = Array.from(template.matchAll(/devices\.(group(?:DeviceTargeting|Targeting\w+|Concurrency\w+))/g), match => `devices.${match[1]}`);
    keys.push('devices.groupModesRequired');
    for (const file of fs.readdirSync(localesPath).filter(file => file.endsWith('.json'))) {
        const locale = JSON.parse(fs.readFileSync(path.join(localesPath, file), 'utf8'));
        for (const key of keys) assert.ok(locale[key], `${file}: missing ${key}`);
        assert.equal(locale['devices.groupOptionSequentialDesc'], undefined);
        assert.equal(locale['devices.groupOptionQueueDesc'], undefined);
    }
});

test('new group reports when there is no compatible peer', () => {
    const { context, elements } = loadPage([
        device('anchor'),
        device('different', { group_key: 'brand-a|brightness' })
    ]);
    context.openGroupModal('', 'anchor');
    assert.match(elements.groupDeviceList.innerHTML, /groupNoCompatibleDevices/);
    assert.doesNotMatch(elements.groupDeviceList.innerHTML, /type="checkbox"/);
});

test('brand device types from discovery are translated, with readable fallbacks', () => {
    const { context } = loadPage([]);
    const en = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'internal', 'i18n', 'locales', 'en.json'), 'utf8'));
    context.devicesI18n = Object.fromEntries(Object.entries(en)
        .filter(([key]) => key.startsWith('devices.'))
        .map(([key, value]) => [key.slice('devices.'.length), value]));
    const t = type => vm.runInContext(`localizedDeviceType(${JSON.stringify(type)})`, context);

    assert.equal(t('devices.types.light'), 'Light');
    assert.equal(t('devices.types.socket'), 'Plug');
    assert.equal(t('devices.types.air_purifier'), 'Air purifier');
    assert.equal(t('devices.types.box'), 'Other');
    assert.equal(t('Air Conditioner'), 'Air conditioner');
    assert.equal(t('DIY TV'), 'TV');
    assert.equal(t('penlightwaver'), 'Penlight waver');
    assert.equal(t('devices.types.foo_bar'), 'Foo bar');
    assert.equal(t('Plug Mini (US)'), 'Plug Mini (US)');
    assert.equal(t('LIFX A19'), 'LIFX A19');
    assert.equal(t(''), '');
    assert.equal(t(undefined), '');
});

test('every device type key used by discovery exists in all locales', () => {
    const keys = [...new Set(Object.values(vm.runInContext('DEVICE_TYPE_KEYS', loadPage([]).context)))];
    for (const locale of ['en', 'ja', 'zh', 'ko', 'de', 'fr', 'es']) {
        const strings = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'internal', 'i18n', 'locales', `${locale}.json`), 'utf8'));
        for (const key of keys) assert.ok(strings[`devices.types.${key}`], `${locale}: devices.types.${key}`);
    }
});

test('Test button opens the template test modal, not the legacy supported_actions test', () => {
    assert.match(template, /class="action-btn test" onclick="openDeviceTestModal\('\{\{\$device\.ID\}\}'\)"/);
    assert.doesNotMatch(template, /onclick="testDevice\(/);
});

test('device test templates use the device model, falling back to the brand when the model is unknown', async () => {
    const { context } = loadPage([device('d1')]);
    context.API_BASE = '/api'; // defined by auth.js on the real page
    const calls = [];
    const respond = {};
    context.fetch = async url => {
        calls.push(url);
        const status = respond[url] ?? 200;
        return { ok: status === 200, status, json: async () => [{ id: url }], text: async () => 'x' };
    };
    const linked = await context.fetchDeviceActionTemplates({ brand: 'govee', product_id: 'p1' });
    assert.deepEqual(calls, ['/api/device-templates?product_id=p1']);
    assert.equal(linked[0].id, calls[0]);

    calls.length = 0;
    respond['/api/device-templates?product_id=gone'] = 404;
    await context.fetchDeviceActionTemplates({ brand: 'govee', product_id: 'gone' });
    assert.deepEqual(calls, ['/api/device-templates?product_id=gone', '/api/device-templates?brand=govee']);

    calls.length = 0;
    respond['/api/device-templates?product_id=err'] = 500;
    await assert.rejects(context.fetchDeviceActionTemplates({ brand: 'govee', product_id: 'err' }));
    assert.deepEqual(calls, ['/api/device-templates?product_id=err']);
});

test('each brand catalog partial is rendered only once on the devices page', () => {
    // A second copy of a partial (e.g. in the "Discover more" rows) redeclares its
    // top-level const state and reuses its element IDs, so the Add Device modal copy
    // never loads products and shows no "I own this device" buttons.
    const renders = template.match(/\{\{renderCatalog\b/g) || [];
    assert.equal(renders.length, 1);
    assert.match(template, /id="brandAccordion"[\s\S]*\{\{renderCatalog \$brandId/);
});

test('Discover more opens the Add Device modal with that brand expanded', () => {
    const { context, elements } = loadPage([]);
    const toggled = [];
    const makeItem = brandId => {
        const item = {
            dataset: { brandId },
            classList: { contains: () => false },
            scrolled: false,
            scrollIntoView() { this.scrolled = true; }
        };
        item.querySelector = () => ({ brand: brandId });
        return item;
    };
    const items = [makeItem('govee'), makeItem('lifx')];
    context.document.querySelectorAll = selector =>
        selector === '#brandAccordion .accordion-item[data-brand-id]' ? items : [];
    context.toggleAccordion = header => toggled.push(header.brand);
    context.showStep = () => {};
    context.updateDeviceSaveButtonState = () => {};
    elements.backToSelectionButton = { style: {} };
    elements.deviceModal = { style: {} };

    context.openAddModalForBrand('lifx');

    assert.equal(elements.deviceModal.style.display, 'block');
    assert.deepEqual(toggled, ['lifx']);
    assert.equal(items[1].scrolled, true);
    assert.equal(items[0].scrolled, false);
});

test('group compatibility uses product capabilities, not the legacy supported_actions', () => {
    // The catalog batch gives every product the same supported_actions, so a
    // plug and a color strip of one brand must still not be grouped.
    const { context, elements } = loadPage([
        device('strip', { group_key: '', capabilities: ['power', 'brightness', 'color'] }),
        device('strip-2', { group_key: '', capabilities: ['color', 'power', 'brightness'] }),
        device('plug', { group_key: '', capabilities: ['power'] }),
        device('legacy', { group_key: '' })
    ]);
    context.openGroupModal('', 'strip');
    const html = elements.groupDeviceList.innerHTML;
    assert.match(html, /value="strip-2"/);
    assert.doesNotMatch(html, /value="(?:plug|legacy)"/);
    assert.equal(context.deviceGroupKey('brand-a', context.deviceGroupActions({ supported_actions: ['on', 'off'] })), 'brand-a|off,on');
});
