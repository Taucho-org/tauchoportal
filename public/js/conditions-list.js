(function () {
    'use strict';
    const { PLATFORM_META, PLATFORM_EVENTS, PRODUCTS, apiRequest, escHtml, formatDate, formatDateTime, openModal, closeModal, getEventLabel, createTestEventFromMetadata, getEventParameters } = window;
    const t = window.conditionsListTranslations || {}; // Fallback to empty object
    let CHANNELS = [], testingConditionId = null, deviceCache = null;

    async function loadWatches() { 
        CHANNELS = (await apiRequest('GET', '/watches')).map((watch) => ({ id: watch.id, name: watch.name, platform: watch.platform, channelId: watch.channel_id, lastStream: formatDate(watch.last_stream_at, 'Never') })); 
        window.ChannelsSidebar.setExistingChannels(CHANNELS); 
    }

    async function route() { 
        await loadWatches(); 
        window.scrollTo(0, 0); 
    }

    function getChannelIdFromUrl() {
        const match = window.location.pathname.match(/^\/channels\/([^\/]+)\/conditions\/?$/);
        return match ? match[1] : null;
    }

    function getChannelNameFromDOM() {
        return document.querySelector('.breadcrumb a[href*="/channels/"]')?.textContent || '';
    }

    function getPlatformFromDOM() {
        const iconSpan = document.querySelector('.page-header-top .platform-icon-sm');
        if (iconSpan) {
            const classes = iconSpan.className;
            // Extract platform from className - it's the second class after "platform-icon-sm"
            const parts = classes.split(' ');
            const platformIdx = parts.indexOf('platform-icon-sm');
            if (platformIdx !== -1 && parts[platformIdx + 1]) {
                return parts[platformIdx + 1];
            }
        }
        return null;
    }

    function getConditionNameFromCard(conditionId) {
        const card = document.querySelector(`[data-cond-id="${conditionId}"]`);
        return card ? card.querySelector('.rule-name')?.textContent || '' : '';
    }

    function navigate(path) { 
        window.location.href = path; 
    }

    function filterConds(type, button) { 
        document.querySelectorAll('.filter-tabs .filter-tab').forEach((tab) => tab.classList.remove('active')); 
        button.classList.add('active'); 
        document.querySelectorAll('#conditionsList .rule-card').forEach((card) => { 
            card.style.display = type === 'all' || card.dataset.type === type ? 'block' : 'none'; 
        }); 
    }

    async function updateConditionFields(conditionId, fields) {
        try {
            await apiRequest('PATCH', `/conditions/update?id=${encodeURIComponent(conditionId)}`, fields);
            window.location.reload();
            return true;
        } catch (error) {
            const errorMsg = error.message || 'Unknown error';
            alert((t.updateError || 'Failed to update condition: {error}').replace('{error}', errorMsg));
            return false;
        }
    }

    function startEditConditionName(event, conditionId, currentName) {
        event.stopPropagation();
        const node = event.target.closest('.editable-name');
        if (!node || node.querySelector('input')) return;

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'name-edit-input';
        input.value = currentName;
        node.replaceChildren(input);
        input.focus();
        input.select();

        const restore = () => {
            node.replaceChildren(document.createTextNode(currentName + ' '));
            const pencil = document.createElement('span');
            pencil.className = 'name-edit-pencil';
            pencil.innerHTML = '<span class="ti ti-pencil" aria-hidden="true"></span>';
            node.appendChild(pencil);
        };
        const finish = async () => {
            const name = input.value.trim();
            if (!name) {
                alert(window._i18nMsg?.['condition.nameEmpty'] || 'Condition name cannot be empty');
                restore();
                return;
            }
            if (name === currentName) {
                restore();
                return;
            }
            if (!(await updateConditionFields(conditionId, { name }))) restore();
        };

        input.addEventListener('blur', finish, { once: true });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') finish();
            if (e.key === 'Escape') restore();
        });
    }

    function startEditConditionFilter(event, conditionId, currentFilter) {
        event.preventDefault();
        event.stopPropagation();
        const node = event.target.closest('.editable-condition-filter');
        if (!node || node.querySelector('input')) return;

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'name-edit-input condition-filter-input';
        input.value = currentFilter;
        node.replaceChildren(input);
        input.focus();
        input.select();

        const restore = () => {
            node.replaceChildren();
            if (currentFilter) {
                node.append(document.createTextNode(t.eventContaining || ' containing '));
                const code = document.createElement('code');
                code.textContent = `"${currentFilter}"`;
                node.appendChild(code);
            } else {
                node.textContent = ` + ${window._i18nMsg?.['channelLayout.keywordFilter'] || 'Keyword Filter'} `;
            }
            const pencil = document.createElement('span');
            pencil.className = 'name-edit-pencil';
            pencil.innerHTML = '<span class="ti ti-pencil" aria-hidden="true"></span>';
            node.appendChild(pencil);
        };
        const finish = async () => {
            const filter = input.value.trim();
            if (filter === currentFilter) {
                restore();
                return;
            }
            if (!(await updateConditionFields(conditionId, { filter }))) restore();
        };

        input.addEventListener('blur', finish, { once: true });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') finish();
            if (e.key === 'Escape') restore();
        });
    }

    async function openAddConditionModal() { 
        const channelName = getChannelNameFromDOM();
        const platform = getPlatformFromDOM();
        document.getElementById('condModalTitle').textContent = t.addCondition || 'Add Condition'; 
        document.getElementById('condModalSubtitle').textContent = `${t.defineWhenTrigger || 'Define when to trigger an action on'} ${channelName}.`; 
        document.getElementById('condSaveBtn').textContent = t.addBtn || 'Add Condition'; 
        document.getElementById('conditionForm').reset(); 
        document.getElementById('condFilterGroup').style.display = 'none'; 
        document.getElementById('condActionSelectGroup').style.display = 'none'; 
        document.getElementById('condColorGroup').style.display = 'none'; 
        document.getElementById('condBrightnessGroup').style.display = 'none'; 
        document.getElementById('condBrightness').value = 50; 
        document.getElementById('condBrightnessVal').textContent = '50'; 
        document.querySelectorAll('.color-preset').forEach((button, index) => button.classList.toggle('selected', index === 0)); 
        resetConditionPresets();
        if (platform) populateEventSelect(platform); 
        await toggleDeviceAction(document.getElementById('condHasDevice')); 
        openModal('conditionModal'); 
    }

    async function populateEventSelect(platform) { 
        try {
            const events = await window.getEventsForPlatform(platform);
            document.getElementById('condEventType').innerHTML = `<option value="">${t.selectEventType || 'Select event type...'}</option>` + (events || []).map((eventType) => `<option value="${eventType.value}">${getEventLabel(eventType.value, platform)}</option>`).join('');
        } catch (e) {
            console.error('Failed to populate events:', e);
        }
    }

    function updateCondEventFields() { 
        document.getElementById('condFilterGroup').style.display = 'none';
        document.getElementById('condFilter').value = '';
        loadConditionPresets(getPlatformFromDOM(), document.getElementById('condEventType').value);
    }

    // ====== Simple condition presets ("When a comment contains {text}") ======
    // Shown after an event type is picked. Picking one fills the condition's
    // rule and name; picking none keeps the old behaviour (every event).
    let presetState = { presets: [], selected: null, values: {}, autoName: '' };
    let presetRequest = 0;

    function resetConditionPresets() {
        presetRequest++;
        presetState = { presets: [], selected: null, values: {}, autoName: '' };
        const group = document.getElementById('condPresetGroup');
        if (group) group.style.display = 'none';
        const list = document.getElementById('condPresetList');
        if (list) list.replaceChildren();
    }

    async function loadConditionPresets(platform, eventType) {
        const previousAutoName = presetState.autoName;
        resetConditionPresets();
        const nameInput = document.getElementById('condName');
        if (previousAutoName && nameInput && nameInput.value === previousAutoName) nameInput.value = '';
        if (!platform || !eventType || !window.ConditionPresets) return;
        const request = presetRequest;
        const lang = document.documentElement.lang || 'en';
        let presets = [];
        try {
            const response = await apiRequest('GET', `/condition-presets/${encodeURIComponent(platform)}/${encodeURIComponent(eventType)}?lang=${encodeURIComponent(lang)}`);
            presets = (response && response.presets) || [];
        } catch (e) {
            console.warn('Condition presets unavailable:', e);
            return; // the popup works as before without presets
        }
        if (request !== presetRequest || !presets.length) return;
        presetState.presets = presets;
        renderConditionPresets();
    }

    function renderConditionPresets() {
        const list = document.getElementById('condPresetList');
        const group = document.getElementById('condPresetGroup');
        if (!list || !group) return;
        list.replaceChildren();
        presetState.presets.forEach((preset, index) => {
            const card = document.createElement('div');
            card.className = 'condition-preset-card';
            card.setAttribute('role', 'radio');
            card.setAttribute('aria-checked', 'false');
            card.tabIndex = 0;
            card.dataset.index = String(index);

            const sentence = document.createElement('div');
            sentence.className = 'condition-preset-label';
            window.ConditionPresets.splitLabel(preset.label).forEach((part) => {
                if (part.text !== undefined) {
                    sentence.appendChild(document.createTextNode(part.text));
                    return;
                }
                const input = (preset.inputs || []).find((item) => item.name === part.input);
                sentence.appendChild(input ? buildPresetInput(index, input) : document.createTextNode(`{${part.input}}`));
            });
            card.appendChild(sentence);
            if (preset.description) {
                const hint = document.createElement('small');
                hint.className = 'condition-preset-hint';
                hint.textContent = preset.description;
                card.appendChild(hint);
            }
            card.addEventListener('click', () => selectConditionPreset(index));
            card.addEventListener('keydown', (event) => {
                if ((event.key === 'Enter' || event.key === ' ') && event.target === card) {
                    event.preventDefault();
                    selectConditionPreset(index);
                }
            });
            list.appendChild(card);
        });
        group.style.display = '';
    }

    function buildPresetInput(index, input) {
        let field;
        if (input.type === 'currency' && Array.isArray(input.options) && input.options.length) {
            field = document.createElement('select');
            const options = input.options.includes(input.default) || !input.default ? input.options : [input.default, ...input.options];
            options.forEach((code) => {
                const option = document.createElement('option');
                option.value = code;
                option.textContent = code;
                field.appendChild(option);
            });
            field.value = input.default || options[0];
        } else {
            field = document.createElement('input');
            field.type = input.type === 'number' ? 'number' : 'text';
            if (input.type === 'number') {
                field.inputMode = 'decimal';
                field.step = 'any';
                if (typeof input.min === 'number') field.min = String(input.min);
            }
            field.value = input.default || '';
        }
        field.className = `condition-preset-input condition-preset-input-${input.type || 'text'}`;
        field.dataset.presetIndex = String(index);
        field.dataset.inputName = input.name;
        field.setAttribute('aria-label', input.name);
        // Typing in a blank picks its card, and keeps the auto-filled name in step.
        field.addEventListener('focus', () => selectConditionPreset(index, true));
        field.addEventListener('input', () => {
            if (presetState.selected === index) updatePresetValuesAndName();
        });
        field.addEventListener('click', (event) => event.stopPropagation());
        return field;
    }

    function readPresetValues(index) {
        const values = {};
        document.querySelectorAll(`#condPresetList [data-preset-index="${index}"]`).forEach((field) => {
            values[field.dataset.inputName] = String(field.value).trim();
        });
        return values;
    }

    function updatePresetValuesAndName() {
        const preset = presetState.presets[presetState.selected];
        if (!preset) return;
        presetState.values = readPresetValues(presetState.selected);
        const nameInput = document.getElementById('condName');
        const name = window.ConditionPresets.presetName(preset.label, presetState.values);
        if (nameInput && (!nameInput.value.trim() || nameInput.value === presetState.autoName)) {
            nameInput.value = name;
            presetState.autoName = name;
            // A programmatic value fires no "input" event, so clear the
            // "This field is required" message base.html set on an earlier submit.
            nameInput.setCustomValidity('');
        }
    }

    function selectConditionPreset(index, keepIfSelected) {
        if (presetState.selected === index && keepIfSelected) return;
        // Clicking the selected card again unselects it.
        presetState.selected = presetState.selected === index && !keepIfSelected ? null : index;
        document.querySelectorAll('#condPresetList .condition-preset-card').forEach((card) => {
            const on = Number(card.dataset.index) === presetState.selected;
            card.classList.toggle('selected', on);
            card.setAttribute('aria-checked', on ? 'true' : 'false');
        });
        if (presetState.selected === null) {
            const nameInput = document.getElementById('condName');
            if (nameInput && presetState.autoName && nameInput.value === presetState.autoName) nameInput.value = '';
            presetState.autoName = '';
            presetState.values = {};
            return;
        }
        updatePresetValuesAndName();
    }

    // The rule to save for the picked preset, or null to keep "every event".
    // Throws when a blank is empty or invalid.
    function selectedPresetLogic() {
        const preset = presetState.presets[presetState.selected];
        if (!preset || !window.ConditionPresets.hasLogic(preset.condition_json)) return null;
        const values = readPresetValues(presetState.selected);
        const invalid = window.ConditionPresets.invalidInput(preset.inputs, values);
        if (invalid) {
            const field = document.querySelector(`#condPresetList [data-preset-index="${presetState.selected}"][data-input-name="${invalid}"]`);
            if (field) field.focus();
            throw new Error(window._i18nMsg?.['channelLayout.presetsInvalid'] || 'Please fill in the blanks of the selected pick.');
        }
        return window.ConditionPresets.fillPresetLogic(preset.condition_json, values);
    }

    async function saveCondition(event) { 
        event.preventDefault(); 
        const button = document.getElementById('condSaveBtn'); 
        let presetLogic = null;
        try {
            presetLogic = selectedPresetLogic();
        } catch (error) {
            alert(error.message);
            return;
        }
        button.disabled = true; 
        try { 
            const triggerDevice = document.getElementById('condHasDevice').checked;
            const deviceId = triggerDevice ? document.getElementById('condDeviceSelect').value || null : null;
            const deviceAction = triggerDevice && deviceId ? document.getElementById('condActionSelect').value || null : null;

            if (triggerDevice && (!deviceId || !deviceAction)) {
                alert(window._i18nMsg?.['validation.deviceActionRequired'] || 'Please select a device and device action.');
                return;
            }

            const actionTemplate = deviceAction ? selectedCondTemplate() : null;
            if (triggerDevice && !actionTemplate) {
                alert(window._i18nMsg?.['validation.deviceActionRequired'] || 'Please select a device and device action.');
                return;
            }
            const deviceActionParams = readCondTemplateParams(actionTemplate);
            
            // Handle new device action body/params
            const deviceActionBodyText = document.getElementById('condDeviceActionBody')?.value || '';
            const deviceActionBody = deviceActionBodyText ? parseJSON(deviceActionBodyText) : null;
            const deviceActionParamName = document.getElementById('condParamName')?.value || '';
            const deviceActionParamEvaluator = deviceActionParamName ? buildEvaluatorLogic() : null;
            
            const body = {
                watch_id: getChannelIdFromUrl(), 
                name: document.getElementById('condName').value, 
                event_type: document.getElementById('condEventType').value, 
                filter: '',
                is_enabled: document.getElementById('condEnabled').checked, 
            }; 
            if (presetLogic) body.condition_logic = presetLogic;

            if (triggerDevice) {
                body.device_id = deviceId;
                body.device_action = actionTemplate.template_name || actionTemplate.TemplateName || deviceAction;
                body.template_id = String(actionTemplate.id ?? actionTemplate.ID);
                body.device_action_params = Object.keys(deviceActionParams).length ? deviceActionParams : null;
                body.device_action_body = deviceActionBody;
                body.device_action_param_name = deviceActionParamName || null;
                body.device_action_param_evaluator = deviceActionParamEvaluator;
            }

            await apiRequest('POST', '/conditions', body); 
            closeModal('conditionModal'); 
            window.location.reload(); 
        } catch (error) { 
            const errorMsg = error.message || 'Unknown error';
            alert((t.saveError || 'Failed to save condition: {error}').replace('{error}', errorMsg)); 
        } finally { 
            button.disabled = false; 
        } 
    }

    async function toggleCondition(conditionId, checkbox) { 
        try { 
            await apiRequest('PATCH', `/conditions/update?id=${conditionId}`, { is_enabled: checkbox.checked }); 
            window.location.reload(); 
        } catch (error) { 
            checkbox.checked = !checkbox.checked; 
            const errorMsg = error.message || 'Unknown error';
            alert((t.updateError || 'Failed to update condition: {error}').replace('{error}', errorMsg)); 
        } 
    }

    async function deleteCondition(conditionId) { 
        if (!confirm(t.deleteConfirm || 'Delete this condition?\n\nThis event will no longer trigger any actions.')) return; 
        try { 
            await apiRequest('DELETE', `/conditions?id=${conditionId}`); 
            window.location.reload(); 
        } catch (error) { 
            const errorMsg = error.message || 'Unknown error';
            alert((t.deleteError || 'Failed to delete condition: {error}').replace('{error}', errorMsg)); 
        } 
    }

    async function openTestConditionModal(conditionId) { 
        testingConditionId = conditionId; 
        const conditionName = getConditionNameFromCard(conditionId);
        const card = document.querySelector(`[data-cond-id="${conditionId}"]`);
        const eventType = card?.dataset.type || '';
        const platform = getPlatformFromDOM();

        document.getElementById('testConditionTitle').textContent = (t.testTitle || 'Test Condition: {name}').replace('{name}', conditionName); 
        try {
            const events = await window.getEventsForPlatform(platform);
            document.getElementById('testEventType').innerHTML = `<option value="">${t.selectEventType || 'Select event type...'}</option>` + (events || []).map((evt) => `<option value="${evt.value}">${getEventLabel(evt.value, platform)}</option>`).join('');
        } catch (e) {
            console.error(t.populateEventsError || 'Failed to populate test events:', e);
        }
        document.getElementById('testEventType').value = eventType; 
        document.getElementById('testEventType').disabled = true;
        document.getElementById('testTriggerRealDevice').checked = false; 
        document.getElementById('testResultsContainer').style.display = 'none'; 
        await updateTestEventParams(); 
        openModal('testConditionModal'); 
    }

    function closeTestConditionModal() {
        document.getElementById('testEventType').disabled = false;
        closeModal('testConditionModal');
    }

    async function updateTestEventParams() { 
        const eventType = document.getElementById('testEventType').value; 
        const platform = getPlatformFromDOM();
        const container = document.getElementById('testEventParamsContainer'); 
        container.innerHTML = ''; 
        if (!eventType || !platform) return; 
        
        const params = await window.getEventParameters(platform, eventType); 
        (params || []).forEach((param) => { 
            const group = document.createElement('div'); 
            group.className = 'form-group'; 
            group.innerHTML = param.type === 'checkbox' 
                ? `<label class="checkbox-label"><input type="checkbox" id="param_${param.name}" ${param.value ? 'checked' : ''}><span>${param.label}</span></label>` 
                : `<label>${param.label}</label><input type="${param.type === 'number' ? 'number' : 'text'}" id="param_${param.name}" value="${param.value}">`; 
            container.appendChild(group); 
        }); 
    }

    async function runConditionTest() { 
        const eventType = document.getElementById('testEventType').value; 
        const platform = getPlatformFromDOM();
        if (!eventType) return alert(t.selectEventTypeRequired || 'Please select an event type'); 
        const button = document.getElementById('testConditionBtn'); 
        button.disabled = true; 
        try { 
            const customParams = {}; 
            const params = await window.getEventParameters(platform, eventType);
            (params || []).forEach((param) => { 
                const input = document.getElementById(`param_${param.name}`); 
                if (input) customParams[param.name] = param.type === 'checkbox' ? input.checked : input.value; 
            }); 
            const testEvent = await createTestEventFromMetadata(platform, eventType, customParams, { watchTargetId: getChannelIdFromUrl() });
            displayTestResults(await apiRequest('POST', `/conditions/${testingConditionId}/test`, { 
                test_event: testEvent, 
                trigger_real_device: document.getElementById('testTriggerRealDevice').checked 
            })); 
        } catch (error) { 
            const errorMsg = error.message || 'Unknown error';
            alert((t.testError || 'Failed to test condition: {error}').replace('{error}', errorMsg)); 
        } finally { 
            button.disabled = false; 
        } 
    }

    function displayTestResults(response) { 
        const container = document.getElementById('testResultsContainer'); 
        const content = document.getElementById('testResultsContent'); 
        container.style.display = 'block'; 
        const resultLabel = response.matched ? t.testMatched || 'MATCHED' : t.testNoMatch || 'NO MATCH';
        content.innerHTML = `<p><strong>${resultLabel}</strong></p><p><strong>${t.testWouldTrigger || 'Would trigger device:'}:</strong> ${response.would_trigger ? 'Yes' : 'No'}</p><p><strong>${t.testDevice || 'Device:'}:</strong> ${response.device_id || 'None'}</p><p><strong>${t.testAction || 'Action:'}:</strong> ${response.device_action || 'None'}</p>${response.computed_values && response.computed_values.length ? `<p><strong>${t.testComputedValues || 'Computed values:'}:</strong> ${response.computed_values.map((value) => `<code>${escHtml(value)}</code>`).join(', ')}</p>` : ''}${response.execution_error ? `<p style="color:red"><strong>${t.testError_label || 'Error:'}:</strong> ${escHtml(response.execution_error)}</p>` : ''}${response.execution_result ? `<p style="color:green"><strong>${t.testResult || 'Result:'}:</strong> ${escHtml(response.execution_result)}</p>` : ''}`; 
    }

    function editConditionLogic(conditionId) { 
        navigate(`/channels/${getChannelIdFromUrl()}/conditions/${conditionId}`); 
    }

    async function toggleDeviceAction(checkbox) { 
        const enabled = checkbox.checked; 
        const fields = document.getElementById('deviceActionFields');
        const deviceSelect = document.getElementById('condDeviceSelect');
        const actionSelect = document.getElementById('condActionSelect');

        fields.style.display = enabled ? 'block' : 'none';
        fields.toggleAttribute('inert', !enabled);

        deviceSelect.disabled = !enabled;
        deviceSelect.required = enabled;
        actionSelect.disabled = !enabled;

        if (enabled) {
            await populateDeviceDropdown();
        } else {
            deviceSelect.value = '';
            actionSelect.value = '';
            actionSelect.required = false;
            actionSelect.disabled = true;
            document.getElementById('condActionSelectGroup').style.display = 'none';
            updateCondActionParams();
        }
    }

    async function populateDeviceDropdown() { 
        const select = document.getElementById('condDeviceSelect'); 
        while (select.options.length > 1) select.remove(1); 
        try { 
            if (!deviceCache) deviceCache = await apiRequest('GET', '/devices'); 
            deviceCache.forEach((device) => select.add(new Option(`${device.name} (${device.brand})`, device.id))); 
        } catch (error) { 
            console.error('Failed to load devices:', error); 
        } 
    }

    // Action templates for a device: its model's templates, or the brand's when
    // the model is not in the catalog (404). Same lookup as device Test and the
    // condition page, so all three offer the same actions.
    const condTemplateCache = {};
    let condTemplates = [];

    async function fetchCondDeviceTemplates(device) {
        const key = `${device.brand || ''}|${device.product_id || ''}`;
        if (condTemplateCache[key]) return condTemplateCache[key];
        let templates = null;
        if (device.product_id) {
            const response = await fetch(`/api/device-templates?product_id=${encodeURIComponent(device.product_id)}`, { credentials: 'include' });
            if (response.ok) templates = (await response.json()) || [];
            else if (response.status !== 404) throw new Error(await response.text() || String(response.status));
        }
        if (templates === null) {
            if (!device.brand) return [];
            const response = await fetch(`/api/device-templates?brand=${encodeURIComponent(device.brand)}`, { credentials: 'include' });
            if (!response.ok) throw new Error(await response.text() || String(response.status));
            templates = (await response.json()) || [];
        }
        condTemplateCache[key] = templates;
        return templates;
    }

    function selectedCondTemplate() {
        const id = document.getElementById('condActionSelect').value;
        return condTemplates.find((template) => String(template.id ?? template.ID) === id) || null;
    }

    let condActionRequest = 0;
    async function updateCondActionSelect() { 
        const select = document.getElementById('condDeviceSelect'); 
        const device = (deviceCache || []).find((item) => item.id === select.value); 
        const group = document.getElementById('condActionSelectGroup'); 
        const actionSelect = document.getElementById('condActionSelect'); 
        const request = ++condActionRequest;

        // A new device always starts with its own action list.
        condTemplates = [];
        while (actionSelect.options.length > 1) actionSelect.remove(1); 
        actionSelect.value = '';
        group.style.display = 'none';
        actionSelect.required = false;
        actionSelect.disabled = true;
        updateCondActionParams();
        if (!device) return;

        let templates = [];
        try {
            templates = await fetchCondDeviceTemplates(device);
        } catch (error) {
            console.error('Failed to load device action templates:', error);
        }
        if (request !== condActionRequest) return;
        condTemplates = templates;
        group.style.display = 'block';
        const placeholder = actionSelect.options[0];
        if (!placeholder.dataset.defaultText) placeholder.dataset.defaultText = placeholder.textContent;
        if (!templates.length) {
            placeholder.textContent = t.noActionsForDevice || 'No actions available for this device';
            return;
        }
        placeholder.textContent = placeholder.dataset.defaultText;
        templates.forEach((template) => actionSelect.add(new Option(
            template.template_name || template.TemplateName || String(template.id ?? template.ID),
            String(template.id ?? template.ID))));
        actionSelect.disabled = false;
        actionSelect.required = true;
        updateCondActionParams(); 
    }

    // Shows the picked action's options (color picker, sliders, selects) with the
    // shared template parameter helpers used by device Test and the condition page.
    function updateCondActionParams() { 
        document.getElementById('condColorGroup').style.display = 'none'; 
        document.getElementById('condBrightnessGroup').style.display = 'none'; 
        const container = document.getElementById('condTemplateParams');
        if (!container) return;
        container.innerHTML = '';
        const template = selectedCondTemplate();
        const params = window.TauchoTemplateParams;
        if (!template || !params) {
            container.style.display = 'none';
            return;
        }
        params.actionParameterNames(template).forEach((name) => {
            const row = document.createElement('div');
            row.className = 'form-group';
            const label = document.createElement('label');
            label.textContent = params.fieldLabel(template, name);
            const { control, input } = params.createInput(template, name);
            input.id = `condParam_${name}`;
            label.htmlFor = input.id;
            row.appendChild(label);
            row.appendChild(control);
            container.appendChild(row);
        });
        container.style.display = container.children.length ? 'block' : 'none';
    }

    function readCondTemplateParams(template) {
        const params = window.TauchoTemplateParams;
        const values = {};
        if (!template || !params) return values;
        params.actionParameterNames(template).forEach((name) => {
            const input = document.getElementById(`condParam_${name}`);
            if (!input) return;
            const value = params.readValue(template, name, input);
            if (value === '' && params.isOptional(template, name)) return;
            values[name] = value;
        });
        return values;
    }

    function selectCondColor(button) { 
        document.querySelectorAll('.color-preset').forEach((item) => item.classList.remove('selected')); 
        button.classList.add('selected'); 
    }

    // ====== NEW: Device Action Parameters Functions ======

    function parseJSON(str) {
        try {
            return JSON.parse(str);
        } catch (e) {
            return null;
        }
    }

    async function loadDeviceTemplates(brand) {
        // Load device action templates for a specific brand
        // This could fetch from an API endpoint or use predefined templates
        // For now, we'll use common templates based on brand
        const templates = {
            govee: {
                brightness: { state: 'on', brightness: 50, transition_ms: 300 },
                color: { state: 'on', color_rgb: '#FF0000', effect: 'none', brightness: 100 },
                on: { state: 'on' },
                off: { state: 'off' }
            },
            hue: {
                brightness: { state: true, brightness: 254, transition: 4 },
                color: { state: true, color_xy: [0.3, 0.3], brightness: 254 },
                on: { state: true },
                off: { state: false }
            },
            lifx: {
                brightness: { power: 'on', brightness: 0.5, duration: 1.0 },
                color: { power: 'on', color: 'rgb(255,0,0)', brightness: 1.0, duration: 1.0 },
                on: { power: 'on' },
                off: { power: 'off' }
            },
            wled: {
                brightness: { bri: 128 },
                on: { on: true },
                off: { on: false }
            }
        };
        return templates[brand.toLowerCase()] || {};
    }

    function updateParamNameDropdown() {
        const bodyText = document.getElementById('condDeviceActionBody')?.value || '';
        const body = parseJSON(bodyText);
        const select = document.getElementById('condParamName');
        
        if (!body || typeof body !== 'object') {
            select.innerHTML = `<option value="">${t['channelLayout.selectParam'] || 'Select parameter...'}</option>`;
            return;
        }

        const keys = Object.keys(body);
        select.innerHTML = `<option value="">${t['channelLayout.selectParam'] || 'Select parameter...'}</option>` +
            keys.map(key => `<option value="${key}">${key}</option>`).join('');
    }

    function updateEvaluatorUI() {
        const type = document.getElementById('evaluatorType')?.value || '';
        const container = document.getElementById('evaluatorUIContainer');
        
        if (!type) {
            container.innerHTML = '';
            return;
        }

        let html = '';

        switch(type) {
            case 'extract_number':
                html = `
                    <div class="form-group">
                        <label for="evaluatorRange">${t['channelLayout.numberRange'] || 'Number Range'}</label>
                        <input type="text" id="evaluatorRange" placeholder="0-100" value="0-100" oninput="updateResultPreview()">
                        <small>${t['channelLayout.numberRangeHelp'] || 'Extracts number from text within this range'}</small>
                    </div>
                `;
                break;
            case 'extract_hex_color':
                html = `
                    <div class="form-help">
                        ${t['channelLayout.hexColorHelp'] || 'Auto-detects hex color codes in format #RRGGBB'}
                    </div>
                `;
                break;
            case 'extract_text':
                html = `
                    <div class="form-group">
                        <label for="evaluatorTextPattern">${t['channelLayout.textPattern'] || 'Text Pattern'}</label>
                        <input type="text" id="evaluatorTextPattern" placeholder="keyword or pattern" oninput="updateResultPreview()">
                        <small>${t['channelLayout.textPatternHelp'] || 'Extracts text matching this pattern'}</small>
                    </div>
                `;
                break;
            case 'regex_extract':
                html = `
                    <div class="form-group">
                        <label for="evaluatorRegex">${t['channelLayout.regexPattern'] || 'Regular Expression'}</label>
                        <input type="text" id="evaluatorRegex" placeholder="(.+)" value="(.+)" oninput="updateResultPreview()">
                        <small>${t['channelLayout.regexPatternHelp'] || 'Regex to extract value (use capturing groups)'}</small>
                    </div>
                `;
                break;
            case 'conditional':
                html = `
                    <div class="form-group">
                        <label>${t['channelLayout.conditionalHelp'] || 'Execute condition if value is matched'}</label>
                        <textarea id="evaluatorConditional" placeholder='{"Operator":"IF_GREATER_THAN","Variables":["$gift_value","1000"],"Result":"party"}' class="json-editor" rows="6" oninput="updateResultPreview()"></textarea>
                        <small>${t['channelLayout.conditionalPatternHelp'] || 'Enter conditional logic as JSON'}</small>
                    </div>
                `;
                break;
            case 'fixed_value':
                html = `
                    <div class="form-group">
                        <label for="evaluatorFixedValue">${t['channelLayout.fixedValue'] || 'Fixed Value'}</label>
                        <input type="text" id="evaluatorFixedValue" placeholder="fixed value" oninput="updateResultPreview()">
                        <small>${t['channelLayout.fixedValueHelp'] || 'Always use this value'}</small>
                    </div>
                `;
                break;
        }

        container.innerHTML = html;
    }

    function updateResultPreview() {
        const bodyText = document.getElementById('condDeviceActionBody')?.value || '';
        const paramName = document.getElementById('condParamName')?.value || '';
        const previewContainer = document.getElementById('resultPreview');
        const previewContent = document.getElementById('resultPreviewContent');

        if (!bodyText || !paramName) {
            previewContainer.style.display = 'none';
            return;
        }

        const body = parseJSON(bodyText);
        if (!body) {
            previewContainer.style.display = 'none';
            return;
        }

        // Simulate a computed value based on evaluator type
        const type = document.getElementById('evaluatorType')?.value || '';
        let computedValue = '';

        switch(type) {
            case 'extract_number':
                const range = document.getElementById('evaluatorRange')?.value || '0-100';
                computedValue = '75'; // Example
                break;
            case 'extract_hex_color':
                computedValue = '#00FF00'; // Example
                break;
            case 'extract_text':
                computedValue = 'extracted_text'; // Example
                break;
            case 'regex_extract':
                computedValue = 'matched_value'; // Example
                break;
            case 'fixed_value':
                computedValue = document.getElementById('evaluatorFixedValue')?.value || 'value';
                break;
            default:
                return;
        }

        // Clone body and replace parameter
        const result = JSON.parse(JSON.stringify(body));
        result[paramName] = isNaN(computedValue) ? computedValue : parseFloat(computedValue);

        previewContainer.style.display = 'block';
        previewContent.textContent = JSON.stringify(result, null, 2);
    }

    function buildEvaluatorLogic() {
        // Build the evaluator ConditionLogic structure from the UI
        const type = document.getElementById('evaluatorType')?.value || '';
        
        const logic = { Operator: '' };

        switch(type) {
            case 'extract_number':
                const range = document.getElementById('evaluatorRange')?.value || '0-100';
                logic.Operator = 'EXTRACT_NUMBER';
                logic.Variables = [range];
                break;
            case 'extract_hex_color':
                logic.Operator = 'EXTRACT_HEX_COLOR';
                break;
            case 'extract_text':
                const pattern = document.getElementById('evaluatorTextPattern')?.value || '';
                logic.Operator = 'EXTRACT_TEXT';
                logic.Variables = [pattern];
                break;
            case 'regex_extract':
                const regex = document.getElementById('evaluatorRegex')?.value || '(.+)';
                logic.Operator = 'REGEX_EXTRACT';
                logic.Variables = [regex];
                break;
            case 'conditional':
                const condText = document.getElementById('evaluatorConditional')?.value || '';
                const condLogic = parseJSON(condText);
                return condLogic || logic;
            case 'fixed_value':
                const fixedVal = document.getElementById('evaluatorFixedValue')?.value || '';
                logic.Operator = 'FIXED_VALUE';
                logic.Variables = [fixedVal];
                break;
        }

        return logic;
    }

    // ====== END Device Action Parameters Functions ======

    const testModal = document.getElementById('testConditionModal');
    if (testModal) {
        testModal.querySelectorAll('.close, .btn-secondary').forEach((button) => {
            if (button.getAttribute('onclick')?.includes('testConditionModal')) {
                button.setAttribute('onclick', 'closeTestConditionModal()');
            }
        });
    }

    Object.assign(window, { 
        loadWatches, filterConds, openAddConditionModal, startEditConditionName, populateEventSelect,
        updateCondEventFields, saveCondition, toggleCondition, deleteCondition, openTestConditionModal, 
        closeTestConditionModal, updateTestEventParams, runConditionTest, displayTestResults, toggleDeviceAction, populateDeviceDropdown,
        updateCondActionSelect, updateCondActionParams, selectCondColor, editConditionLogic, navigate, route,
        updateParamNameDropdown, updateEvaluatorUI, updateResultPreview, buildEvaluatorLogic
    });

    Promise.all([route(), window.ChannelsSidebar.init({ onChannelsChanged: route })]);

    // /channels/{id}/conditions?add=1 (the channel page's "Add condition"
    // button) opens the Add Condition popup right away.
    if (new URLSearchParams(window.location.search).get('add') === '1') {
        const url = new URL(window.location.href);
        url.searchParams.delete('add');
        window.history.replaceState(null, '', url.pathname + url.search + url.hash);
        openAddConditionModal();
    }
})();
