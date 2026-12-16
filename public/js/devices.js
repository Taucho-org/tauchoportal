// =============================================
// Option B: Devices Enhanced Layout
// =============================================

// Navigate to Brand Settings page
function goToBrandSettings() {
    window.location.href = '/brand-settings';
}

// =============================================
// Utility Functions
// =============================================
function escapeJsString(str) {
    return str.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
}

function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

// Device types as brands report them during discovery, mapped to devices.types.* keys.
// Govee sends "devices.types.<kind>", SwitchBot IR remotes send words like "Air Conditioner"
// (optionally "DIY ..."), Unicorn sends "penlightwaver", Wyze sends "MeshLight", Hubspace sends "power-outlet". Keys are compared without
// spaces, dots, underscores or hyphens.
const DEVICE_TYPE_KEYS = {
    light: 'light', lights: 'light', bulb: 'light', lamp: 'light',
    plug: 'plug', outlet: 'plug', socket: 'plug',
    switch: 'switch', sensor: 'sensor', camera: 'camera',
    appliance: 'appliance', fan: 'fan', thermostat: 'thermostat', speaker: 'speaker',
    airpurifier: 'air_purifier', heater: 'heater', humidifier: 'humidifier',
    dehumidifier: 'dehumidifier', thermometer: 'thermometer', icemaker: 'ice_maker',
    aromadiffuser: 'aroma_diffuser', kettle: 'kettle',
    airconditioner: 'air_conditioner', tv: 'tv', projector: 'projector',
    settopbox: 'set_top_box', box: 'other', streamer: 'streamer', dvd: 'dvd_player',
    waterheater: 'water_heater', robotvacuumcleaner: 'robot_vacuum', robotvacuum: 'robot_vacuum',
    penlightwaver: 'penlight_waver', crackerpopper: 'cracker_popper',
    // Wyze product_type values
    meshlight: 'light', lightstrip: 'light', outdoorplug: 'plug',
    // Hubspace (Afero) device classes
    poweroutlet: 'plug', landscapetransformer: 'plug',
    other: 'other', others: 'other'
};

function localizedDeviceType(type) {
    const raw = String(type ?? '').trim();
    if (!raw) return '';
    const base = raw.replace(/^devices\.types\./i, '').replace(/^diy\s+/i, '');
    const key = DEVICE_TYPE_KEYS[base.toLowerCase().replace(/[\s._-]+/g, '')];
    const translated = key && devicesI18n[`types.${key}`];
    if (translated) return translated;
    // Unknown machine keys such as "devices.types.foo_bar" become "Foo bar".
    // Readable names (SwitchBot "Plug Mini (US)", LIFX "LIFX A19") stay as the brand wrote them.
    if (/^[a-z0-9]+([._-][a-z0-9]+)*$/.test(raw) && /[._]/.test(raw)) {
        const words = raw.split('.').pop().replace(/[_-]+/g, ' ');
        return words.charAt(0).toUpperCase() + words.slice(1);
    }
    return raw;
}

// Runs a slow call to a brand service under the page-level waiting overlay
// (public/js/busy-overlay.js).
function withBusyOverlay(task, options) {
    return window.TauchoBusy ? window.TauchoBusy.run(task, options) : task();
}

function brandDisplayName(brandId) {
    return (window.BRANDS || []).find(brand => brand.id === brandId)?.name || brandId;
}

async function apiRequest(method, path, body) {
    const opts = { method, credentials: 'include', headers: {} };
    if (body) {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(body);
    }
    const r = await fetch(API_BASE + path, opts);
    if (!r.ok) {
        const tx = await r.text();
        const error = new Error(tx || r.status);
        error.status = r.status;
        throw error;
    }
    return r.status === 204 ? null : r.json();
}

async function loadDeviceProductThumbnails() {
    const imagesByProduct = new Map();
    document.querySelectorAll('.device-product-thumbnail[data-product-id]').forEach(image => {
        const productId = image.dataset.productId;
        if (!productId || image.dataset.brand === 'custom') return;
        if (!imagesByProduct.has(productId)) imagesByProduct.set(productId, []);
        imagesByProduct.get(productId).push(image);
    });

    await Promise.all(Array.from(imagesByProduct, async ([productId, images]) => {
        try {
            const product = await apiRequest(
                'GET',
                `/catalog/products/get?id=${encodeURIComponent(productId)}`
            );
            const thumbnailUrl = product?.thumbnail_url;
            if (typeof thumbnailUrl !== 'string' || !thumbnailUrl.trim()) return;
            images.forEach(image => {
                image.src = thumbnailUrl;
            });
        } catch (error) {
            console.warn(`Failed to load thumbnail for product ${productId}:`, error);
        }
    }));
}

let activeTestDeviceId = null;
let activeTestDevice = null;
let activeTestTemplates = [];
let activeTestRequestId = 0;

// Action templates for one device. Same rule as the condition editor
// (public/js/condition.js fetchTemplatesForDevice): the templates linked to the
// device's model, or the brand's templates when the model is not in the catalog.
async function fetchDeviceActionTemplates(device) {
    if (device.product_id) {
        try {
            return await apiRequest(
                'GET',
                `/device-templates?product_id=${encodeURIComponent(device.product_id)}`
            );
        } catch (error) {
            if (error.status !== 404) throw error;
        }
    }
    if (!device.brand) return [];
    return apiRequest('GET', `/device-templates?brand=${encodeURIComponent(device.brand)}`);
}

async function openDeviceTestModal(deviceId) {
    const device = window.MY_DEVICES.find(item => item.id === deviceId);
    if (!device) return;
    if (device.requires_bridge) {
        alert(devicesI18n['needsBridgeHint']);
        return;
    }
    if (!device.is_configured && device.brand !== 'taucho') {
        alert(devicesI18n['completeSetupBeforeTest']);
        return;
    }

    activeTestDeviceId = deviceId;
    const requestId = ++activeTestRequestId;
    activeTestDevice = null;
    activeTestTemplates = [];
    const modal = document.getElementById('deviceTestModal');
    const select = document.getElementById('testTemplateSelect');
    const placeholder = select.options[0];
    select.replaceChildren(placeholder);
    document.getElementById('testTemplateFields').replaceChildren();
    document.getElementById('runDeviceTestButton').disabled = true;
    select.disabled = true;
    let hasTemplates = false;
    modal.style.display = 'block';
    document.body.style.overflow = 'hidden';

    try {
        const deviceDetails = await apiRequest(
            'GET',
            `/devices/get?id=${encodeURIComponent(device.id)}`
        );
        if (activeTestRequestId !== requestId) return;
        const detailIdentifiers = deviceDetails.device_identifier || {};
        const legacyIdentifiers = deviceDetails.device_identification || {};
        const listIdentifiers = device.device_identifier || {};
        const deviceIdentifiers = Object.keys(detailIdentifiers).length
            ? detailIdentifiers
            : Object.keys(legacyIdentifiers).length
                ? legacyIdentifiers
                : listIdentifiers;
        activeTestDevice = {
            ...device,
            ...deviceDetails,
            device_identifier: deviceIdentifiers
        };
    } catch (error) {
        if (activeTestRequestId !== requestId) return;
        console.error(devicesI18n['failedLoadDetails'], error);
        alert(devicesI18n['failedLoadDetails'] + ' ' + error.message);
        closeDeviceTestModal();
        return;
    }

    try {
        const templates = await fetchDeviceActionTemplates(device);
        if (activeTestRequestId !== requestId) return;

        if (!Array.isArray(templates) || templates.length === 0) {
            const option = document.createElement('option');
            option.textContent = devicesI18n['noTemplatesAvailable'];
            option.disabled = true;
            select.append(option);
            return;
        }

        activeTestTemplates = templates;
        templates.forEach(template => {
            const option = document.createElement('option');
            option.value = template.id;
            option.textContent = template.template_name;
            select.append(option);
        });
        hasTemplates = true;
    } catch (error) {
        if (activeTestRequestId !== requestId) return;
        if (error.status === 404) {
            const option = document.createElement('option');
            option.textContent = devicesI18n['noTemplatesAvailable'];
            option.disabled = true;
            select.append(option);
        } else {
            console.error(devicesI18n['failedLoadTemplates'], error);
            alert(devicesI18n['failedLoadTemplates'] + ' ' + error.message);
        }
    } finally {
        if (activeTestRequestId === requestId) {
            select.disabled = !hasTemplates;
        }
    }
}

function closeDeviceTestModal() {
    document.getElementById('deviceTestModal').style.display = 'none';
    document.body.style.overflow = 'auto';
    activeTestDeviceId = null;
    activeTestDevice = null;
    activeTestTemplates = [];
    activeTestRequestId++;
}

function normalizeTestParameterName(name) {
    return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

// Device placeholders (device_id, model_id...) the template needs, taken from the
// device's own identifiers. The API fills these too; sending them keeps Test
// working against an API that does not yet.
const TEST_IDENTIFIER_ALIASES = {
    device_id: ['device_id', 'deviceId', 'device', 'id'],
    model_id: ['model_id', 'sku', 'model', 'model_name']
};

function deviceTestIdentifierParams(device, template) {
    const identifiers = device?.device_identifier || {};
    const actionNames = new Set(TauchoTemplateParams.actionParameterNames(template));
    const params = {};
    (template.device_identify_parameters || []).forEach(name => {
        if (actionNames.has(name)) return;
        const keys = TEST_IDENTIFIER_ALIASES[name] || [name];
        const key = keys.find(candidate => identifiers[candidate] != null && String(identifiers[candidate]).trim() !== '');
        if (key) params[name] = identifiers[key];
    });
    return params;
}

function renderTestTemplateFields() {
    const templateId = document.getElementById('testTemplateSelect').value;
    const template = activeTestTemplates.find(item => String(item.id) === templateId);
    const fieldsContainer = document.getElementById('testTemplateFields');
    const runButton = document.getElementById('runDeviceTestButton');
    fieldsContainer.replaceChildren();
    runButton.disabled = !template;
    if (!template || !activeTestDevice) return;

    TauchoTemplateParams.actionParameterNames(template).forEach(name => {
        const group = document.createElement('div');
        group.className = 'form-group';

        const label = document.createElement('label');
        label.htmlFor = `testParam_${name}`;
        label.textContent = TauchoTemplateParams.fieldLabel(template, name);
        const unit = TauchoTemplateParams.unitOf(template, name);
        if (unit && TauchoTemplateParams.fieldType(template, name) !== 'slider') {
            label.textContent += ` (${unit})`;
        }
        group.append(label);

        const { control, input } = TauchoTemplateParams.createInput(template, name);
        input.id = `testParam_${name}`;
        input.required = !TauchoTemplateParams.isOptional(template, name) && input.type !== 'checkbox';
        input.addEventListener('input', () => {
            input.setCustomValidity('');
            if (!input.validity.valid) input.setCustomValidity(devicesI18n['invalidTestParameter']);
        });
        input.addEventListener('invalid', () => {
            input.setCustomValidity(input.validity.valueMissing
                ? devicesI18n['requiredTestParameter']
                : devicesI18n['invalidTestParameter']);
        });
        group.append(control);

        const help = TauchoTemplateParams.uiField(template, name)?.help;
        if (help) {
            const small = document.createElement('small');
            small.className = 'form-help';
            small.textContent = help;
            group.append(small);
        }
        fieldsContainer.append(group);
    });
}

async function runDeviceTest() {
    const device = activeTestDevice;
    const templateId = document.getElementById('testTemplateSelect').value;
    const template = activeTestTemplates.find(item => String(item.id) === templateId);
    const form = document.getElementById('testTemplateFields');
    const button = document.getElementById('runDeviceTestButton');
    if (!device || !template) return;
    const invalidInput = form.querySelector(':invalid');
    if (invalidInput) {
        invalidInput.reportValidity();
        return;
    }

    const params = deviceTestIdentifierParams(device, template);
    form.querySelectorAll('[data-parameter]').forEach(input => {
        const name = input.dataset.parameter;
        const value = TauchoTemplateParams.readValue(template, name, input);
        if (value !== '' && value != null && !Number.isNaN(value)) params[name] = value;
    });

    button.disabled = true;
    try {
        const response = await withBusyOverlay(
            () => apiRequest('POST', `/devices/test?id=${encodeURIComponent(device.id)}`, {
                template_id: Number(template.id),
                action: template.template_name || '',
                params
            }),
            { key: 'loading.test', brand: brandDisplayName(device.brand) }
        );
        alert(response?.message || devicesI18n['testCommandSent'].replace('{0}', device.name));
        closeDeviceTestModal();
    } catch (error) {
        const errorText = String(error.message);
        if (error.status === 409 && errorText.includes('needs_taucho_bridge')) {
            alert(devicesI18n['needsBridgeHint']);
        } else if (error.status === 503 && errorText.includes('bridge_offline')) {
            alert(devicesI18n['bridgeOffline']);
        } else if (error.status === 503 && errorText.includes('bridge_timeout')) {
            alert(devicesI18n['bridgeTimeout']);
        } else {
            alert(devicesI18n['testFailed'] + error.message);
        }
    } finally {
        if (activeTestDeviceId === device.id) button.disabled = false;
    }
}

async function loadProductsForBrand(brandId) {
    // All products are pre-loaded from server on page load
    // This function is deprecated, kept for backward compatibility
    // If a brand's products are not yet loaded, they will be when user clicks accordion
    return [];
}

// Products are loaded on-demand via loadProductsForBrand() to minimize bandwidth
// Render (Simplified)
// =============================================
let activeFilter = 'all';

function filterByBrand(brandId, btn) {
    activeFilter = brandId;
    document.querySelectorAll('.filter-tab').forEach(tb => tb.classList.remove('active'));
    btn.classList.add('active');
    
    // Show/hide device cards based on filter
    document.querySelectorAll('.device-card').forEach(card => {
        const cardBrand = card.dataset.brand;
        card.style.display = (brandId === 'all' || cardBrand === brandId) ? 'block' : 'none';
    });
}

// =============================================
// Modal
// =============================================
let selectedBrand = null;
let editingId = null;
// Group to pre-select in the device form (e.g. when adding a device from a group section)
let pendingGroupId = '';

// What decides a device's actions: its product's capabilities (template categories), or the legacy
// supported_actions when the product has none. Must stay in sync with controller.DeviceGroupActions.
function deviceGroupActions(device) {
    if (!device) return [];
    if (Array.isArray(device.capabilities) && device.capabilities.length) return device.capabilities;
    return device.supported_actions;
}

// Devices can be grouped only with devices of the same brand having exactly the same actions
// (pass deviceGroupActions(device)). Must stay in sync with controller.DeviceGroupKey (internal/controller/template.go).
function deviceGroupKey(brand, supportedActions) {
    if (!brand || brand === 'custom' || !Array.isArray(supportedActions)) return '';
    const actions = Array.from(new Set(supportedActions.filter(a => a))).sort();
    return actions.length ? `${brand}|${actions.join(',')}` : '';
}

// Restricts the device form's group options to compatible groups. When the device's actions are not
// known yet (a new device), only the brand is matched; compatibility is re-checked after saving.
function filterDeviceFormGroups(brand, groupKey) {
    const sel = document.getElementById('devGroup');
    const wrapper = document.getElementById('devGroupFormGroup');
    if (!sel) return;
    let visibleCount = 0;
    Array.from(sel.options).forEach(opt => {
        if (!opt.value) return;
        const optKey = opt.dataset.groupKey || '';
        const ok = !!optKey && brand && brand !== 'custom' &&
            (groupKey ? optKey === groupKey : optKey.startsWith(brand + '|'));
        opt.hidden = !ok;
        opt.disabled = !ok;
        if (ok) visibleCount++;
    });
    if (wrapper) wrapper.style.display = visibleCount > 0 ? '' : 'none';
}

// The device form only offers visible (multi-device) compatible groups; anything else means "standalone"
function setDeviceFormGroup(groupId) {
    const sel = document.getElementById('devGroup');
    if (!sel) return;
    const exists = Array.from(sel.options).some(o => o.value === groupId && !o.disabled);
    sel.value = exists ? groupId : '';
}

function openAddModal(groupId) {
    editingId = null;
    selectedBrand = null;
    selectedProduct = null;
    pendingGroupId = typeof groupId === 'string' ? groupId : '';
    window.customActions = [];
    document.getElementById('backToSelectionButton').style.display = '';
    showStep(1);
    document.getElementById('deviceModal').style.display = 'block';
    document.body.style.overflow = 'hidden';
    updateDeviceSaveButtonState();
    
}

// Opens the Add Device modal with one brand's catalog expanded.
function openAddModalForBrand(brandId) {
    openAddModal();
    const item = Array.from(document.querySelectorAll('#brandAccordion .accordion-item[data-brand-id]'))
        .find(candidate => candidate.dataset.brandId === brandId);
    if (!item) return;
    if (!item.classList.contains('open')) {
        const header = item.querySelector('.accordion-header');
        if (header) toggleAccordion(header);
    }
    if (typeof item.scrollIntoView === 'function') {
        item.scrollIntoView({ block: 'start' });
    }
}

// Shows the Taucho Bridge card in the Taucho catalog. Used by the
// "needs a Taucho Bridge" banner in each LAN brand's catalog.
function showTauchoBridgeCard() {
    const modal = document.getElementById('deviceModal');
    if (!modal || modal.style.display !== 'block') openAddModal();
    const item = document.querySelector('#brandAccordion .accordion-item[data-brand-id="taucho"]');
    if (!item) return;
    if (!item.classList.contains('open')) {
        const header = item.querySelector('.accordion-header');
        if (header) toggleAccordion(header);
    }
    let tries = 0;
    const reveal = () => {
        const card = item.querySelector('[data-product-id="taucho_bridge"]');
        if (!card) {
            if (++tries < 20) setTimeout(reveal, 150);
            else if (typeof item.scrollIntoView === 'function') item.scrollIntoView({ block: 'start' });
            return;
        }
        if (typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'center', behavior: 'smooth' });
        card.classList.remove('catalog-card-highlight');
        void card.offsetWidth;
        card.classList.add('catalog-card-highlight');
        setTimeout(() => card.classList.remove('catalog-card-highlight'), 2400);
    };
    reveal();
}

// Hide the banner's link when the Taucho catalog is not on the page.
document.addEventListener('DOMContentLoaded', () => {
    if (document.querySelector('#brandAccordion .accordion-item[data-brand-id="taucho"]')) return;
    document.querySelectorAll('.catalog-bridge-banner-link').forEach(link => { link.hidden = true; });
});

// Keys a template placeholder may be stored under in device_identifier (Govee
// discovery saves the model as sku).
const IDENTIFIER_FIELD_ALIASES = {
    device_id: ['device_id', 'deviceId', 'device', 'id'],
    model_id: ['model_id', 'sku', 'model']
};

function deviceIdentifierFieldValue(identifier, type) {
    for (const key of IDENTIFIER_FIELD_ALIASES[type] || [type]) {
        const value = identifier?.[key];
        if (value != null && String(value).trim() !== '') return String(value);
    }
    return '';
}

// Whether the user already has keys saved for this brand (typed on a device or
// copied from Brand settings). The API lists them without the secret values.
async function hasSavedDeviceCredential(brandId) {
    if (!brandId || brandId === 'custom' || brandId === 'taucho') return false;
    try {
        const credentials = await apiRequest('GET', '/device-credentials');
        return Array.isArray(credentials) && credentials.some(cred => cred.brand_name === brandId && cred.is_active !== false);
    } catch (error) {
        console.warn('Could not load saved device credentials', error);
        return false;
    }
}

async function openEditModal(devId) {
    const dev = window.MY_DEVICES.find(d => d.id === devId);
    if (!dev) return;

    // The page's device list leaves out device identifiers; load them so the form
    // shows (and Save keeps) the device ID, model and the rest.
    let savedCredential = false;
    try {
        const [details, savedBrandCredential] = await Promise.all([
            apiRequest('GET', `/devices/get?id=${encodeURIComponent(devId)}`),
            hasSavedDeviceCredential(dev.brand)
        ]);
        dev.device_identifier = { ...(dev.device_identifier || {}), ...(details?.device_identifier || {}) };
        savedCredential = savedBrandCredential;
    } catch (e) {
        alert(devicesI18n['failedLoadDetails'] + e.message);
        return;
    }
    editingId = devId;

    try {
        selectedBrand = dev.brand;
        selectedProduct = dev.product_id;
        
        if (dev.brand === 'custom') {
            setStep2Custom();
            document.getElementById('customProductName').value = dev.product_id;
        } else {
            const brand = BRANDS.find(b => b.id === dev.brand);
            if (brand) {
                setStep2Brand(brand);
                // Get product name from device API or use product_id as fallback
                const productName = dev.product_name || dev.product_id;
                document.getElementById('devProductDisplay').value = productName;
                document.getElementById('devProduct').value = dev.product_id;
            }
            renderCredFields(dev.brand, savedCredential);
            syncBrandRequiredFields(dev.brand);
        }
        
        // Use credentials from MY_DEVICES (pre-loaded from server)
        document.getElementById('devName').value = dev.name;
        document.getElementById('devRoom').value = dev.room || '';
        filterDeviceFormGroups(dev.brand, dev.group_key || deviceGroupKey(dev.brand, deviceGroupActions(dev)));
        setDeviceFormGroup(dev.device_group_id || '');
        
        // Saved keys are never sent back to the page: their fields show a masked
        // "saved" placeholder and stay as they are unless new keys are typed.
        const brand = BRANDS.find(b => b.id === dev.brand);

        // Populate device identification required fields
        const deviceIdentifier = dev.device_identifier || {};
        if (brand && brand.device_identification_required) {
            brand.device_identification_required.forEach(field => {
                if (field.type !== 'model') {
                    const el = document.querySelector('[data-brand="' + brand.id + '"][data-type="' + field.type + '"]');
                    if (el) el.value = deviceIdentifierFieldValue(deviceIdentifier, field.type);
                }
            });
        }
    } catch (e) {
        alert(devicesI18n['failedLoadDetails'] + e.message);
        return;
    }
    
    document.getElementById('backToSelectionButton').style.display = 'none';
    document.getElementById('devSaveBtn').textContent = devicesI18n['saveChanges'];
    showStep(2);
    updateDeviceSaveButtonState();
    document.getElementById('deviceModal').style.display = 'block';
    document.body.style.overflow = 'hidden';
}

function closeModal() {
    const modal = document.getElementById('deviceModal');
    if (modal) {
        modal.style.display = 'none';
        document.body.style.overflow = 'auto';
    }
}

// =============================================
// Quick Connect Modal (for owned devices)
// =============================================
let quickConnectBrandId = null;
let quickConnectRequestId = 0;
let quickConnectDevices = [];

// =============================================
// Shared per-brand discovery + online status
// =============================================
// One discovery call and one status call per brand per page load. The device
// cards (checked after the page loads), Quick Connect and the Add Device
// modal's "found in your account" list all read the same cache, so whichever
// asks first starts the call and the others reuse it, even while in flight.
// A failed call is dropped from the cache so the next caller can retry.
const brandDiscoveryCache = new Map();
const DISCOVER_STATUS_BATCH = 100; // API limit per /devices/discover/status call

function brandDiscoveryEntry(brandId) {
    let entry = brandDiscoveryCache.get(brandId);
    if (!entry) {
        entry = { discovery: null, statuses: null };
        brandDiscoveryCache.set(brandId, entry);
    }
    return entry;
}

// Resolves to { online_status, devices } with every device the brand reports,
// registered or not. Devices of "lazy" brands start with status_pending.
function discoverBrandDevices(brandId) {
    const entry = brandDiscoveryEntry(brandId);
    if (!entry.discovery) {
        entry.discovery = apiRequest('POST', `/devices/discover?brand=${encodeURIComponent(brandId)}`, {})
            .then(response => {
                if (!Array.isArray(response?.discovered_devices)) {
                    throw new Error('Invalid device discovery response');
                }
                const devices = response.discovered_devices;
                // "lazy" brands (Govee, SwitchBot) need a separate, slower status call.
                if (response.online_status === 'lazy') {
                    devices.forEach(device => { if (device.brand_device_id) device.status_pending = true; });
                }
                return { online_status: response.online_status, devices };
            })
            .catch(error => {
                if (brandDiscoveryCache.get(brandId) === entry) brandDiscoveryCache.delete(brandId);
                throw error;
            });
    }
    return entry.discovery;
}

// Resolves once every discovered device of the brand has its final online
// value (true, false, or none when unknown). Never rejects.
function loadBrandDeviceStatuses(brandId) {
    const entry = brandDiscoveryEntry(brandId);
    if (!entry.statuses) {
        entry.statuses = discoverBrandDevices(brandId).then(async ({ devices }) => {
            const pending = devices.filter(device => device.status_pending);
            for (let start = 0; start < pending.length; start += DISCOVER_STATUS_BATCH) {
                const batch = pending.slice(start, start + DISCOVER_STATUS_BATCH);
                try {
                    const response = await apiRequest('POST', `/devices/discover/status?brand=${encodeURIComponent(brandId)}`, {
                        devices: batch.map(device => ({
                            brand_device_id: device.brand_device_id,
                            brand_device_model: device.brand_device_model || ''
                        }))
                    });
                    const statusById = new Map((response?.statuses || []).map(item => [String(item.brand_device_id), item.online]));
                    batch.forEach(device => {
                        const online = statusById.get(String(device.brand_device_id));
                        if (typeof online === 'boolean') device.online = online;
                        else delete device.online;
                    });
                } catch (error) {
                    console.warn(`Failed to load online status for brand ${brandId}:`, error);
                    batch.forEach(device => { delete device.online; });
                }
                batch.forEach(device => { delete device.status_pending; });
            }
            return devices;
        }).catch(error => {
            if (brandDiscoveryCache.get(brandId) === entry) brandDiscoveryCache.delete(brandId);
            console.warn(`Failed to discover devices for brand ${brandId}:`, error);
            return [];
        });
    }
    return entry.statuses;
}

async function fetchUnregisteredBrandDevices(brandId) {
    const { devices } = await withBusyOverlay(
        () => discoverBrandDevices(brandId),
        { key: 'loading.discover', brand: brandDisplayName(brandId) }
    );
    return devices.filter(device => !isDeviceAlreadyRegistered(brandId, device));
}

// Waits for the shared status load and reports whether any of these devices
// were still waiting for it (so the caller knows to re-render). Devices whose
// status cannot be determined end up with no online value, which hides the
// indicator and keeps them importable.
async function loadDiscoveredDeviceStatuses(brandId, devices) {
    if (!devices.some(device => device.status_pending)) return false;
    await loadBrandDeviceStatuses(brandId);
    return true;
}

// The discovered entry for a registered device: the API's local_device_id
// link first, then the same identifier match Quick Connect uses.
function findDiscoveredDevice(registeredDevice, discoveredDevices) {
    const localId = String(registeredDevice.id);
    return discoveredDevices.find(item => String(item.local_device_id || '') === localId) ||
        discoveredDevices.find(item => registeredDeviceMatches(registeredDevice, item)) ||
        null;
}

// Online status badges on the registered device cards. The server renders an
// empty placeholder; nothing is called until the page has loaded. Brands that
// are not connected, or cannot report status, keep no badge.
function deviceCardStatusBadge(card) {
    return card.querySelector('.device-online-status');
}

function setDeviceCardStatus(card, status) {
    const badge = deviceCardStatusBadge(card);
    if (!badge) return;
    badge.classList.remove('online', 'offline', 'checking');
    if (status === 'unknown') {
        badge.hidden = true;
        badge.textContent = '';
        return;
    }
    const labels = {
        online: devicesI18n['statOnline'] || 'Online',
        offline: devicesI18n['statOffline'] || 'Offline',
        checking: devicesI18n['discoverDeviceChecking'] || 'Checking…'
    };
    badge.classList.add(status);
    badge.textContent = labels[status];
    badge.hidden = false;
}

async function loadRegisteredDeviceStatuses() {
    const cardsByBrand = new Map();
    document.querySelectorAll('.device-card').forEach(card => {
        const brandId = card.dataset.brand;
        if (!brandId || !deviceCardStatusBadge(card) || !window.MY_BRANDS?.[brandId]?.is_connected) return;
        if (!cardsByBrand.has(brandId)) cardsByBrand.set(brandId, []);
        cardsByBrand.get(brandId).push(card);
    });

    await Promise.all(Array.from(cardsByBrand, async ([brandId, cards]) => {
        cards.forEach(card => setDeviceCardStatus(card, 'checking'));
        const discovered = await loadBrandDeviceStatuses(brandId);
        cards.forEach(card => {
            const registered = (window.MY_DEVICES || []).find(device => String(device.id) === card.dataset.id);
            const match = registered ? findDiscoveredDevice(registered, discovered) : null;
            setDeviceCardStatus(card, match ? discoveredDeviceStatus(match) : 'unknown');
        });
    }));
}

document.addEventListener('DOMContentLoaded', () => { loadRegisteredDeviceStatuses(); });

// online | offline | checking | unknown. Only a confirmed "offline" blocks
// importing; "unknown" hides the badge entirely.
function discoveredDeviceStatus(device) {
    if (device.status_pending) return 'checking';
    if (device.online === true) return 'online';
    if (device.online === false) return 'offline';
    return 'unknown';
}

function discoveredDeviceStatusBadge(status) {
    if (status === 'unknown') return '';
    const labels = {
        online: devicesI18n['discoverDeviceOnline'] || 'Online',
        offline: devicesI18n['discoverDeviceOffline'] || 'Offline',
        checking: devicesI18n['discoverDeviceChecking'] || 'Checking…'
    };
    return `<span class="product-status-badge status-${status}">${escapeHtml(labels[status])}</span>`;
}

function openQuickConnectModal(brandId) {
    const brand = BRANDS.find(b => b.id === brandId);
    if (!brand || !window.MY_BRANDS?.[brandId]?.is_connected) return;

    quickConnectBrandId = brandId;
    document.getElementById('qcTitle').textContent = devicesI18n['quickConnectTitle'] + ' - ' + brand.name;
    const subtitleMsg = devicesI18n['quickConnectSubtitle'];
    document.getElementById('qcSubtitle').textContent = subtitleMsg.replace('{brand}', brand.name);

    document.getElementById('qcSearchBox').value = '';
    document.getElementById('qcDeviceList').innerHTML = '';
    quickConnectDevices = [];
    showQuickConnectLoading(true);
    document.getElementById('quickConnectModal').style.display = 'block';
    document.body.style.overflow = 'hidden';

    loadQuickConnectDevices(brandId, ++quickConnectRequestId);
}

function closeQuickConnectModal() {
    const modal = document.getElementById('quickConnectModal');
    if (modal) {
        modal.style.display = 'none';
        document.body.style.overflow = 'auto';
    }
    quickConnectRequestId++;
    quickConnectBrandId = null;
    quickConnectDevices = [];
}

async function loadQuickConnectDevices(brandId, requestId) {
    try {
        const devices = await fetchUnregisteredBrandDevices(brandId);
        if (requestId !== quickConnectRequestId) return;

        quickConnectDevices = devices;
        showQuickConnectLoading(false);
        renderQuickConnectDevices(document.getElementById('qcSearchBox').value);

        if (await loadDiscoveredDeviceStatuses(brandId, devices) && requestId === quickConnectRequestId) {
            renderQuickConnectDevices(document.getElementById('qcSearchBox').value);
        }
    } catch (error) {
        if (requestId !== quickConnectRequestId) return;
        console.error(`Failed to discover Quick Connect devices for brand ${brandId}:`, error);
        // Keep the dialog open and say the brand could not be reached, so a
        // failed call is never mistaken for "nothing to add".
        showQuickConnectMessage(
            (devicesI18n['quickConnectFailed'] || 'Could not get your devices from {brand}. Check the connection in Brand Settings and try again.')
                .replace('{brand}', brandDisplayName(brandId))
        );
    }
}

function showQuickConnectMessage(message) {
    quickConnectDevices = [];
    showQuickConnectLoading(false);
    document.getElementById('qcDeviceList').replaceChildren();
    const emptyMessage = document.getElementById('qcEmpty');
    emptyMessage.querySelector('p').textContent = message;
    emptyMessage.style.display = 'block';
}

function renderQuickConnectDevices(searchTerm = '') {
    const list = document.getElementById('qcDeviceList');
    const term = searchTerm.trim().toLocaleLowerCase();
    const devices = quickConnectDevices.filter(device =>
        `${device.brand_device_name || ''} ${device.brand_device_type || ''}`
            .toLocaleLowerCase()
            .includes(term)
    );

    if (devices.length === 0) {
        list.replaceChildren();
        const emptyMessage = document.getElementById('qcEmpty');
        emptyMessage.querySelector('p').textContent = devicesI18n[
            quickConnectDevices.length > 0 ? 'quickConnectNoMatches' : 'quickConnectEmpty'
        ];
        emptyMessage.style.display = 'block';
        return;
    }

    document.getElementById('qcEmpty').style.display = 'none';
    list.innerHTML = devices.map(device => {
        const status = discoveredDeviceStatus(device);
        const deviceId = String(device.brand_device_id || '');
        const deviceName = device.brand_device_name || deviceId;
        const disabled = status === 'offline' || !deviceId;

        return `
        <div class="qc-device-card">
            <div class="qc-device-info">
                <div class="qc-device-name">${escapeHtml(deviceName)}</div>
                <div class="qc-device-type">${escapeHtml(localizedDeviceType(device.brand_device_type))}</div>
            </div>
            <div class="qc-device-actions">
                ${discoveredDeviceStatusBadge(status)}
                <button type="button" class="qc-add-btn" data-device-id="${escapeHtml(deviceId)}" data-device-name="${escapeHtml(deviceName)}" ${disabled ? 'disabled' : ''}>${escapeHtml(devicesI18n['addDeviceButton'])}</button>
            </div>
        </div>
        `;
    }).join('');
}

function showQuickConnectLoading(show) {
    document.getElementById('qcLoading').style.display = show ? 'block' : 'none';
    document.getElementById('qcDeviceList').style.display = show ? 'none' : 'grid';
    document.getElementById('qcEmpty').style.display = 'none';
    document.getElementById('qcSearchBox').disabled = show;
}

document.addEventListener('DOMContentLoaded', () => {
    loadDeviceProductThumbnails();

    const searchBox = document.getElementById('qcSearchBox');
    if (searchBox) {
        searchBox.addEventListener('input', () => renderQuickConnectDevices(searchBox.value));
    }

    const deviceList = document.getElementById('qcDeviceList');
    deviceList.addEventListener('click', event => {
        const button = event.target instanceof Element ? event.target.closest('.qc-add-btn') : null;
        if (!button || button.disabled || !quickConnectBrandId) return;
        const brandId = quickConnectBrandId;
        const deviceId = button.dataset.deviceId;
        const deviceName = button.dataset.deviceName;
        closeQuickConnectModal();
        importAndSelectDiscoveredDevice(brandId, deviceId, deviceName);
    });
});

// =============================================
// Load brand-owned devices that have not yet been registered with Taucho.
// =============================================
async function loadDiscoveredDevicesForBrand(brandId) {
    const section = Array.from(document.querySelectorAll('.discovered-devices-section'))
        .find(element => element.dataset.brandId === brandId);
    if (!section || ['loading', 'loaded', 'skipped'].includes(section.dataset.discoveryState)) return;

    if (!window.MY_BRANDS?.[brandId]?.is_connected) {
        section.dataset.discoveryState = 'skipped';
        return;
    }

    section.dataset.discoveryState = 'loading';

    try {
        const importableDevices = await fetchUnregisteredBrandDevices(brandId);
        renderDiscoveredDevices(brandId, importableDevices);
        section.dataset.discoveryState = 'loaded';
        if (await loadDiscoveredDeviceStatuses(brandId, importableDevices)) {
            renderDiscoveredDevices(brandId, importableDevices);
        }
    } catch (error) {
        console.error(`Failed to load discovered devices for brand ${brandId}:`, error);
        section.replaceChildren();
        section.style.display = 'none';
        section.dataset.discoveryState = 'error';
    }
}

const DEVICE_IDENTIFIER_KEYS = new Set([
    'branddeviceid',
    'device',
    'deviceid',
    'id',
    'ipaddress',
    'macaddress',
    'providerdeviceid',
    'serial',
    'serialnumber',
    'uuid'
]);

// Whether a registered device's identifiers name this discovered device.
function registeredDeviceMatches(registeredDevice, discoveredDevice) {
    const discoveredId = String(discoveredDevice.brand_device_id || '').trim();
    if (!discoveredId) return false;
    return Object.entries(registeredDevice.device_identifier || {}).some(([key, value]) =>
        DEVICE_IDENTIFIER_KEYS.has(normalizeTestParameterName(key)) &&
        String(value).trim() === discoveredId
    );
}

function isDeviceAlreadyRegistered(brandId, discoveredDevice) {
    if (discoveredDevice.already_registered) return true;
    return (window.MY_DEVICES || []).some(device =>
        device.brand === brandId && registeredDeviceMatches(device, discoveredDevice)
    );
}

function renderDiscoveredDevices(brandId, devices) {
    const section = Array.from(document.querySelectorAll('.discovered-devices-section'))
        .find(element => element.dataset.brandId === brandId);
    if (!section) return;
    
    if (devices.length === 0) {
        section.replaceChildren();
        section.style.display = 'none';
        return;
    }

    const title = escapeHtml(devicesI18n['discoverDevicesTitle'] || 'Devices on this brand account');
    const subtitle = escapeHtml(devicesI18n['discoverDevicesSubtitle'] || 'Import devices you own on this brand that are not registered with Taucho.');
    
    const html = devices.map(device => {
        const status = discoveredDeviceStatus(device);
        const isDisabled = status === 'offline' || !device.brand_device_id;
        
        return `
        <div class="product-item discovered-device-item" data-device-id="${escapeHtml(device.brand_device_id || '')}" data-device-type="${escapeHtml(device.brand_device_type || '')}" data-status="${status}" ${isDisabled ? 'style="pointer-events: none; opacity: 0.6;"' : ''}>
            <div class="product-info">
                <h5 class="product-name">${escapeHtml(device.brand_device_name || device.brand_device_id || '')}</h5>
                <span class="product-actions">${escapeHtml(localizedDeviceType(device.brand_device_type))}</span>
            </div>
            <div style="display: flex; align-items: center; gap: 0.5rem;">
                ${discoveredDeviceStatusBadge(status)}
            </div>
        </div>
        `;
    }).join('');
    
    section.innerHTML = `<div class="discovered-devices-heading"><strong>${title}</strong><p>${subtitle}</p></div>${html}`;
    section.style.display = 'block';
    section.onclick = event => {
        const item = event.target instanceof Element ? event.target.closest('.discovered-device-item') : null;
        if (!item || !section.contains(item) || item.dataset.status === 'offline' || !item.dataset.deviceId) return;
        const deviceName = item.querySelector('.product-name')?.textContent || '';
        selectDiscoveredDevice(brandId, item.dataset.deviceId, deviceName, item.dataset.deviceType, true);
    };
}

function selectDiscoveredDevice(brandId, deviceId, deviceName, deviceType, online) {
    if (!online) {
        alert(devicesI18n['discoverDeviceOfflineCannotImport']);
        return;
    }
    
    // For discovered devices, we'll import them directly
    importAndSelectDiscoveredDevice(brandId, deviceId, deviceName);
}

async function importAndSelectDiscoveredDevice(brandId, deviceId, deviceName) {
    try {
        const response = await withBusyOverlay(
            () => apiRequest('POST', '/devices/import-from-brand', {
                brand: brandId,
                device_ids: [deviceId]
            }),
            { key: 'loading.import', brand: brandDisplayName(brandId) }
        );

        if (!response) throw new Error('No response from server');
        
        const imported = Array.isArray(response.imported) ? response.imported : [];
        const failed = Array.isArray(response.failed) ? response.failed : [];
        const skipped = Array.isArray(response.skipped) ? response.skipped : [];
        if (imported.length === 0) {
            const details = [...failed, ...skipped]
                .map(item => item.message || item.error)
                .filter(Boolean)
                .join('\n');
            throw new Error(details || 'No devices were imported.');
        }

        const rejectedCount = failed.length + skipped.length;
        const message = rejectedCount
            ? (devicesI18n['discoverImportPartialFailed'] || 'Imported {0} device(s), but {1} failed or were skipped.')
                .replace('{0}', imported.length)
                .replace('{1}', rejectedCount)
            : (devicesI18n['discoverImportSuccess'] || 'Successfully imported {0} device(s)!')
                .replace('{0}', imported.length);
        alert(message);
        window.location.reload();
    } catch (error) {
        alert(devicesI18n['failedImportDevice'] + ' ' + error.message);
    }
}

// Close modal when clicking outside
document.addEventListener('click', e => {
    const qcModal = document.getElementById('quickConnectModal');
    if (qcModal && e.target === qcModal) {
        closeQuickConnectModal();
    }
});

document.addEventListener('click', e => {
    const ddModal = document.getElementById('discoverDevicesModal');
    if (ddModal && e.target === ddModal) {
        closeDiscoverModal();
    }
});

// Close modal when clicking outside of modal-content
document.addEventListener('click', e => {
    const modal = document.getElementById('deviceModal');
    if (!modal) return;
    
    if (e.target === modal) {
        closeModal();
    }
});

function showStep(n) {
    // Toggle body visibility
    document.getElementById('step1-body').style.display = n === 1 ? 'block' : 'none';
    document.getElementById('step2-body').style.display = n === 2 ? 'block' : 'none';
    
    // Toggle header visibility
    document.getElementById('step1-header').style.display = n === 1 ? 'block' : 'none';
    document.getElementById('step2-header').style.display = n === 2 ? 'block' : 'none';
    
    // Toggle footer visibility
    document.getElementById('step1-footer').style.display = n === 1 ? 'block' : 'none';
    document.getElementById('step2-footer').style.display = n === 2 ? 'block' : 'none';
}

// =============================================
// Accordion Functions
// =============================================

function filterCatalogByCategory(btn, brandId, category) {
    // Update active button
    btn.closest('.catalog-category-filters').querySelectorAll('.category-filter-btn').forEach(b => {
        b.classList.remove('active');
    });
    btn.classList.add('active');
        
    // Filter items in the catalog section
    const section = document.querySelector(`.catalog-products-section[data-brand-id="${brandId}"]`);
    if (!section) return;
        
    section.querySelectorAll('.catalog-product-item').forEach(item => {
        if (category === '' || item.dataset.category === category) {
            item.style.display = 'block';
        } else {
            item.style.display = 'none';
        }
    });
}

function toggleAccordion(headerBtn) {
    const item = headerBtn.closest('.accordion-item');
    const isOpen = item.classList.contains('open');
    
    // Close all other accordion items
    document.querySelectorAll('.accordion-item.open').forEach(i => {
        if (i !== item) i.classList.remove('open');
    });
    
    // Toggle current item
    item.classList.toggle('open', !isOpen);

    if (!isOpen && item.dataset.brandId) {
        loadDiscoveredDevicesForBrand(item.dataset.brandId);
    }
}

// =============================================
// Device Identification Required Fields
// =============================================
function syncBrandRequiredFields(brandId) {
    document.querySelectorAll('.brand-required-fields input[data-type]').forEach(input => {
        const isSelected = input.dataset.brand === brandId;
        const shouldRequire = isSelected && input.dataset.required === 'true';
        input.required = shouldRequire;
        input.disabled = !isSelected;
        input.closest('.brand-required-fields').style.display = isSelected ? 'block' : 'none';
    });
}

function brandHasDeviceIdentifiers(brand) {
    return Array.isArray(brand?.device_identification_required) &&
        brand.device_identification_required.some(field =>
            typeof field?.type === 'string' && field.type.trim() !== '' && field.type !== 'model'
        );
}

function getDeviceIdentifierValue(brandId, field) {
    if (field.type === 'model') {
        return (document.getElementById('devProductDisplay')?.value || '').trim();
    }

    const input = Array.from(document.querySelectorAll('.brand-required-fields input[data-type]'))
        .find(candidate => candidate.dataset.brand === brandId && candidate.dataset.type === field.type);
    return (input?.value || '').trim();
}

function updateDeviceSaveButtonState() {
    const button = document.getElementById('devSaveBtn');
    if (!button) return;

    if (selectedBrand === 'custom') {
        button.disabled = false;
        return;
    }

    const brand = (window.BRANDS || []).find(candidate => candidate.id === selectedBrand);
    if (editingId && !brandHasDeviceIdentifiers(brand)) {
        button.disabled = false;
        return;
    }

    if (!brandHasDeviceIdentifiers(brand)) {
        button.disabled = true;
        return;
    }

    const fields = brand.device_identification_required;
    const identifierFields = fields.filter(field => field.type !== 'model');
    button.disabled = !identifierFields.some(field => getDeviceIdentifierValue(selectedBrand, field)) ||
        fields.some(field => field.required && !getDeviceIdentifierValue(selectedBrand, field)) ||
        !!missingBrandCredentialField();
}

function updateCatalogRegistrationButtons() {
    document.querySelectorAll(
        '.brand-catalog .btn-add-device, .brand-catalog .btn-quick-add, .catalog-grid .btn-add-device'
    ).forEach(button => {
        const catalog = button.closest('[data-brand], [data-brand-id]');
        const brandId = catalog?.dataset.brand || catalog?.dataset.brandId;
        const brand = (window.BRANDS || []).find(candidate => candidate.id === brandId);
        button.hidden = !brandHasDeviceIdentifiers(brand);
    });
}

function initializeCatalogRegistrationButtons() {
    updateCatalogRegistrationButtons();

    const deviceForm = document.getElementById('deviceForm');
    if (deviceForm) {
        deviceForm.addEventListener('input', updateDeviceSaveButtonState);
        deviceForm.addEventListener('change', updateDeviceSaveButtonState);
    }

    const observer = new MutationObserver(updateCatalogRegistrationButtons);
    observer.observe(document.getElementById('brandAccordion') || document.body, {
        childList: true,
        subtree: true
    });
}

document.addEventListener('DOMContentLoaded', initializeCatalogRegistrationButtons);

function selectProduct(brandId, productId, productName, deviceName, credentials) {
    const brand = brandId === 'custom'
        ? null
        : (window.BRANDS || []).find(candidate => candidate.id === brandId);
    if (brandId !== 'custom' && !brandHasDeviceIdentifiers(brand)) {
        console.warn(`Cannot register ${brandId} product: device identifier requirements are missing.`);
        return false;
    }

    selectedBrand = brandId;
    selectedProduct = productId;
    selectedProductName = productName;
    
    if (brandId === 'custom') {
        setStep2Custom();
    } else {
        setStep2Brand(brand);
        
        // Set the product model display (read-only)
        document.getElementById('devProductDisplay').value = productName;
        document.getElementById('devProduct').value = productId;
        
        // Set the display name to the device name, or suggest product name
        const devNameInput = document.getElementById('devName');
        if (deviceName) {
            devNameInput.value = deviceName;
        } else {
            devNameInput.value = '';
            devNameInput.placeholder = devicesI18n['displayNameExample'].replace('{0}', productName);
        }
        
        // Fill credentials if they exist
        if (credentials && typeof credentials === 'object') {
            Object.keys(credentials).forEach(key => {
                const credField = document.getElementById('cred_' + key);
                if (credField && credentials[key]) {
                    credField.value = credentials[key];
                }
            });
        }
        
        renderCredFields(brandId);
        syncBrandRequiredFields(brandId);
    }
    
    document.getElementById('deviceForm').reset();
    // Restore values that were just set
    if (brandId !== 'custom') {
        document.getElementById('devProductDisplay').value = productName;
        document.getElementById('devProduct').value = productId;
        if (deviceName) {
            document.getElementById('devName').value = deviceName;
        }
        if (credentials && typeof credentials === 'object') {
            Object.keys(credentials).forEach(key => {
                const credField = document.getElementById('cred_' + key);
                if (credField && credentials[key]) {
                    credField.value = credentials[key];
                }
            });
        }
    }
    filterDeviceFormGroups(brandId, '');
    setDeviceFormGroup(pendingGroupId);
    document.getElementById('devSaveBtn').textContent = devicesI18n['addDeviceButton'];
    showStep(2);
    updateDeviceSaveButtonState();
    return true;
}

function openAffiliate(event, affiliateUrl) {
    event.stopPropagation(); // Prevent triggering selectProduct
    event.preventDefault();
    window.open(affiliateUrl, '_blank', 'noopener,noreferrer');
}

function goToStep1() {
    //renderBrandAccordion();
    showStep(1);
}

function setStep2Brand(brand) {
    // Update step 2 header with brand info
    const brandColor = brand.brand_color || '#888';
    // Use the brand's real logo (same as the brand list), never the brands.icon emoji.
    const brandLogo = brand.logo_url
        ? `<img class="brand-step-logo" src="${escapeHtml(brand.logo_url)}" alt="">`
        : '<span class="ti ti-plug" aria-hidden="true"></span>';
    document.getElementById('step2BrandBadge').innerHTML =
        `<span class="brand-step-badge" style="background:${brandColor}18;border-color:${brandColor};color:${brandColor}">${brandLogo}<span>${escapeHtml(brand.name)}</span></span>`;
    const actionWord = editingId ? devicesI18n['editDevice'] : devicesI18n['configureDevice'];
    document.getElementById('step2Title').textContent = devicesI18n['brandDeviceTitle']
        .replace('{0}', actionWord)
        .replace('{1}', brand.name);
    document.getElementById('step2Desc').textContent = devicesI18n['fillDetailsDesc'];
    
    // Show catalog UI, hide custom UI
    document.getElementById('catalogProductGroup').style.display = 'block';
    document.getElementById('customProductGroup').style.display = 'none';
    document.getElementById('customActionsFieldset').style.display = 'none';
    document.getElementById('devProduct').required = true;
}

function setStep2Custom() {
    // Update step 2 header for custom device
    document.getElementById('step2BrandBadge').innerHTML =
        `<span class="brand-step-badge" style="background:#FF573318;border-color:#FF5733;color:#FF5733"><span class="ti ti-pencil" aria-hidden="true"></span><span>${escapeHtml(devicesI18n['customDeviceTitle'])}</span></span>`;
    const actionWord = editingId ? devicesI18n['editCustomDevice'] : devicesI18n['configureCustomDevice'];
    document.getElementById('step2Title').textContent = actionWord;
    document.getElementById('step2Desc').textContent = devicesI18n['customDeviceDesc'];
    
    // Hide catalog UI, show custom UI
    document.getElementById('catalogProductGroup').style.display = 'none';
    document.getElementById('customProductGroup').style.display = 'block';
    document.getElementById('credFieldset').style.display = 'none';
    requiredCredentialBrand = '';
    const connectedNotice = document.getElementById('brandCredentialsConnected');
    if (connectedNotice) connectedNotice.style.display = 'none';
    document.querySelectorAll('.brand-required-fields').forEach(el => {
        el.style.display = 'none';
        el.querySelectorAll('input[data-type]').forEach(input => {
            input.required = false;
            input.disabled = true;
        });
    });
    document.getElementById('customActionsFieldset').style.display = 'block';
    document.getElementById('devProduct').required = false;
    
    // Initialize custom actions list
    window.customActions = [];
    renderCustomActionsList();
}

// Credential fields that describe one device rather than the brand account
// (Unicorn "device_id", WLED "device_ip"). They are entered in the device
// identifier fields instead, so they are not asked for as brand credentials.
const PER_DEVICE_CREDENTIAL_IDS = new Set(['device_id', 'device_ip', 'host_ip', 'ip_address', 'mac_address', 'light_id']);

// Brand whose credential fields are currently required in the device form.
// Empty when the brand is already connected or needs no credentials.
let requiredCredentialBrand = '';
// Brand whose keys are already saved for the device being edited (masked in the form).
let savedCredentialBrand = '';

function brandCredentialFields(brand) {
    if (!brand || !Array.isArray(brand.credential_fields)) return [];
    const identifierTypes = new Set((brand.device_identification_required || []).map(field => field?.type));
    return brand.credential_fields.filter(field =>
        field && field.id && !PER_DEVICE_CREDENTIAL_IDS.has(field.id) && !identifierTypes.has(field.id)
    );
}

// Returns the first required brand credential field left empty, or null.
// Credentials are required only while the brand is not connected in Brand settings.
function missingBrandCredentialField() {
    if (!requiredCredentialBrand || requiredCredentialBrand !== selectedBrand) return null;
    const brand = (window.BRANDS || []).find(candidate => candidate.id === requiredCredentialBrand);
    const fields = brandCredentialFields(brand).filter(field => field.type !== 'info');
    const valueOf = field => (document.getElementById('cred_' + field.id)?.value || '').trim();
    // Saved keys are replaced as a whole, so new keys need every field; leaving
    // all of them blank keeps the saved ones.
    if (savedCredentialBrand === selectedBrand && !fields.some(valueOf)) return null;
    return fields.find(field => !valueOf(field)) || null;
}

function renderCredFields(brandId, hasSavedCredential = false) {
    const brand = BRANDS.find(b => b.id === brandId);
    requiredCredentialBrand = '';
    savedCredentialBrand = hasSavedCredential ? brandId : '';
    const credFieldset = document.getElementById('credFieldset');
    const connectedNotice = document.getElementById('brandCredentialsConnected');
    const myBrand = window.MY_BRANDS ? window.MY_BRANDS[brandId] : null;
    const isConnected = !!(myBrand && myBrand.is_connected);

    if (brandId === 'taucho') {
        if (credFieldset) credFieldset.style.display = 'none';
        if (connectedNotice) connectedNotice.style.display = 'none';
        document.getElementById('credFields').replaceChildren();
        document.getElementById('credDocsLink').replaceChildren();
        return;
    }

    if (isConnected) {
        if (credFieldset) credFieldset.style.display = 'none';
        if (connectedNotice) {
            const brandName = brand ? brand.name : (myBrand ? myBrand.name : brandId);
            const titleEl = document.getElementById('brandConnectedTitle');
            const descEl = document.getElementById('brandConnectedDesc');
            if (titleEl) titleEl.textContent = devicesI18n['brandConnectedTitle'].replace('{0}', brandName);
            if (descEl) descEl.textContent = devicesI18n['brandConnectedDescription'];
            connectedNotice.style.display = 'flex';
        }
        return;
    }

    if (connectedNotice) connectedNotice.style.display = 'none';

    const fields = brandCredentialFields(brand);
    if (fields.length === 0) {
        if (credFieldset) credFieldset.style.display = 'none';
        const credFields = document.getElementById('credFields');
        if (credFields) credFields.innerHTML = '';
        document.getElementById('credDocsLink').replaceChildren();
        return;
    }

    if (credFieldset) credFieldset.style.display = 'block';
    requiredCredentialBrand = brandId;

    const brandLabel = brand.name || brandId;
    const notice = hasSavedCredential
        ? (devicesI18n['savedCredentialNotice'] || '')
        : (devicesI18n['brandCredentialsRequiredNotice'] || '').replace(/\{0\}/g, brandLabel);
    const savedPlaceholder = escapeHtml(devicesI18n['savedCredentialPlaceholder'] || '••••••••');
    document.getElementById('credFields').innerHTML = (notice ? `<p class="${hasSavedCredential ? 'cred-saved-notice' : 'cred-required-notice'}">${escapeHtml(notice)}</p>` : '') + fields.map(f => {
        if (f.type === 'info') return `<div class="cred-info"><p>${f.help}</p></div>`;
        const isPwd = f.type === 'password';
        const placeholder = hasSavedCredential
            ? `placeholder="${savedPlaceholder}"`
            : isPwd ? 'placeholder="••••••••••••••••"' : '';
        return `
        <div class="form-group">
            <label for="cred_${f.id}">${f.label}${hasSavedCredential ? '' : ' <span class="required-mark" aria-hidden="true">*</span>'}</label>
            <div class="cred-input-row">
                <input type="${isPwd ? 'password' : 'text'}" id="cred_${f.id}"${hasSavedCredential ? ' class="cred-saved"' : ''}
                        ${placeholder} autocomplete="new-password" oninput="updateDeviceSaveButtonState()">
                ${isPwd ? `<button type="button" class="show-hide-btn" onclick="toggleCredVis('cred_${f.id}',this)">${devicesI18n['showPassword']}</button>` : ''}
            </div>
            <small class="form-help">${f.help}</small>
        </div>`;
    }).join('');

    // Render docs link if available
    document.getElementById('credDocsLink').innerHTML = brand.docs_url
        ? `<a href="${brand.docs_url}" target="_blank" rel="noopener" class="docs-link"><span class="ti ti-book-open" aria-hidden="true"></span> ${brand.docs_label} ↗</a>`
        : '';
}

function toggleCredVis(inputId, btn) {
    const el = document.getElementById(inputId);
    el.type = el.type === 'password' ? 'text' : 'password';
    btn.textContent = el.type === 'password' ? devicesI18n['showPassword'] : devicesI18n['hidePassword'];
}

// =============================================
// Custom Actions
// =============================================
function renderCustomActionsList() {
    if (!window.customActions) window.customActions = [];
    const html = window.customActions.map((action, idx) => `
        <div class="custom-action-card" style="border:1px solid #ddd; border-radius:6px; padding:1rem; margin-bottom:1rem; background:#f9f9f9">
            <div style="display:flex; gap:0.5rem; margin-bottom:0.75rem">
                <input type="text" placeholder="${devicesI18n['customActionNamePlaceholder']}"
                        value="${action.action_name || ''}" 
                        onchange="customActions[${idx}].action_name = this.value"
                        style="flex:1">
                <button type="button" class="btn btn-secondary" onclick="removeCustomAction(${idx})">${devicesI18n['removeAction']}</button>
            </div>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem; margin-bottom:0.75rem">
                <input type="text" placeholder="${devicesI18n['customActionMethodPlaceholder']}"
                        value="${action.http_method || 'POST'}" 
                        onchange="customActions[${idx}].http_method = this.value">
                <input type="text" placeholder="${devicesI18n['customActionURLPlaceholder']}"
                        value="${action.http_url || ''}" 
                        onchange="customActions[${idx}].http_url = this.value">
            </div>
            <textarea placeholder="${devicesI18n['customActionHeadersPlaceholder']}"
                        rows="2" style="width:100%; padding:0.5rem; margin-bottom:0.75rem; font-family:monospace; font-size:0.85rem"
                        onchange="customActions[${idx}].http_headers = this.value">${action.http_headers || ''}</textarea>
            <textarea placeholder="${devicesI18n['customActionBodyPlaceholder']}"
                        rows="3" style="width:100%; padding:0.5rem; font-family:monospace; font-size:0.85rem"
                        onchange="customActions[${idx}].http_body_template = this.value">${action.http_body_template || ''}</textarea>
        </div>
    `).join('');
    document.getElementById('customActionsList').innerHTML = html || `<p style="color:#999">${devicesI18n['noCustomActions']}</p>`;
}

function addCustomAction() {
    if (!window.customActions) window.customActions = [];
    window.customActions.push({
        action_name: '',
        http_method: 'POST',
        http_url: '',
        http_headers: '',
        http_body_template: ''
    });
    renderCustomActionsList();
}

function removeCustomAction(idx) {
    window.customActions.splice(idx, 1);
    renderCustomActionsList();
}

// =============================================
// CRUD
// =============================================
// Creates or updates the device and returns { id, device_group_id } of the saved device
async function persistDevice(deviceBody) {
    if (editingId) {
        const updated = await apiRequest('PATCH', `/devices/update?id=${editingId}`, deviceBody) || {};
        const existing = getDeviceById(editingId) || {};
        const actions = deviceGroupActions(updated.brand ? updated : existing);
        return {
            id: editingId,
            device_group_id: deviceGroupState.get(editingId) || '',
            group_key: deviceGroupKey(existing.brand || deviceBody.brand, actions)
        };
    }
    const created = await apiRequest('POST', '/devices', deviceBody) || {};
    return {
        id: created.id || created.ID || null,
        device_group_id: created.device_group_id || '',
        group_key: deviceGroupKey(created.brand || deviceBody.brand, deviceGroupActions(created))
    };
}

async function saveDevice(e) {
    e.preventDefault();
    const btn = document.getElementById('devSaveBtn');
    btn.disabled = true;
    try {
        const name = document.getElementById('devName').value;
        const room = document.getElementById('devRoom').value || null;
        const groupSelect = document.getElementById('devGroup');
        const targetGroupId = groupSelect ? groupSelect.value : '';
        let savedDevice = null;
        
        // Handle custom devices
        if (selectedBrand === 'custom') {
            const customProductName = document.getElementById('customProductName').value;
            if (!customProductName) { alert(devicesI18n['pleaseEnterDeviceType']); btn.disabled = false; return; }
            if (!window.customActions || window.customActions.length === 0) { 
                alert(devicesI18n['pleaseAddAction']); btn.disabled = false; return; 
            }
            
            // Create custom product
            const productBody = { name: customProductName, description: '' };
            const productRes = await apiRequest('POST', '/custom-products', productBody);
            const customProductId = productRes.id;
            
            // Create custom actions
            for (const action of window.customActions) {
                if (!action.action_name || !action.http_url) {
                    alert(devicesI18n['skippingAction']); 
                    continue;
                }
                const actionBody = {
                    custom_product_id: customProductId,
                    action_name: action.action_name,
                    http_method: action.http_method || 'POST',
                    http_url: action.http_url,
                    http_headers: action.http_headers ? JSON.parse(action.http_headers) : {},
                    http_body_template: action.http_body_template || ''
                };
                await apiRequest('POST', '/custom-actions', actionBody);
            }
            
            // Save device with custom product
            const deviceBody = {
                name: name,
                brand: 'custom',
                product_id: customProductId,
                room: room,
                credentials: {}
            };
            savedDevice = await persistDevice(deviceBody);
        } 
        // Handle catalog devices
        else {
            const creds = {};
            const brand = BRANDS.find(b => b.id === selectedBrand);
            if (!brand && !editingId) {
                alert(devicesI18n['identifierRequirementsMissing']);
                return;
            }
            const missingCredential = missingBrandCredentialField();
            if (missingCredential) {
                alert(devicesI18n['requiredField'].replace('{0}', missingCredential.label || missingCredential.id));
                document.getElementById('cred_' + missingCredential.id)?.focus();
                return;
            }
            brandCredentialFields(brand).forEach(f => {
                if (f.type !== 'info') {
                    const el = document.getElementById('cred_' + f.id);
                    if (el && el.value) creds[f.id] = el.value;
                }
            });
            
            // Collect device identification required fields
            const existingDevice = editingId ? getDeviceById(editingId) : null;
            const deviceIdentifier = { ...(existingDevice?.device_identifier || {}) };
            const identifierFields = brand?.device_identification_required || [];
            if (!editingId && !brandHasDeviceIdentifiers(brand)) {
                alert(devicesI18n['identifierRequirementsMissing']);
                return;
            }
            if (brandHasDeviceIdentifiers(brand)) {
                for (const field of identifierFields) {
                    const value = getDeviceIdentifierValue(selectedBrand, field);
                    if (field.required && !value) {
                        alert(devicesI18n['requiredField'].replace('{0}', field.label || field.type));
                        return;
                    }

                    if (value) deviceIdentifier[field.type] = value;
                }

                const hasIdentifierValue = identifierFields.some(field =>
                    field.type !== 'model' && getDeviceIdentifierValue(selectedBrand, field)
                );
                if (!hasIdentifierValue) {
                    const identifierField = identifierFields.find(field => field.type !== 'model');
                    alert(devicesI18n['requiredField'].replace('{0}', identifierField.label || identifierField.type));
                    return;
                }
            }
            
            const deviceBody = {
                name: name,
                brand: selectedBrand,
                product_id: document.getElementById('devProduct').value,
                room: room,
                device_identifier: deviceIdentifier
            };
            if (selectedBrand !== 'taucho') {
                deviceBody.credentials = creds;
            }
            savedDevice = await persistDevice(deviceBody);
        }
        
        if (savedDevice && savedDevice.id) {
            try {
                await syncDeviceGroupAfterSave(savedDevice, name, targetGroupId);
            } catch (groupErr) {
                alert(devicesI18n['failedAssignGroup'] + groupErr.message);
            }
        }

        closeModal();
        notifyUnlinkedConditions();
        // Reload page to get fresh device list from server
        window.location.reload();
    } catch (e) {
        alert(devicesI18n['failedSaveDevice'] + e.message);
    } finally {
        updateDeviceSaveButtonState();
    }
}

async function deleteDevice(devId) {
    const dev = window.MY_DEVICES.find(d => d.id === devId);
    if (!dev) return;
    if (!confirm(devicesI18n['removeConfirm'].replace('{0}', dev.name))) return;
    try {
        await apiRequest('DELETE', `/devices?id=${devId}`);
        const previousGroupId = deviceGroupState.get(devId) || '';
        deviceGroupState.delete(devId);
        try {
            await tidyGroupAfterLeave(previousGroupId);
        } catch (groupErr) {
            console.warn('Failed to clean up device group', groupErr);
        }
        notifyUnlinkedConditions();
        // Reload page to get fresh device list from server
        window.location.reload();
    } catch (e) {
        alert(devicesI18n['failedDelete'] + e.message);
    }
}

// =============================================
// Device Groups
// =============================================
// Grouping is the default data model: every device owns an implicit single-device group, which the UI
// presents as a plain device. The "group" concept only becomes visible once a group has 2+ devices.
const deviceGroupState = new Map((window.MY_DEVICES || []).map(d => [d.id, d.device_group_id || '']));
const deviceKeyState = new Map((window.MY_DEVICES || []).map(d => [d.id, d.group_key || deviceGroupKey(d.brand, deviceGroupActions(d))]));
let editingGroupId = null;
let groupingFromDeviceId = null;
// Compatibility key that every member of the group being edited/created must share
let groupModalKey = '';

function getGroupById(groupId) {
    return (window.DEVICE_GROUPS || []).find(g => g.id === groupId) || null;
}

function getDeviceById(deviceId) {
    return (window.MY_DEVICES || []).find(d => d.id === deviceId) || null;
}

function groupMembers(groupId) {
    if (!groupId) return [];
    return Array.from(deviceGroupState).filter(([, g]) => g === groupId).map(([id]) => id);
}

function isVisibleGroup(groupId) {
    return groupMembers(groupId).length >= 2;
}

// A group's compatibility key is that of its first member (same rule as the server-side render)
function groupKeyOf(groupId) {
    const first = groupMembers(groupId)[0];
    return first ? (deviceKeyState.get(first) || '') : '';
}

function brandName(brandId) {
    const brand = (typeof BRANDS !== 'undefined' ? BRANDS : []).find(b => b.id === brandId);
    return brand ? brand.name : brandId;
}

async function createDeviceGroup(name, deviceTargeting = 'ALL', concurrencyMode = 'exclusive') {
    const created = await apiRequest('POST', '/device-groups', {
        name, device_targeting: deviceTargeting, concurrency_mode: concurrencyMode
    });
    const id = created && (created.id || created.ID);
    if (!id) throw new Error('missing group id in response');
    return id;
}

async function assignDeviceToGroup(deviceId, groupId) {
    await apiRequest('POST', `/device-groups/assign?device_id=${encodeURIComponent(deviceId)}&group_id=${encodeURIComponent(groupId)}`);
    deviceGroupState.set(deviceId, groupId);
}

// Gives a device its own implicit single-device group (named after the device)
async function giveDeviceOwnGroup(deviceId, deviceName) {
    const groupId = await createDeviceGroup(deviceName || deviceId);
    try {
        await assignDeviceToGroup(deviceId, groupId);
    } catch (e) {
        await apiRequest('DELETE', `/device-groups?id=${encodeURIComponent(groupId)}`).catch(() => {});
        throw e;
    }
    return groupId;
}

// Names of conditions that lost their device because a group was deleted
// during this action; shown to the user before the page reloads.
const unlinkedConditionNames = [];

// moveConditionsTo: when set, the group's conditions move to that group instead of being unlinked
// (used when a device's group is merged into another group).
async function deleteDeviceGroup(groupId, moveConditionsTo) {
    let path = `/device-groups?id=${encodeURIComponent(groupId)}`;
    if (moveConditionsTo && moveConditionsTo !== groupId) {
        path += `&move_conditions_to=${encodeURIComponent(moveConditionsTo)}`;
    }
    const result = await apiRequest('DELETE', path);
    const unlinked = (result && Array.isArray(result.unlinked_conditions)) ? result.unlinked_conditions : [];
    unlinked.forEach(c => unlinkedConditionNames.push(c.name || c.id));
}

// Tells the user which conditions lost their device, if any.
function notifyUnlinkedConditions() {
    if (!unlinkedConditionNames.length) return;
    const list = unlinkedConditionNames.map(name => `• ${name}`).join('\n');
    alert((devicesI18n['conditionsUnlinked'] || 'These conditions lost their device and will do nothing until you pick a new one:\n{0}').replace('{0}', list));
    unlinkedConditionNames.length = 0;
}

// After devices leave a group: delete it when empty, or rename it after its last device when it
// collapses back to an implicit single-device group.
// mergedIntoGroupId: the group the devices moved to; an emptied group's conditions follow them there.
async function tidyGroupAfterLeave(groupId, mergedIntoGroupId) {
    if (!groupId) return;
    const members = groupMembers(groupId);
    if (members.length === 0) {
        await deleteDeviceGroup(groupId, mergedIntoGroupId);
    } else if (members.length === 1) {
        const last = getDeviceById(members[0]);
        if (last) await apiRequest('PATCH', `/device-groups/update?id=${encodeURIComponent(groupId)}`, { name: last.name });
    }
}

// Keeps group membership consistent after a device is created or edited.
// targetGroupId is a visible group chosen in the form, or '' for a standalone device.
async function syncDeviceGroupAfterSave(savedDevice, deviceName, targetGroupId) {
    const deviceId = savedDevice.id;
    const previousGroupId = savedDevice.device_group_id || '';
    deviceGroupState.set(deviceId, previousGroupId);
    deviceKeyState.set(deviceId, savedDevice.group_key || '');

    if (targetGroupId && targetGroupId !== previousGroupId &&
        (!savedDevice.group_key || savedDevice.group_key !== groupKeyOf(targetGroupId))) {
        const group = getGroupById(targetGroupId);
        alert(devicesI18n['groupIncompatibleOnSave'].replace('{0}', group ? group.name : ''));
        targetGroupId = '';
    }

    if (targetGroupId) {
        if (targetGroupId !== previousGroupId) {
            await assignDeviceToGroup(deviceId, targetGroupId);
            await tidyGroupAfterLeave(previousGroupId, targetGroupId);
        }
        return;
    }

    if (previousGroupId && groupMembers(previousGroupId).length === 1) {
        const group = getGroupById(previousGroupId);
        if (group && group.name !== deviceName) {
            await apiRequest('PATCH', `/device-groups/update?id=${encodeURIComponent(previousGroupId)}`, { name: deviceName });
        }
        return;
    }

    // New device, legacy device without a group, or a device leaving a visible group
    await giveDeviceOwnGroup(deviceId, deviceName);
    await tidyGroupAfterLeave(previousGroupId);
}

async function removeFromGroup(deviceId) {
    const dev = getDeviceById(deviceId);
    const groupId = deviceGroupState.get(deviceId) || '';
    const group = getGroupById(groupId);
    if (!dev || !group) return;
    if (!confirm(devicesI18n['removeFromGroupConfirm'].replace(/\{([01])\}/g, (_, index) => index === '0' ? dev.name : group.name))) return;
    try {
        await giveDeviceOwnGroup(deviceId, dev.name);
        await tidyGroupAfterLeave(groupId);
        notifyUnlinkedConditions();
        window.location.reload();
    } catch (e) {
        alert(devicesI18n['failedAssignGroup'] + e.message);
    }
}

async function ungroupGroup(groupId) {
    const group = getGroupById(groupId);
    if (!group) return;
    if (!confirm(devicesI18n['ungroupConfirm'].replace(/\{0\}/g, () => group.name))) return;
    try {
        for (const deviceId of groupMembers(groupId)) {
            const dev = getDeviceById(deviceId);
            await giveDeviceOwnGroup(deviceId, dev ? dev.name : deviceId);
        }
        await deleteDeviceGroup(groupId);
        notifyUnlinkedConditions();
        window.location.reload();
    } catch (e) {
        alert(devicesI18n['failedUngroup'] + e.message);
        window.location.reload();
    }
}

// groupId: manage an existing visible group. initialDeviceId: start grouping from this standalone device.
function openGroupModal(groupId, initialDeviceId) {
    const group = groupId && isVisibleGroup(groupId) ? getGroupById(groupId) : null;
    editingGroupId = group ? group.id : null;
    groupingFromDeviceId = group ? null : (initialDeviceId || null);
    groupModalKey = group ? groupKeyOf(group.id) : (deviceKeyState.get(groupingFromDeviceId) || '');

    document.getElementById('groupForm').reset();
    document.getElementById('groupModalTitle').textContent = group ? devicesI18n['editGroupTitle'] : devicesI18n['groupDevicesTitle'];
    document.getElementById('groupSaveBtn').textContent = group ? devicesI18n['saveChanges'] : devicesI18n['createGroup'];
    document.getElementById('groupUngroupBtn').style.display = group ? '' : 'none';
    document.getElementById('groupName').value = group ? group.name : '';

    const deviceTargeting = group ? group.device_targeting : 'ALL';
    const concurrencyMode = group ? group.concurrency_mode : 'exclusive';
    document.querySelectorAll('input[name="groupDeviceTargeting"]').forEach(radio => {
        radio.checked = radio.value === deviceTargeting;
    });
    document.querySelectorAll('input[name="groupConcurrencyMode"]').forEach(radio => {
        radio.checked = radio.value === concurrencyMode;
    });

    document.getElementById('groupDeviceSearch').value = '';
    renderGroupDeviceList(editingGroupId, groupingFromDeviceId);

    document.getElementById('groupModal').style.display = 'block';
    document.body.style.overflow = 'hidden';
    document.getElementById('groupName').focus();
}

function closeGroupModal() {
    const modal = document.getElementById('groupModal');
    if (modal) {
        modal.style.display = 'none';
        document.body.style.overflow = 'auto';
    }
    editingGroupId = null;
    groupingFromDeviceId = null;
    groupModalKey = '';
}

function renderGroupDeviceList(groupId, initialDeviceId) {
    const container = document.getElementById('groupDeviceList');
    const devices = window.MY_DEVICES || [];
    if (devices.length === 0) {
        container.innerHTML = `<p class="group-device-empty">${escapeHtml(devicesI18n['groupNoDevices'])}</p>`;
        updateGroupSelectedCount();
        return;
    }

    const candidates = devices.filter(dev => {
        const isMember = groupId && (deviceGroupState.get(dev.id) || '') === groupId;
        return isMember || (groupModalKey && deviceKeyState.get(dev.id) === groupModalKey);
    });

    const compatNote = document.getElementById('groupCompatNote');
    if (compatNote) {
        const [keyBrand, keyActions] = groupModalKey.split('|');
        compatNote.innerHTML = groupModalKey
            ? `${escapeHtml(devicesI18n['groupCompatibleFilter'].replace('{0}', brandName(keyBrand)))}
               <span class="group-compat-actions">${(keyActions || '').split(',').map(a => `<span class="action-chip">${escapeHtml(a)}</span>`).join('')}</span>`
            : '';
    }

    if (candidates.length < 2 && !groupId) {
        container.innerHTML = `<p class="group-device-empty">${escapeHtml(devicesI18n['groupNoCompatibleDevices'])}</p>`;
        updateGroupSelectedCount();
        return;
    }

    container.innerHTML = candidates.map(dev => {
        const currentGroupId = deviceGroupState.get(dev.id) || '';
        const checked = (groupId && currentGroupId === groupId) || dev.id === initialDeviceId;
        const incompatible = deviceKeyState.get(dev.id) !== groupModalKey || !groupModalKey;
        // Only mention groups the user can actually see (2+ devices)
        const otherGroup = currentGroupId && currentGroupId !== groupId && isVisibleGroup(currentGroupId)
            ? getGroupById(currentGroupId) : null;
        const color = dev.brand_color || '#888888';
        const note = otherGroup
            ? `<span class="group-device-note">${escapeHtml(devicesI18n['groupCurrentlyIn'].replace('{0}', otherGroup.name))}</span>`
            : '';
        return `
        <label class="group-device-row" data-search="${escapeHtml(((dev.name || '') + ' ' + (dev.product_name || '')).toLowerCase())}">
            <input type="checkbox" value="${escapeHtml(dev.id)}" ${checked ? 'checked' : ''} onchange="updateGroupSelectedCount()">
            <span class="group-device-color" style="background:${escapeHtml(color)}"></span>
            <span class="group-device-info">
                <span class="group-device-name">${escapeHtml(dev.name)}</span>
                <span class="group-device-meta">${escapeHtml(dev.product_name || dev.product_id || '')}</span>
            </span>
            ${incompatible ? `<span class="group-device-note incompatible">${escapeHtml(devicesI18n['groupIncompatibleMember'])}</span>` : note}
        </label>`;
    }).join('');
    updateGroupSelectedCount();
}

function filterGroupDeviceList(term) {
    const q = (term || '').trim().toLowerCase();
    document.querySelectorAll('#groupDeviceList .group-device-row').forEach(row => {
        row.style.display = !q || row.dataset.search.includes(q) ? '' : 'none';
    });
}

function updateGroupSelectedCount() {
    const count = document.querySelectorAll('#groupDeviceList input[type="checkbox"]:checked').length;
    const el = document.getElementById('groupSelectedCount');
    if (el) el.textContent = `(${devicesI18n['groupSelectedCount'].replace('{0}', count)})`;
}

async function saveGroup(e) {
    e.preventDefault();
    const btn = document.getElementById('groupSaveBtn');
    const name = document.getElementById('groupName').value.trim();
    if (!name) {
        alert(devicesI18n['groupNameRequired']);
        return;
    }
    const deviceTargeting = document.querySelector('input[name="groupDeviceTargeting"]:checked')?.value;
    const concurrencyMode = document.querySelector('input[name="groupConcurrencyMode"]:checked')?.value;
    if (!['ALL', 'ROUND_ROBIN', 'USER_AFFINITY'].includes(deviceTargeting) ||
        !['exclusive', 'queued'].includes(concurrencyMode)) {
        alert(devicesI18n['groupModesRequired']);
        return;
    }

    const selectedIds = new Set(
        Array.from(document.querySelectorAll('#groupDeviceList input[type="checkbox"]:checked')).map(cb => cb.value)
    );
    if (selectedIds.size < 2) {
        alert(devicesI18n['groupMinDevices']);
        return;
    }
    const incompatible = Array.from(selectedIds).filter(id => !groupModalKey || deviceKeyState.get(id) !== groupModalKey);
    if (incompatible.length) {
        const names = incompatible.map(id => (getDeviceById(id) || {}).name || id).join(', ');
        alert(devicesI18n['groupIncompatibleSelected'].replace('{0}', names));
        return;
    }

    btn.disabled = true;
    try {
        let anchorGroupId = editingGroupId;
        if (!anchorGroupId && groupingFromDeviceId && selectedIds.has(groupingFromDeviceId)) {
            // Reuse the starting device's implicit group so conditions already targeting it keep working
            const ownGroupId = deviceGroupState.get(groupingFromDeviceId) || '';
            if (ownGroupId && groupMembers(ownGroupId).length === 1) anchorGroupId = ownGroupId;
        }
        if (anchorGroupId) {
            await apiRequest('PATCH', `/device-groups/update?id=${encodeURIComponent(anchorGroupId)}`, {
                name, device_targeting: deviceTargeting, concurrency_mode: concurrencyMode
            });
        } else {
            anchorGroupId = await createDeviceGroup(name, deviceTargeting, concurrencyMode);
        }

        const leftGroups = new Set();
        const failures = [];
        for (const dev of window.MY_DEVICES || []) {
            const currentGroupId = deviceGroupState.get(dev.id) || '';
            try {
                if (selectedIds.has(dev.id) && currentGroupId !== anchorGroupId) {
                    await assignDeviceToGroup(dev.id, anchorGroupId);
                    if (currentGroupId) leftGroups.add(currentGroupId);
                } else if (!selectedIds.has(dev.id) && currentGroupId === anchorGroupId) {
                    await giveDeviceOwnGroup(dev.id, dev.name);
                }
            } catch (err) {
                failures.push(`${dev.name}: ${err.message}`);
            }
        }
        for (const groupId of leftGroups) {
            try {
                await tidyGroupAfterLeave(groupId, anchorGroupId);
            } catch (err) {
                console.warn('Failed to clean up device group', groupId, err);
            }
        }
        if (failures.length) {
            alert(devicesI18n['failedAssignGroup'] + '\n' + failures.join('\n'));
        }

        closeGroupModal();
        notifyUnlinkedConditions();
        window.location.reload();
    } catch (err) {
        alert(devicesI18n['failedSaveGroup'] + err.message);
    } finally {
        btn.disabled = false;
    }
}

document.addEventListener('click', e => {
    const modal = document.getElementById('groupModal');
    if (modal && e.target === modal) {
        closeGroupModal();
    }
});

// /devices?catalog=<brand> opens the Add Device modal on that brand's catalog
// (e.g. "Buy one" links for the Taucho Bridge point to ?catalog=taucho).
(function openCatalogFromQuery() {
    const brandId = new URLSearchParams(window.location.search).get('catalog');
    if (!brandId) return;
    if (brandId === 'taucho' && typeof window.showTauchoBridgeCard === 'function') {
        window.showTauchoBridgeCard();
    } else {
        openAddModalForBrand(brandId);
    }
})();
