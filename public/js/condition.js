/**
 * DeviceActionHandler - Manages device group, template, and flexible parameter configuration
 * Supports: static values, event extraction (via condition logic), and JSON editors for complex objects
 * Uses modal dialog for template and parameter selection
 */
function conditionUiMessage(key, fallback) {
    // globalThis is window in the browser; tests run without a window.
    return globalThis._i18nMsg?.[key] || fallback;
}

function parseDeviceTemplateBody(bodyTemplate) {
    if (typeof bodyTemplate !== 'string') return bodyTemplate;

    // Temporarily quote placeholders so both string and raw-value slots can be parsed as JSON.
    let markerPrefix = '__TAUCHO_TEMPLATE_PLACEHOLDER_';
    while (bodyTemplate.includes(markerPrefix)) markerPrefix += '_';

    const placeholders = [];
    let jsonTemplate = '';
    let insideString = false;
    let escaped = false;

    for (let index = 0; index < bodyTemplate.length;) {
        const isPlaceholderStart = bodyTemplate[index] === '{' &&
            bodyTemplate[index - 1] !== '{' &&
            bodyTemplate[index + 1] !== '{';
        const match = !escaped && isPlaceholderStart
            ? bodyTemplate.slice(index).match(/^\{([A-Za-z0-9_][A-Za-z0-9_.-]*)\}/)
            : null;

        if (match) {
            const marker = `${markerPrefix}${placeholders.length}__`;
            placeholders.push([marker, match[0]]);
            jsonTemplate += insideString ? marker : JSON.stringify(marker);
            index += match[0].length;
            continue;
        }

        const character = bodyTemplate[index];
        jsonTemplate += character;
        if (insideString) {
            if (escaped) {
                escaped = false;
            } else if (character === '\\') {
                escaped = true;
            } else if (character === '"') {
                insideString = false;
            }
        } else if (character === '"') {
            insideString = true;
        }
        index++;
    }

    const parsedBody = JSON.parse(jsonTemplate);
    const restorePlaceholders = value => {
        if (typeof value === 'string') {
            return placeholders.reduce(
                (restored, [marker, placeholder]) => restored.split(marker).join(placeholder),
                value
            );
        }
        if (Array.isArray(value)) return value.map(restorePlaceholders);
        if (value && typeof value === 'object') {
            return Object.fromEntries(
                Object.entries(value).map(([key, child]) => [
                    restorePlaceholders(key),
                    restorePlaceholders(child)
                ])
            );
        }
        return value;
    };

    return restorePlaceholders(parsedBody);
}

class DeviceActionHandler {
    constructor(containerElement, options = {}) {
        this.mainContainer = typeof containerElement === 'string' 
            ? document.getElementById(containerElement) 
            : containerElement;
        
        if (!this.mainContainer) {
            throw new Error('containerElement is required and must exist in DOM');
        }

        this.modalElement = document.getElementById('deviceActionModal');
        if (!this.modalElement) {
            throw new Error('deviceActionModal element not found in DOM');
        }

        this.platform = options.platform || '';
        this.eventFieldOptions = options.eventFieldOptions || [];
        this.jsonTextarea = options.jsonTextarea;
        this.conditionEditor = options.conditionEditor; // Reference to main condition editor for logic builder
        
        this.deviceGroups = [];
        this.templates = {};
        this.selectedGroupId = null;
        this.selectedTemplateId = null;
        this.selectedTemplate = null;
        this.deviceIdentifyParameters = [];  // Parameters to exclude from user configuration
        
        // Parameter configuration: path -> {mode, value, evaluator}
        // mode: 'static' | 'flexible' | 'json'
        this.parameterConfigs = {};
        
        this.init();
    }

    async init() {
        try {
            this.deviceGroups = await this.fetchDeviceGroups();
            this.renderGroupSelector();
            this.attachGroupChangeListener();
            if (this.jsonTextarea?.value.trim()) {
                this.loadFromJson();
            }
            this.initRevertControl();
            await this.loadGroupDeviceNames();
        } catch (error) {
            console.error('Failed to initialize DeviceActionHandler:', error);
        }
    }

    attachGroupChangeListener() {
        const groupSelect = this.mainContainer.querySelector('#deviceActionGroup');
        if (groupSelect) {
            groupSelect.addEventListener('change', (e) => this.onGroupSelected(e.target.value));
        }
    }

    renderGroupSelector() {
        const groupSelect = this.mainContainer.querySelector('#deviceActionGroup');
        if (!groupSelect) return;
        
        groupSelect.innerHTML = `<option value="">${conditionUiMessage('condition.ui.selectDeviceGroup', 'No device (select a device group to trigger)')}</option>`;
        this.deviceGroups.forEach(group => {
            const option = document.createElement('option');
            option.value = group.id || group.ID;
            option.textContent = group.devices?.length === 1
                ? (group.devices[0].name || group.devices[0].id || conditionUiMessage('condition.ui.unnamed', 'Unnamed'))
                : (group.name || group.Name || conditionUiMessage('condition.ui.unnamed', 'Unnamed'));
            groupSelect.appendChild(option);
        });
        if (this.selectedGroupId) {
            groupSelect.value = this.selectedGroupId;
        }
    }

    async loadGroupDeviceNames() {
        const response = await fetch('/api/devices', { method: 'GET', credentials: 'include' });
        if (!response.ok) throw new Error('Failed to fetch devices for group labels');
        const devices = await response.json();
        if (!Array.isArray(devices)) throw new Error('Invalid devices response for group labels');
        this.deviceGroups.forEach(group => {
            const groupId = group.id || group.ID;
            group.devices = devices.filter(device => device.device_group_id === groupId);
        });
        this.renderGroupSelector();
    }

    async fetchDeviceGroups() {
        try {
            const response = await fetch('/api/device-groups', {
                method: 'GET',
                credentials: 'include'
            });
            if (!response.ok) throw new Error('Failed to fetch device groups');
            return await response.json();
        } catch (error) {
            console.error('Error fetching device groups:', error);
            return [];
        }
    }

    async fetchTemplatesByBrand(brand) {
        if (this.templates[brand]) {
            return this.templates[brand];
        }
        
        try {
            const response = await fetch(`/api/device-templates?brand=${encodeURIComponent(brand)}`, {
                method: 'GET',
                credentials: 'include'
            });
            if (!response.ok) throw new Error('Failed to fetch templates');
            const templates = await response.json();
            this.templates[brand] = templates || [];
            return this.templates[brand];
        } catch (error) {
            console.error('Error fetching templates:', error);
            return [];
        }
    }

    // Action templates for a group's devices. Same rule as the device page
    // Test button (public/js/devices.js fetchDeviceActionTemplates): the
    // templates linked to the first device's model, or the brand's templates
    // when the model is not in the catalog.
    async fetchTemplatesForDevice(device) {
        if (!device) return [];
        const key = `${device.brand || ''}|${device.product_id || ''}`;
        this.deviceTemplates = this.deviceTemplates || {};
        if (this.deviceTemplates[key]) return this.deviceTemplates[key];
        if (device.product_id) {
            try {
                const response = await fetch(`/api/device-templates?product_id=${encodeURIComponent(device.product_id)}`, {
                    method: 'GET',
                    credentials: 'include'
                });
                if (response.ok) {
                    const templates = (await response.json()) || [];
                    this.deviceTemplates[key] = templates;
                    return templates;
                }
                if (response.status !== 404) throw new Error('Failed to fetch templates');
            } catch (error) {
                console.error('Error fetching templates:', error);
                return [];
            }
        }
        return device.brand ? this.fetchTemplatesByBrand(device.brand) : [];
    }

    // Action templates every device of a group can run: the templates of each
    // distinct device model, intersected, so a group never offers an action
    // that one of its devices' products does not support.
    async fetchTemplatesForGroup(devices) {
        const list = (devices || []).filter(Boolean);
        if (!list.length) return [];
        const seen = new Set();
        const distinct = list.filter(device => {
            const key = `${device.brand || ''}|${device.product_id || ''}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
        const perModel = await Promise.all(distinct.map(device => this.fetchTemplatesForDevice(device)));
        const templateKey = template => String(template.id ?? template.ID);
        const [first, ...rest] = perModel;
        const restIds = rest.map(templates => new Set((templates || []).map(templateKey)));
        return (first || []).filter(template => restIds.every(ids => ids.has(templateKey(template))));
    }

    async fetchTemplateById(templateId) {
        try {
            const response = await fetch(`/api/device-templates/get?id=${encodeURIComponent(templateId)}`, {
                method: 'GET',
                credentials: 'include'
            });
            if (!response.ok) throw new Error('Failed to fetch template');
            return await response.json();
        } catch (error) {
            console.error('Error fetching template:', error);
            return null;
        }
    }

    async fetchGroupDetails(groupId) {
        try {
            const response = await fetch(`/api/device-groups/get?id=${encodeURIComponent(groupId)}`, {
                method: 'GET',
                credentials: 'include'
            });
            if (!response.ok) throw new Error('Failed to fetch group details');
            return await response.json();
        } catch (error) {
            console.error('Error fetching group details:', error);
            return null;
        }
    }

    renderGroupDevices(group) {
        const container = this.mainContainer.querySelector('#deviceActionGroupDevices');
        if (!container) return;

        container.innerHTML = '';
        if (!group) {
            container.style.display = 'none';
            return;
        }

        const devices = group.devices || [];
        if (devices.length === 1) {
            container.style.display = 'none';
            return;
        }
        const label = document.createElement('div');
        label.className = 'group-devices-label';
        label.textContent = `${container.dataset.label || conditionUiMessage('condition.deviceAction.includedDevices', 'Included devices')} (${devices.length})`;
        container.appendChild(label);

        if (devices.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'group-devices-empty';
            empty.textContent = container.dataset.empty || conditionUiMessage('condition.deviceAction.noDevices', 'No devices in this group');
            container.appendChild(empty);
        } else {
            const list = document.createElement('ul');
            devices.forEach(device => {
                const item = document.createElement('li');
                const name = document.createElement('strong');
                name.textContent = device.name || device.id || conditionUiMessage('condition.ui.unnamed', 'Unnamed');
                item.appendChild(name);
                const details = [device.brand, device.product_name, device.room].filter(Boolean).join(' / ');
                if (details) {
                    item.appendChild(document.createTextNode(` — ${details}`));
                }
                list.appendChild(item);
            });
            container.appendChild(list);
        }
        container.style.display = 'block';
    }

    async showGroupDevices(groupId) {
        if (!groupId) {
            this.renderGroupDevices(null);
            return null;
        }
        const group = await this.fetchGroupDetails(groupId);
        // Ignore stale responses if the selection changed while fetching
        if (groupId !== this.selectedGroupId) return group;
        this.renderGroupDevices(group);
        return group;
    }

    async onGroupSelected(groupId) {
        let previousAction = null;
        if (this.selectedTemplateId && this.selectedTemplate) {
            try {
                previousAction = this.buildActionParams();
            } catch (error) {
                console.warn('Cannot retain incomplete device action:', error);
            }
        }
        const selectionVersion = this.selectionVersion = (this.selectionVersion || 0) + 1;
        this.selectedGroupId = groupId || null;
        this.resetActionConfiguration();
        this.closeModal();
        if (this.jsonTextarea) {
            this.jsonTextarea.value = JSON.stringify({ device_group_id: this.selectedGroupId, template_id: null, device_action_body: null });
        }
        this.updateRevertVisibility();
        this.refreshRevertSupport();
        if (!groupId) {
            this.renderGroupDevices(null);
            return;
        }
        
        try {
            // Fetch full group details including devices and brand
            const group = await this.showGroupDevices(groupId);
            if (selectionVersion !== this.selectionVersion) return;
            if (group && group.devices && group.devices.length > 0) {
                const templates = await this.fetchTemplatesForGroup(group.devices);
                if (selectionVersion !== this.selectionVersion) return;
                this.renderTemplateSelector(templates);
                const matchingTemplate = previousAction?.template_id != null
                    ? templates.find(template => String(template.id || template.ID) === previousAction.template_id)
                    : null;
                if (matchingTemplate) {
                    this.selectedTemplateId = previousAction.template_id;
                    this.selectedTemplate = { ...matchingTemplate, actionBody: previousAction.device_action_body };
                    this.deviceIdentifyParameters = matchingTemplate.device_identify_parameters || [];
                    this.modalElement.querySelector('#modal_deviceActionTemplate').value = this.selectedTemplateId;
                    this.renderParameterForm();
                }
                this.openModal();
            }
        } catch (error) {
            console.error('Failed to fetch group details:', error);
        }
    }

    resetActionConfiguration() {
        this.selectedTemplateId = null;
        this.selectedTemplate = null;
        this.parameterConfigs = {};
        this.parameterEditors = {};
        this.deviceIdentifyParameters = [];
        this.configurationError = null;
        this.hideParameterForm();
        this.hideCustomTemplateInput();
        const parameters = this.modalElement.querySelector('#modal_deviceActionParams');
        if (parameters) parameters.innerHTML = '';
        const customInput = this.modalElement.querySelector('#modal_customTemplateJSON');
        if (customInput) customInput.value = '';
        const selector = this.modalElement.querySelector('#modal_deviceActionTemplate');
        if (selector) selector.value = '';
    }

    renderTemplateSelector(templates) {
        const templateSelect = this.modalElement.querySelector('#modal_deviceActionTemplate');
        if (!templateSelect) return;
        
        if (!templates || templates.length === 0) {
            templateSelect.innerHTML = `<option value="">${conditionUiMessage('condition.ui.noTemplatesAvailable', 'No templates available')}</option><option value="__custom__">${conditionUiMessage('condition.deviceAction.customTemplate', 'Custom Template (JSON)')}</option>`;
            templateSelect.disabled = false;
        } else {
            templateSelect.disabled = false;
            templateSelect.innerHTML = `<option value="">${conditionUiMessage('condition.selectTemplate', 'Select template...')}</option>`;
            templates.forEach(template => {
                const option = document.createElement('option');
                option.value = template.id || template.ID;
                option.textContent = template.template_name || template.TemplateName || conditionUiMessage('condition.ui.unnamed', 'Unnamed');
                templateSelect.appendChild(option);
            });
            
            // Add custom template option at the end
            const customOption = document.createElement('option');
            customOption.value = '__custom__';
            customOption.textContent = conditionUiMessage('condition.deviceAction.customTemplate', 'Custom Template (JSON)');
            templateSelect.appendChild(customOption);
            
        }
        templateSelect.onchange = (e) => this.onTemplateSelected(e.target.value);
    }

    async onTemplateSelected(templateId) {
        const selectionVersion = this.selectionVersion = (this.selectionVersion || 0) + 1;
        this.hideParameterForm();
        this.parameterEditors = {};
        if (!templateId) {
            this.selectedTemplateId = null;
            this.selectedTemplate = null;
            this.hideParameterForm();
            this.hideCustomTemplateInput();
            return;
        }
        
        // Handle custom template
        if (templateId === '__custom__') {
            this.selectedTemplateId = '__custom__';
            this.parameterConfigs = {};
            this.selectedTemplate = null;
            this.parameterEditors = {};
            this.deviceIdentifyParameters = [];  // Reset for custom templates
            this.showCustomTemplateInput();
            if (this.modalElement.querySelector('#modal_customTemplateJSON')?.value.trim()) {
                this.onCustomTemplateChange();
            }
            return;
        }
        
        // Handle regular template
        this.hideCustomTemplateInput();
        this.selectedTemplateId = templateId;
        this.selectedTemplate = null;
        this.parameterConfigs = {};
        this.parameterEditors = {};
        
        try {
            const template = await this.fetchTemplateById(templateId);
            if (selectionVersion !== this.selectionVersion) return;
            if (!template) throw new Error('Selected action template is unavailable');
            
            // Store device identify parameters for later validation exclusion
            this.deviceIdentifyParameters = template.device_identify_parameters || [];
            
            this.selectedTemplate = {
                ...template,
                actionBody: parseDeviceTemplateBody(template.body_template)
            };
            
            this.renderParameterForm();
        } catch (error) {
            if (selectionVersion !== this.selectionVersion) return;
            console.error('Failed to load template:', error);
            this.selectedTemplate = null;
        }
    }

    showCustomTemplateInput() {
        const customContainer = this.modalElement.querySelector('#modal_customTemplateContainer');
        const paramContainer = this.modalElement.querySelector('#modal_paramSectionContainer');
        
        if (customContainer) {
            customContainer.style.display = 'block';
            
            const textarea = customContainer.querySelector('#modal_customTemplateJSON');
            if (textarea) {
                textarea.onchange = () => this.onCustomTemplateChange();
            }
        }
        
        if (paramContainer) {
            paramContainer.style.display = 'none';
        }
    }

    hideCustomTemplateInput() {
        const customContainer = this.modalElement.querySelector('#modal_customTemplateContainer');
        if (customContainer) {
            customContainer.style.display = 'none';
        }
    }

    onCustomTemplateChange() {
        const textarea = this.modalElement.querySelector('#modal_customTemplateJSON');
        if (!textarea) return;
        
        try {
            const template = JSON.parse(textarea.value);
            this.validateActionBody(template);
            this.selectedTemplate = { actionBody: template };
            this.parameterConfigs = {};
            this.renderParameterForm();
        } catch (e) {
            // Invalid JSON - just hide params for now
            const paramContainer = this.modalElement.querySelector('#modal_paramSectionContainer');
            if (paramContainer) {
                paramContainer.style.display = 'none';
            }
            console.warn('Invalid custom template JSON:', e);
        }
    }

    renderParameterForm() {
        const paramContainer = this.modalElement.querySelector('#modal_deviceActionParams');
        const paramSection = this.modalElement.querySelector('#modal_paramSectionContainer');
        
        if (!paramContainer || !this.selectedTemplateId) {
            this.hideParameterForm();
            return;
        }
        
        paramContainer.innerHTML = '';
        
        if (!this.selectedTemplate) {
            this.hideParameterForm();
            return;
        }
        
        let templateBody = this.selectedTemplate.actionBody;
        if (!templateBody) {
            paramSection.style.display = 'none';
            return;
        }
        
        // Parse if it's a JSON string
        if (typeof templateBody === 'string') {
            try {
                templateBody = JSON.parse(templateBody);
            } catch (e) {
                console.error('Could not parse template body:', e);
                paramSection.style.display = 'none';
                return;
            }
        }
        
        const hasParameterConstraints = this.selectedTemplateId !== '__custom__' &&
            Object.prototype.hasOwnProperty.call(this.selectedTemplate, 'parameter_constraints');
        const parameterConstraints = hasParameterConstraints
            ? (this.selectedTemplate.parameter_constraints || {})
            : {};
        const uiFields = new Map((this.selectedTemplate.ui_fields || []).map(field => [
            field.key || field.name,
            field
        ]));
        // Template actions use the shared parameter list (template-params.js), the same
        // one the device Test modal shows.
        const paramPaths = hasParameterConstraints
            ? TauchoTemplateParams.actionParameterNames({
                ...this.selectedTemplate,
                device_identify_parameters: this.deviceIdentifyParameters
            })
            : this.extractParameterPaths(templateBody)
                .filter(path => !this.deviceIdentifyParameters.includes(path));
        this.parameterEditors = {};
        
        if (paramPaths.length === 0) {
            paramSection.style.display = 'none';
            return;
        }
        
        paramSection.style.display = 'block';
        
        // Render each parameter
        paramPaths.forEach((path, index) => {
            const uiField = uiFields.get(path);
            const div = document.createElement('div');
            div.className = 'parameter-config-card';
            div.setAttribute('data-param-path', path);
            
            // Create header
            const header = document.createElement('div');
            header.className = 'param-header';
            const headerTitle = document.createElement('strong');
            headerTitle.textContent = TauchoTemplateParams.fieldLabel(this.selectedTemplate, path);
            header.appendChild(headerTitle);
            const constraint = parameterConstraints[path];
            const details = [];
            if (constraint?.type || uiField?.type) details.push(constraint?.type || uiField.type);
            const min = uiField?.min ?? constraint?.min;
            const max = uiField?.max ?? constraint?.max;
            if (min != null || max != null) {
                details.push(`${min ?? 'no minimum'} to ${max ?? 'no maximum'}`);
            }
            const unit = uiField?.unit || constraint?.unit;
            if (unit) details.push(unit);
            const format = uiField?.format || constraint?.format;
            if (format) details.push(format);
            if (details.length) {
                const constraintDetails = document.createElement('small');
                constraintDetails.className = 'param-constraint-details';
                constraintDetails.textContent = details.join(' · ');
                header.appendChild(constraintDetails);
            }
            div.appendChild(header);
            
            // Create mode selection
            const modesDiv = document.createElement('div');
            modesDiv.className = 'param-modes';
            
            const constraintDefault = constraint && typeof constraint === 'object'
                ? constraint.default
                : undefined;
            const value = this.selectedTemplate.parameter_defaults?.[path] ??
                constraintDefault ??
                templateBody[path];
            const initialValue = typeof value === 'string' && /^\{[^{}]+\}$/.test(value)
                ? undefined
                : value;
            const config = this.parameterConfigs[path] || (value && typeof value === 'object' && value.Operator
                ? { mode: 'flexible', evaluator: value }
                : { mode: 'static', value: initialValue });
            this.parameterConfigs[path] = config;
            
            // Static mode radio
            const staticLabel = document.createElement('label');
            const staticRadio = document.createElement('input');
            staticRadio.type = 'radio';
            staticRadio.name = `param_mode_${path}`;
            staticRadio.value = 'static';
            staticRadio.className = 'param-mode-radio';
            staticRadio.checked = (config.mode === 'static');
            staticLabel.appendChild(staticRadio);
            staticLabel.appendChild(document.createTextNode(conditionUiMessage('condition.ui.staticValue', 'Static Value')));
            modesDiv.appendChild(staticLabel);
            
            // Flexible mode radio
            const flexibleLabel = document.createElement('label');
            const flexibleRadio = document.createElement('input');
            flexibleRadio.type = 'radio';
            flexibleRadio.name = `param_mode_${path}`;
            flexibleRadio.value = 'flexible';
            flexibleRadio.className = 'param-mode-radio';
            flexibleRadio.checked = (config.mode === 'flexible');
            flexibleLabel.appendChild(flexibleRadio);
            flexibleLabel.appendChild(document.createTextNode(conditionUiMessage('condition.ui.flexibleFromEvent', 'Flexible (From Event)')));
            modesDiv.appendChild(flexibleLabel);
            
            div.appendChild(modesDiv);
            
            // Create inputs container
            const inputsDiv = document.createElement('div');
            inputsDiv.className = 'param-inputs';
            
            const drawingAreaIdBase = `paramsinput_${index}`;

            const fieldType = String(uiField?.type || constraint?.type || 'text').toLowerCase();
            const isSelect = fieldType === 'select' || Array.isArray(uiField?.options);
            const isToggle = fieldType === 'toggle';
            const isSlider = fieldType === 'slider' || fieldType === 'range';
            const isColor = fieldType === 'color';
            const isNumeric = isSlider || ['integer', 'number', 'float'].includes(fieldType);
            const staticInput = document.createElement(isSelect ? 'select' : 'input');
            staticInput.id = drawingAreaIdBase + '_static';
            if (!isSelect) {
                staticInput.type = isToggle
                    ? 'checkbox'
                    : isSlider
                        ? 'range'
                        : isColor
                            ? 'color'
                            : isNumeric ? 'number' : 'text';
            }
            if (isSelect) {
                const options = (uiField?.options || []).map(option => {
                    if (option && typeof option === 'object' && !Array.isArray(option)) {
                        const optionValue = option.value ?? option.id ?? option.key ?? '';
                        return {
                            value: optionValue,
                            label: option.label ?? option.name ?? optionValue
                        };
                    }
                    return { value: option, label: option };
                });
                options.forEach(({ value: optionValue, label }) => {
                    const option = document.createElement('option');
                    option.value = String(optionValue ?? '');
                    option.textContent = String(label ?? '');
                    option.dataset.valueType = typeof optionValue;
                    staticInput.appendChild(option);
                });
                if (config.value != null) {
                    const selected = options.find(option =>
                        String(option.value) === String(config.value) ||
                        String(option.label) === String(config.value)
                    );
                    if (selected) staticInput.value = String(selected.value);
                }
            } else if (isToggle) {
                staticInput.checked = config.mode === 'static' &&
                    (config.value === true || config.value === 1 ||
                        ['true', '1', 'on'].includes(String(config.value).toLowerCase()));
            } else if (isColor) {
                staticInput.value = this.formatColorPickerValue(config.value);
            } else {
                const min = uiField?.min ?? constraint?.min;
                const max = uiField?.max ?? constraint?.max;
                if (min != null) staticInput.min = String(min);
                if (max != null) staticInput.max = String(max);
                if (isSlider || isNumeric) {
                    const step = uiField?.step ?? constraint?.step;
                    staticInput.step = step != null
                        ? String(step)
                        : (String(constraint?.type || fieldType).toLowerCase() === 'integer' ? '1' : 'any');
                }
                staticInput.value = config.mode === 'static'
                    ? (typeof config.value === 'string' ? config.value : (JSON.stringify(config.value) ?? ''))
                    : '';
            }
            staticInput.className = 'param-static-input';
            if (isToggle) staticInput.classList.add('param-toggle-input');
            staticInput.setAttribute('data-path', path);
            staticInput.setAttribute('data-mode', 'static');
            if (!isSelect && !isToggle && !isSlider && !isColor) {
                staticInput.placeholder = uiField?.placeholder ||
                    conditionUiMessage('condition.ui.staticValuePlaceholder', 'Static value (numbers, booleans and objects accept JSON)');
            }
            staticInput.style.display = (config.mode === 'static') ? 'block' : 'none';
            let rangeOutput = null;
            if (isSlider) {
                const rangeControl = document.createElement('div');
                rangeControl.className = 'param-range-control';
                rangeControl.appendChild(staticInput);
                rangeOutput = document.createElement('output');
                rangeOutput.className = 'param-range-value';
                const rangeUnit = uiField?.unit || constraint?.unit;
                rangeOutput.textContent = `${staticInput.value}${rangeUnit ? ` ${rangeUnit}` : ''}`;
                rangeControl.appendChild(rangeOutput);
                rangeControl.style.display = (config.mode === 'static') ? 'flex' : 'none';
                inputsDiv.appendChild(rangeControl);
            } else {
                inputsDiv.appendChild(staticInput);
            }
            if (config.mode === 'static') {
                config.value = this.readStaticParameterValue(staticInput, path);
            }
            
            // NOW initialize ConditionEditor for flexible input
            // Create with unique IDs for drawing areas
            const drawingArea = document.createElement('div');
            drawingArea.id = drawingAreaIdBase + '_drawingArea';
            drawingArea.style.border = '1px solid #ddd';
            drawingArea.style.borderRadius = '6px';
            drawingArea.style.backgroundColor = '#f9f9f9';
            drawingArea.style.width = '60%';
            drawingArea.style.display = (config.mode === 'flexible') ? 'block' : 'none';
            drawingArea.setAttribute('data-param-path', path);
            drawingArea.classList.add('paraminput_top');
            inputsDiv.appendChild(drawingArea);
            
            // Flexible input - create textarea for ConditionEditor
            const flexibleTextarea = document.createElement('textarea');
            flexibleTextarea.id = drawingAreaIdBase + '_flexible';
            flexibleTextarea.className = 'param-flexible-input condition-textarea';
            flexibleTextarea.setAttribute('data-path', path);
            flexibleTextarea.setAttribute('data-mode', 'flexible');
            flexibleTextarea.style.display = (config.mode === 'flexible') ? 'block' : 'none';
            flexibleTextarea.style.minHeight = '150px';
            
            // Initialize with evaluator or empty structure
            if (config.mode === 'flexible' && config.evaluator) {
                flexibleTextarea.value = JSON.stringify(config.evaluator, null, 2);
            } else {
                flexibleTextarea.value = JSON.stringify({ "Operator": "WHOLESENTENCE", "SubConditions": [], "Variables": [] }, null, 2);
            }
            inputsDiv.appendChild(flexibleTextarea);
            
            div.appendChild(inputsDiv);
            paramContainer.appendChild(div);
            
            // Create ConditionEditor instance for this parameter
            try {
                const conditionEditor = new ConditionEditor(flexibleTextarea, {
                    baseType: 'WHOLESENTENCE',
                    drawingArea: drawingArea,
                    logicDescriptionArea: null,
                    platform: this.platform,
                    eventType: '',
                    eventFieldOptions: this.eventFieldOptions,
                    colorSource: isColor
                });
                
                // Store reference
                if (!this.parameterEditors) {
                    this.parameterEditors = {};
                }
                this.parameterEditors[path] = conditionEditor;
            } catch (e) {
                console.error(`Failed to initialize ConditionEditor for parameter ${path}:`, e);
            }
            
            // Attach event listeners for mode selection
            this.attachParameterModeListeners(div, path);
        });
        
        this.updateJsonFromForm();
    }

    hideParameterForm() {
        const paramSection = this.modalElement.querySelector('#modal_paramSectionContainer');
        if (paramSection) {
            paramSection.style.display = 'none';
        }
    }

    attachParameterModeListeners(containerDiv, paramPath) {
        const radios = containerDiv.querySelectorAll('.param-mode-radio');
        const staticInput = containerDiv.querySelector('[data-mode="static"]');
        const flexibleTextarea = containerDiv.querySelector('[data-mode="flexible"]');
        const drawingArea = containerDiv.querySelector('[data-param-path]');
        const rangeControl = containerDiv.querySelector('.param-range-control');
        const rangeOutput = containerDiv.querySelector('.param-range-value');
        
        radios.forEach(radio => {
            radio.addEventListener('change', () => {
                const selectedMode = radio.value;
                this.parameterConfigs[paramPath] = this.parameterConfigs[paramPath] || {};
                this.parameterConfigs[paramPath].mode = selectedMode;
                if (selectedMode === 'flexible') {
                    this.parameterConfigs[paramPath].evaluator = JSON.parse(flexibleTextarea.value);
                } else if (this.parameterConfigs[paramPath].value === undefined) {
                    this.parameterConfigs[paramPath].value = this.readStaticParameterValue(staticInput, paramPath);
                }
                
                // Show/hide inputs based on mode
                if (staticInput) {
                    staticInput.style.display = (selectedMode === 'static') ? 'block' : 'none';
                }
                if (rangeControl) {
                    rangeControl.style.display = (selectedMode === 'static') ? 'flex' : 'none';
                }
                
                if (flexibleTextarea) {
                    flexibleTextarea.style.display = (selectedMode === 'flexible') ? 'block' : 'none';
                }
                
                // Show/hide drawing area
                if (drawingArea && drawingArea.classList.contains('param-inputs') === false) {
                    // This is the drawing area div (not the inputs div)
                    drawingArea.style.display = (selectedMode === 'flexible') ? 'block' : 'none';
                    
                    // Refresh condition editor if switching to flexible
                    if (selectedMode === 'flexible' && this.parameterEditors && this.parameterEditors[paramPath]) {
                        this.parameterEditors[paramPath].refresh();
                    }
                }
                
                this.updateJsonFromForm();
            });
        });
        
        // Update controls as they are edited so the stored value keeps its declared type.
        if (staticInput) {
            const eventName = ['number', 'range', 'color'].includes(staticInput.type) ? 'input' : 'change';
            staticInput.addEventListener(eventName, () => {
                this.parameterConfigs[paramPath].value = this.readStaticParameterValue(staticInput, paramPath);
                if (rangeOutput) {
                    const uiField = this.getTemplateUiField(paramPath);
                    const unit = uiField?.unit || this.selectedTemplate.parameter_constraints?.[paramPath]?.unit;
                    rangeOutput.textContent = `${staticInput.value}${unit ? ` ${unit}` : ''}`;
                }
                this.updateJsonFromForm();
            });
        }
        
        if (flexibleTextarea) {
            flexibleTextarea.addEventListener('change', () => {
                try {
                    this.parameterConfigs[paramPath].evaluator = JSON.parse(flexibleTextarea.value);
                } catch (e) {
                    console.error('Invalid JSON in flexible parameter:', e);
                }
                this.updateJsonFromForm();
            });
        }
    }

    extractParameterPaths(obj) {
        return obj && typeof obj === 'object' && !Array.isArray(obj) ? Object.keys(obj) : [];
    }

    parseStaticValue(value) {
        try {
            return JSON.parse(value);
        } catch {
            // Plain text is a valid static string.
            return value;
        }
    }

    getTemplateUiField(parameterName) {
        return this.selectedTemplate?.ui_fields?.find(field =>
            (field.key || field.name) === parameterName
        );
    }

    formatColorPickerValue(value) {
        return TauchoTemplateParams.formatColorPickerValue(value);
    }

    readStaticParameterValue(input, parameterName) {
        return TauchoTemplateParams.readValue(this.selectedTemplate, parameterName, input);
    }

    /**
     * Validate parameter evaluator (flexible parameter extraction operator)
     * Only extraction operators are allowed (PARAM, REGEX_EXTRACT, etc.)
     * Comparison operators (AND, OR, GREATER_THAN, etc.) are not allowed
     */
    validateParameterEvaluator(evaluator) {
        const EXTRACTION_OPERATORS = new Set([
            'PARAM', 'REGEX_EXTRACT', 'SUBSTRING', 'FIRST', 'LAST',
            'COLOR_PICKUP', 'PARSEINT', 'WHOLESENTENCE',
            'ADD', 'SUBTRACT', 'MULTIPLY', 'DIVIDE', 'MODULO', 'EXCHANGE'
        ]);

        if (!evaluator || !evaluator.Operator) {
            return { valid: false, error: conditionUiMessage('condition.ui.operatorRequired', 'Operator is required') };
        }

        const operator = evaluator.Operator;

        if (!EXTRACTION_OPERATORS.has(operator)) {
            return { 
                valid: false, 
                error: `${conditionUiMessage('condition.ui.invalidExtractionOperator', "Operator '{0}' is not valid for parameter extraction. Must be one of:").replace('{0}', operator)} ${Array.from(EXTRACTION_OPERATORS).join(', ')}`
            };
        }

        if (evaluator.Variables != null &&
            (!Array.isArray(evaluator.Variables) || evaluator.Variables.some(value => typeof value !== 'string'))) {
            return { valid: false, error: conditionUiMessage('condition.ui.variablesArrayStrings', 'Variables must be an array of strings') };
        }
        if (evaluator.SubConditions != null && !Array.isArray(evaluator.SubConditions)) {
            return { valid: false, error: conditionUiMessage('condition.ui.subConditionsArray', 'SubConditions must be an array') };
        }
        if (!(evaluator.Variables?.length || evaluator.SubConditions?.length)) {
            return { valid: false, error: conditionUiMessage('condition.ui.operatorRequiresInput', "Operator '{0}' requires an input").replace('{0}', operator) };
        }
        for (const child of evaluator.SubConditions || []) {
            const validation = this.validateParameterEvaluator(child);
            if (!validation.valid) return validation;
        }

        return { valid: true };
    }

    validateActionBody(body) {
        if (!body || typeof body !== 'object' || Array.isArray(body) || !Object.keys(body).length) {
            throw new Error(conditionUiMessage('condition.ui.actionBodyRequired', 'Device action body must be a non-empty JSON object'));
        }
        for (const [field, value] of Object.entries(body)) {
            if (value && typeof value === 'object' && Object.hasOwn(value, 'Operator')) {
                const validation = this.validateParameterEvaluator(value);
                if (!validation.valid) throw new Error(`${field}: ${validation.error}`);
            }
        }
    }

    buildActionParams() {
        if (!this.selectedGroupId) throw new Error(conditionUiMessage('condition.ui.selectDeviceGroupRequired', 'Please select a device group'));
        if (!this.selectedTemplateId || !this.selectedTemplate) throw new Error(conditionUiMessage('condition.ui.selectActionTemplateRequired', 'Please select an action template'));
        let body;
        try {
            body = this.selectedTemplateId === '__custom__'
                ? JSON.parse(this.modalElement.querySelector('#modal_customTemplateJSON').value)
                : JSON.parse(JSON.stringify(this.selectedTemplate.actionBody));
        } catch (error) {
            if (this.selectedTemplateId === '__custom__') {
                throw new Error(conditionUiMessage('condition.ui.invalidDeviceActionJSON', 'Invalid device action JSON'));
            }
            throw error;
        }

        // Read live editor values: graphical edits do not dispatch textarea change events.
        for (const [field, config] of Object.entries(this.parameterConfigs)) {
            const editor = this.parameterEditors?.[field];
            if (config.mode === 'flexible') {
                body[field] = editor ? JSON.parse(editor.conditionInput.value) : config.evaluator;
                continue;
            }

            const constraint = this.selectedTemplate.parameter_constraints?.[field];
            const uiField = this.getTemplateUiField(field);
            const type = String(constraint?.type || uiField?.type || '').toLowerCase();
            const format = String(uiField?.format || constraint?.format || '').toLowerCase();
            let value = config.value;
            const numericParameter = ['integer', 'number', 'float', 'slider', 'range'].includes(type) ||
                format === 'rgb24';
            const min = constraint?.min ?? uiField?.min;
            const max = constraint?.max ?? uiField?.max;
            if (numericParameter && value !== '' && value != null) {
                value = typeof value === 'number' ? value : Number(value);
                if (!Number.isFinite(value) || (type === 'integer' && !Number.isInteger(value))) {
                    throw new Error(`${field} must be a valid ${type} value`);
                }
                if (min != null && value < Number(min)) {
                    throw new Error(`${field} must be at least ${min}`);
                }
                if (max != null && value > Number(max)) {
                    throw new Error(`${field} must be at most ${max}`);
                }
            }
            body[field] = value;
        }
        this.validateActionBody(body);
        return {
            device_group_id: this.selectedGroupId,
            device_action_body: body,
            template_id: this.selectedTemplateId === '__custom__' ? null : this.parseTemplateId(this.selectedTemplateId)
        };
    }

    parseTemplateId(value) {
        if (value == null) return null;
        if (typeof value === 'number' && (!Number.isSafeInteger(value) || value <= 0)) {
            throw new Error(conditionUiMessage('condition.ui.invalidActionTemplateId', 'Invalid action template ID'));
        }
        const id = String(value);
        if (!/^[0-9]*[1-9][0-9]*$/.test(id)) throw new Error(conditionUiMessage('condition.ui.invalidActionTemplateId', 'Invalid action template ID'));
        return id;
    }

    updateJsonFromForm() {
        if (!this.jsonTextarea) return false;
        try {
            this.jsonTextarea.value = JSON.stringify(this.buildActionParams(), null, 2);
            this.configurationError = null;
            return true;
        } catch (error) {
            this.configurationError = error.message;
            console.error('Invalid device action configuration:', error);
            return false;
        }
    }

    getActionParams() {
        if (this.modalElement.style.display === 'block' && !this.updateJsonFromForm()) {
            throw new Error(this.configurationError);
        }
        let params;
        try {
            params = JSON.parse(this.jsonTextarea.value);
        } catch {
            throw new Error(conditionUiMessage('condition.ui.invalidDeviceActionJSON', 'Invalid device action JSON'));
        }
        const hasGroup = typeof params?.device_group_id === 'string' && params.device_group_id.trim() !== '';
        const body = params?.device_action_body;
        const hasBody = body != null && !(typeof body === 'object' && Object.keys(body).length === 0);
        if (!hasGroup && !hasBody) {
            // No device action configured: the condition is saved without a device
            // and can be linked to one later. On update this also unlinks any
            // device the condition had; create ignores the flag.
            return { clear_device_action: true, revert_after_seconds: 0 };
        }
        if (!hasGroup) {
            throw new Error(conditionUiMessage('condition.ui.selectDeviceGroupRequired', 'Please select a device group'));
        }
        if (!this.deviceGroups.some(group => (group.id || group.ID) === params.device_group_id)) {
            throw new Error(conditionUiMessage('condition.ui.deviceGroupUnavailable', 'The selected device group is unavailable. Please select an existing group.'));
        }
        this.validateActionBody(params.device_action_body);
        return {
            device_group_id: params.device_group_id,
            device_action_body: params.device_action_body,
            template_id: this.parseTemplateId(params.template_id),
            revert_after_seconds: this.getRevertAfterSeconds()
        };
    }

    // ----- "After the action": keep the new state or change back -----

    initRevertControl() {
        this.revertSection = this.mainContainer.querySelector('#revertSection');
        if (!this.revertSection) return;
        this.revertSecondsInput = this.revertSection.querySelector('#revertSeconds');
        const saved = parseInt(this.revertSection.dataset.seconds || '0', 10);
        if (saved > 0) {
            this.setRevertMode('revert');
            if (this.revertSecondsInput) this.revertSecondsInput.value = String(saved);
        }
        this.revertSection.querySelectorAll('input[name="revertMode"]').forEach(radio => {
            radio.addEventListener('change', () => {
                this.updateRevertVisibility();
                this.refreshRevertSupport();
            });
        });
        if (this.revertSecondsInput) {
            // Typing a time means "change back".
            this.revertSecondsInput.addEventListener('focus', () => {
                if (this.revertMode() !== 'revert') {
                    this.setRevertMode('revert');
                    this.updateRevertVisibility();
                    this.refreshRevertSupport();
                }
            });
        }
        this.updateRevertVisibility();
        this.refreshRevertSupport();
    }

    revertMode() {
        return this.revertSection?.querySelector('input[name="revertMode"]:checked')?.value || 'keep';
    }

    setRevertMode(mode) {
        const radio = this.revertSection?.querySelector(`input[name="revertMode"][value="${mode}"]`);
        if (radio) radio.checked = true;
    }

    updateRevertVisibility() {
        if (!this.revertSection) return;
        this.revertSection.style.display = this.selectedGroupId ? '' : 'none';
        const details = this.revertSection.querySelector('#revertDetails');
        if (details) details.style.display = this.revertMode() === 'revert' ? '' : 'none';
        this.revertSection.classList.toggle('is-active', this.revertMode() === 'revert');
    }

    // 0 keeps the new state; otherwise the whole seconds to change back after.
    getRevertAfterSeconds() {
        if (!this.revertSection || this.revertMode() !== 'revert') return 0;
        const min = Number(this.revertSecondsInput?.min || 3);
        const max = Number(this.revertSecondsInput?.max || 600);
        const raw = String(this.revertSecondsInput?.value ?? '').trim();
        const seconds = Number(raw);
        if (raw === '' || !Number.isInteger(seconds) || seconds < min || seconds > max) {
            throw new Error(conditionUiMessage('condition.revert.invalidSeconds', 'Change back time must be a whole number of seconds between {0} and {1}')
                .replace('{0}', String(min)).replace('{1}', String(max)));
        }
        return seconds;
    }

    // The draft action as saved in the JSON textarea, or null.
    revertDraft() {
        try {
            const params = JSON.parse(this.jsonTextarea?.value || 'null');
            const body = params?.device_action_body;
            if (!params?.device_group_id || !body || typeof body !== 'object' || Object.keys(body).length === 0) return null;
            return { device_group_id: params.device_group_id, device_action_body: body, template_id: params.template_id ?? null };
        } catch {
            return null;
        }
    }

    async refreshRevertSupport() {
        const box = this.revertSection?.querySelector('#revertSupport');
        if (!box) return;
        if (this.revertMode() !== 'revert' || !this.selectedGroupId) {
            box.innerHTML = '';
            return;
        }
        const draft = this.revertDraft();
        if (!draft) {
            box.innerHTML = '';
            const hint = document.createElement('p');
            hint.className = 'revert-support-empty';
            hint.textContent = conditionUiMessage('condition.revert.chooseAction', 'Choose an action to see what each device puts back.');
            box.appendChild(hint);
            return;
        }
        const version = this.revertSupportVersion = (this.revertSupportVersion || 0) + 1;
        box.textContent = conditionUiMessage('condition.revert.checking', 'Checking the devices...');
        try {
            const response = await fetch('/api/conditions/revert-support', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify(draft)
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const result = await response.json();
            if (version !== this.revertSupportVersion) return;
            this.renderRevertSupport(box, result.devices || []);
        } catch (error) {
            if (version !== this.revertSupportVersion) return;
            console.warn('Could not check change-back support:', error);
            box.textContent = conditionUiMessage('condition.revert.checkFailed', 'Could not check which devices can change back. You can still save.');
        }
    }

    renderRevertSupport(box, devices) {
        box.innerHTML = '';
        const fieldName = field => conditionUiMessage(`condition.revert.field.${field}`, field);
        const list = document.createElement('ul');
        list.className = 'revert-support-list';
        let sceneWarning = false;
        devices.forEach(device => {
            const item = document.createElement('li');
            const name = device.device_name || device.device_id || conditionUiMessage('condition.ui.unnamed', 'Unnamed');
            const icon = document.createElement('span');
            icon.className = 'revert-support-icon';
            icon.setAttribute('aria-hidden', 'true');
            const text = document.createElement('span');
            if (device.supported) {
                item.className = 'revert-ok';
                icon.textContent = '↩';
                const fields = (device.fields || []).map(fieldName).join(conditionUiMessage('condition.revert.fieldSeparator', ', '));
                text.textContent = conditionUiMessage('condition.revert.deviceRestores', '{0}: puts back {1}')
                    .replace('{0}', name).replace('{1}', fields);
                sceneWarning = sceneWarning || !!device.scene_warning;
            } else {
                item.className = 'revert-no';
                icon.textContent = '—';
                const key = device.reason === 'action' ? 'condition.revert.reasonAction' : 'condition.revert.reasonBrand';
                const fallback = device.reason === 'action'
                    ? '{0}: this action has nothing to put back, so it stays as set'
                    : '{0}: {1} can\'t change back yet, so it stays as set';
                text.textContent = conditionUiMessage(key, fallback).replace('{0}', name).replace('{1}', device.brand || '');
            }
            item.appendChild(icon);
            item.appendChild(text);
            list.appendChild(item);
        });
        box.appendChild(list);
        if (sceneWarning) {
            const warning = document.createElement('p');
            warning.className = 'revert-scene-warning';
            warning.textContent = conditionUiMessage('condition.revert.sceneWarning', 'This action starts a scene or effect. Devices go back to their previous color, not to a scene they were showing before.');
            box.appendChild(warning);
        }
    }

    loadFromJson() {
        const jsonText = this.jsonTextarea?.value;
        if (!jsonText) return;
        
        try {
            const data = JSON.parse(jsonText);
            this.selectedGroupId = data?.device_group_id;
            this.parameterConfigs = {};
            this.parameterEditors = {};
            this.deviceIdentifyParameters = [];
            const templateId = this.parseTemplateId(data?.template_id);
            this.selectedTemplateId = templateId != null ? String(templateId) : (data?.device_action_body ? '__custom__' : null);
            this.selectedTemplate = data?.device_action_body ? { actionBody: data.device_action_body } : null;
            const customInput = this.modalElement.querySelector('#modal_customTemplateJSON');
            if (customInput) customInput.value = JSON.stringify(data?.device_action_body || {}, null, 2);
            
            // Update group selector
            const groupSelect = this.mainContainer.querySelector('#deviceActionGroup');
            if (groupSelect) {
                groupSelect.value = this.selectedGroupId;
            }
            this.showGroupDevices(this.selectedGroupId);
            this.updateRevertVisibility();
            
            this.configurationError = null;
        } catch (e) {
            console.error('Could not parse JSON:', e);
        }
    }

    async editConfiguration() {
        const selectionVersion = this.selectionVersion = (this.selectionVersion || 0) + 1;
        this.loadFromJson();
        if (!this.selectedGroupId) {
            alert(conditionUiMessage('condition.ui.selectDeviceGroupRequired', 'Please select a device group'));
            return;
        }
        const group = await this.showGroupDevices(this.selectedGroupId);
        if (selectionVersion !== this.selectionVersion) return;
        const templates = group?.devices?.length ? await this.fetchTemplatesForGroup(group.devices) : [];
        if (selectionVersion !== this.selectionVersion) return;
        if (this.selectedTemplateId && this.selectedTemplateId !== '__custom__') {
            const template = await this.fetchTemplateById(this.selectedTemplateId);
            if (selectionVersion !== this.selectionVersion) return;
            if (!template) {
                alert(conditionUiMessage('condition.ui.savedTemplateUnavailable', 'The saved action template is unavailable. Please select an action template again.'));
                this.selectedTemplateId = null;
                this.selectedTemplate = null;
                this.renderTemplateSelector(templates);
                this.hideCustomTemplateInput();
                this.hideParameterForm();
                this.openModal();
                return;
            }
            this.deviceIdentifyParameters = template.device_identify_parameters || [];
            this.selectedTemplate = { ...template, actionBody: this.selectedTemplate.actionBody };
            this.renderTemplateSelector(templates.some(item => String(item.id || item.ID) === this.selectedTemplateId)
                ? templates : [...templates, template]);
        } else {
            this.renderTemplateSelector(templates);
        }
        this.modalElement.querySelector('#modal_deviceActionTemplate').value = this.selectedTemplateId || '';
        if (this.selectedTemplateId === '__custom__') {
            this.showCustomTemplateInput();
        } else {
            this.hideCustomTemplateInput();
        }
        this.renderParameterForm();
        this.openModal();
    }

    openModal() {
        if (this.modalElement) {
            this.modalElement.style["display"] = 'block';
        }
    }

    saveAndClose() {
        if (this.updateJsonFromForm()) {
            this.closeModal();
            this.refreshRevertSupport();
        } else {
            alert(this.configurationError);
        }
    }

    closeModal() {
        if (this.modalElement) {
            this.modalElement.style["display"] = 'none';
        }
    }
}

/**
 * ConditionEditor class - Handles condition logic building, JSON rendering, and UI management
 * 
 * Handles JSON editing, rendering, and synchronization across multiple textarea/form elements
 * 
 * Matches the behavior of the original jsonLoader and summarize functions,
 * now in a class-based reusable format that works with any textarea element.
 */
class ConditionEditor {
    constructor(conditionInputElement, options = {}) {
        // Validation - accept either ID string or DOM element
        if (!conditionInputElement) {
            throw new Error('conditionInputElement is required');
        }
        if (typeof conditionInputElement === 'string') {
            conditionInputElement = document.getElementById(conditionInputElement);
        }
        if (!conditionInputElement || !(conditionInputElement instanceof HTMLElement)) {
            throw new Error('conditionInputElement must be a valid DOM element or ID string');
        }

        this.conditionInput = conditionInputElement;
        this.baseType = options.baseType || 'OR';
        
        // Handle drawingArea - can be ID string or DOM element
        let drawingArea = options.drawingArea || document.getElementById('drawingArea');
        if (typeof drawingArea === 'string') {
            drawingArea = document.getElementById(drawingArea);
        }
        this.drawingArea = drawingArea;
        
        // Handle logicDescriptionArea - can be ID string or DOM element
        let logicDescriptionArea = options.logicDescriptionArea;
        if (typeof logicDescriptionArea === 'string') {
            logicDescriptionArea = document.getElementById(logicDescriptionArea);
        }
        this.logicDescriptionArea = logicDescriptionArea;
        
        this.platform = options.platform || '';
        this.eventType = options.eventType || '';
        this.eventFieldOptions = Array.isArray(options.eventFieldOptions) ? options.eventFieldOptions : [];
        this.onRefresh = typeof options.onRefresh === 'function' ? options.onRefresh : null;
        // A device color parameter: the value dialog also offers "color word in
        // an event field" (COLOR_PICKUP), e.g. "blue" in a chat comment.
        this.colorSource = options.colorSource === true;
        try{
            const parsedValue = JSON.parse(this.conditionInput.value);
            if (!parsedValue.Operator) {
                this.conditionInput.value = JSON.stringify({ "Operator": this.baseType, "SubConditions": parsedValue.Subconditions, "Variables": parsedValue.Variables }, null, 2);
            }
        } catch {
            this.conditionInput.value = JSON.stringify({ "Operator": this.baseType, "SubConditions": [], "Variables": [] }, null, 2);
        }

        // Store reference to operator/naming maps
        this.extractionoperators = ["PARAM"];
        this.booleanoperators = ["AND", "OR", "NOT", "SOME"];
        this.compoperators = ["EQUIVALENT", "GREATER_THAN", "GREATER_OR_EQUAL", "LESS_THAN", "LESS_OR_EQUAL"];
        this.textoperators = ["EQUALS", "INCLUDES", "REGEX_MATCH"];
        this.textextractors = ["WHOLESENTENCE", "REGEX_EXTRACT", "SUBSTRING", "FIRST", "LAST"];
        this.groupoperators = ["COUNT", "SUM"];
        this.calcoperators = ["ADD", "SUBTRACT", "MULTIPLY", "DIVIDE", "MODULO"];
        this.convoperators = ["PARSEINT", "EXCHANGE", "COLOR_PICKUP"];
        this.operatorswithrange = ["INCLUDES", "SUBSTRING"];
        this.rangeparamindex = {"INCLUDES": 1, "SUBSTRING": 0};

        this.namingmap = {"AND": "and", "OR": "or", "NOT": "not", "SOME": "some", "EQUIVALENT": "equivalent", "GREATER_THAN": "greater_than", "GREATER_OR_EQUAL": "greater_or_equal", "LESS_THAN": "less_than", "LESS_OR_EQUAL": "less_or_equal", "EQUALS": "equals", "INCLUDES": "includes", "REGEX_MATCH": "regex_match", "COUNT": "count", "SUM": "sum", "WHOLESENTENCE": "wholesentence", "REGEX_EXTRACT": "regex_extract", "SUBSTRING": "substring", "FIRST": "first", "LAST": "last", "ADD": "add", "SUBTRACT": "subtract", "MULTIPLY": "multiply", "DIVIDE": "divide", "MODULO": "modulo", "PARSEINT": "parseint", "COLOR_PICKUP": "color_pickup", "PARAM": "param" };
        this.operatormap = { "and": "AND", "or": "OR", "not": "NOT", "some": "SOME", "equivalent": "EQUIVALENT", "greater_than": "GREATER_THAN", "greater_or_equal": "GREATER_OR_EQUAL", "less_than": "LESS_THAN", "less_or_equal": "LESS_OR_EQUAL", "equals": "EQUALS", "includes": "INCLUDES", "regex_match": "REGEX_MATCH", "count": "COUNT", "sum": "SUM", "wholesentence": "WHOLESENTENCE", "regex_extract": "REGEX_EXTRACT", "substring": "SUBSTRING", "first": "FIRST", "last": "LAST", "add": "ADD", "subtract": "SUBTRACT", "multiply": "MULTIPLY", "divide": "DIVIDE", "modulo": "MODULO", "parseint": "PARSEINT", "exchange": "EXCHANGE", "color_pickup": "COLOR_PICKUP", "param": "PARAM" };
        this.reverselookuptype = { "AND": "boolean", "OR": "boolean", "NOT": "boolean", "SOME": "boolean", "EQUIVALENT": "comp", "GREATER_THAN": "comp", "GREATER_OR_EQUAL": "comp", "LESS_THAN": "comp", "LESS_OR_EQUAL": "comp", "EQUALS": "optext", "INCLUDES": "optext", "REGEX_MATCH": "optext", "COUNT": "group", "SUM": "group", "ADD": "calc", "SUBTRACT": "calc", "MULTIPLY": "calc", "DIVIDE": "calc", "MODULO": "calc", "PARSEINT": "conv", "EXCHANGE": "conv", "COLOR_PICKUP": "conv", "PARAM": "extract" }; 
        this.calcoperatorssign = {"ADD": "＋", "SUBTRACT": "－", "MULTIPLY": "×", "DIVIDE": "÷", "MODULO": "≡"};
        this.textextractorlabels = {"WHOLESENTENCE": "Whole Sentence", "REGEX_EXTRACT": "Regex Extract", "SUBSTRING": "Substring", "FIRST": "First", "LAST": "Last"};
        // Initialize boolean dialog handler
        this.boolDialog = new BoolDialogHandler(this);
        
        // Initialize text condition dialog handler
        this.textDialog = new TextDialogHandler(this);
        
        // Initialize exchange dialog handler
        this.exchangeDialog = new ExchangeDialogHandler(this);

        // Initialize range dialog handler
        this.rangeDialog = new RangeDialogHandler(this);
        
        // Initialize text condition dialog handler
        this.textConditionDialog = new TextConditionDialogHandler(this);
        
        // Initialize numeric dialog handler
        this.numericDialog = new NumericDialogHandler(this);

        // Setup change listener to sync between textarea and drawing area
        this.conditionInput.addEventListener('change', this.refresh.bind(this));
    }

    /**
     * Get JSON from textarea
     */
    getJSON() {
        try {
            return JSON.parse(this.conditionInput.value);
        } catch (e) {
            console.error('Failed to parse JSON from condition input:', e);
            return null;
        }
    }

    /**
     * Update JSON in textarea and refresh drawing area
     */
    setJSON(json) {
        this.conditionInput.value = JSON.stringify(json, null, 2);
        this.refresh();
    }

    /**
     * Refresh the drawing area and description from current JSON
     */
    refresh() {
        try {
            const json = this.getJSON();
            if (!json) {
                if (this.logicDescriptionArea) {
                    this.logicDescriptionArea.innerHTML = '';
                }
                if (this.drawingArea) {
                    this.drawingArea.replaceChildren();
                }
                return;
            }

            // Render drawing area - pass the area directly, matches original jsonLoader
            if (this.drawingArea) {
                this._jsonLoader(json, this.drawingArea);
            }

            // Render description
            const summaryHtml = this._summarize(json) || '';
            if (this.logicDescriptionArea) {
                this.logicDescriptionArea.innerHTML = summaryHtml;
            }
        } catch (e) {
            console.error('Error refreshing condition editor:', e);
            if (this.logicDescriptionArea) {
                this.logicDescriptionArea.innerHTML = '<div class="jsonerror">' + (translations?.failedjsonparse || 'Failed to parse JSON') + '</div>';
            }
            if (this.drawingArea) {
                this.drawingArea.replaceChildren();
                const jsonerror = document.createElement("div");
                jsonerror.classList.add("jsonerror");
                jsonerror.innerText = translations?.failedjsonparse || 'Failed to parse JSON';
                this.drawingArea.append(jsonerror);
            }
        }
    }

    addTemplate(templateJSONString) {
        let templateJSON;
        try {
            templateJSON = JSON.parse(templateJSONString);
        } catch (e) {
            console.error('Error parsing template JSON:', e);
            return false;
        }

        const json = this.getJSON() || { "Operator": this.baseType, "SubConditions": [], "Variables": [] };
        if (!Array.isArray(json.SubConditions)) {
            json.SubConditions = [];
        }
        json.SubConditions.push(JSON.parse(JSON.stringify(templateJSON)));
        this.setJSON(json);
        return true;
    }

    openQuickOperatorDialog(operatorType) {
        const json = this.getJSON() || { "Operator": this.baseType, "SubConditions": [], "Variables": [] };
        if (!Array.isArray(json.SubConditions)) {
            json.SubConditions = [];
        }
        const insertPath = `0/${json.SubConditions.length}`;
        const fakeTarget = {
            getAttribute: (attribute) => {
                if (attribute === "path") return insertPath;
                if (attribute === "operator") return json.Operator || this.baseType;
                return null;
            }
        };

        this.boolDialog.open({ target: fakeTarget });
        document.getElementById("boolconditionradio").checked = true;
        document.getElementById("booltextradio").checked = false;
        document.getElementById("boolnumericradio").checked = false;
        document.getElementById("boolmodal_bool").classList.add("available");
        document.getElementById("boolmodal_text").classList.remove("available");
        document.getElementById("boolmodal_numeric").classList.remove("available");
        document.getElementById("boolcondition").value = operatorType;
        this.boolDialog.validate();
    }

    /**
     * Render JSON node into DOM area - matches original jsonLoader behavior
     * @private
     */
    _jsonLoader(jsonnode, area, path = "0") {
        path = path ?? "0";
        const operator = jsonnode.Operator;
        area.replaceChildren();

        const legendtag = document.createElement("legend");
        legendtag.innerText = translations[jsonnode.Operator] || jsonnode.Operator;
        area.appendChild(legendtag);

        const editarea = document.createElement("div");
        editarea.classList.add("icons");

        const edittag = document.createElement("a");
        edittag.classList.add("edit");
        edittag.classList.add("ti", "ti-pencil");
        edittag.setAttribute("path", path);
        edittag.setAttribute("operator", jsonnode.Operator);
        edittag.onclick = (e) => this._editItem(e);
        editarea.appendChild(edittag);

        const removetag = document.createElement("a");
        removetag.classList.add("remove");
        removetag.classList.add("ti", "ti-trash-2");
        removetag.setAttribute("path", path);
        removetag.setAttribute("operator", jsonnode.Operator);
        removetag.onclick = (e) => this._deleteItem(e);
        editarea.appendChild(removetag);
        area.appendChild(editarea);

        area.classList.add(this.namingmap[jsonnode.Operator]);

        if (operator == "SOME") {
            const somefield = document.createElement("div");
            const prefix = document.createElement("span");
            prefix.innerText = translations["some-sentense_prefix"] == undefined ? "Some" : translations["some-sentense_prefix"];
            somefield.append(prefix);
            const frombutton = document.createElement("input");
            frombutton.type = "number";
            frombutton.inputmode = "numeric";
            frombutton.min = 1;
            frombutton.max = 999;
            frombutton.pattern = "[0-9]*";
            frombutton.classList.add("numerictext");
            frombutton.style["display"] = "inline-block";
            frombutton.setAttribute("path", path);
            frombutton.value = jsonnode.Variables && jsonnode.Variables.length > 0 ? jsonnode.Variables[0].split("-")[0] : "";
            somefield.append(frombutton);
            const joint = document.createElement("span");
            joint.innerText = translations["some-sentense_joint"] == undefined ? "to" : translations["some-sentense_joint"];
            somefield.append(joint);
            const tobutton = document.createElement("input");
            tobutton.type = "number";
            tobutton.inputmode = "numeric";
            tobutton.min = 1;
            tobutton.max = 999;
            tobutton.pattern = "[0-9]*";
            tobutton.classList.add("numerictext");
            tobutton.style["display"] = "inline-block";
            tobutton.value = jsonnode.Variables && jsonnode.Variables.length > 0 && jsonnode.Variables[0].indexOf("-") >= 0 ? jsonnode.Variables[0].split("-")[1] : "";
            somefield.append(tobutton);
            // Save the from/to boxes back into the condition JSON as "from-to"
            // ("2-" = at least 2, "-3" = at most 3, "2-3" = between 2 and 3).
            const saveSomeRange = () => {
                const json = this.getJSON();
                if (!json) {
                    return;
                }
                const node = this._getSubCondition(json, path);
                const from = String(frombutton.value || "").trim();
                const to = String(tobutton.value || "").trim();
                node.Variables = (from || to) ? [`${from}-${to}`] : [];
                this.setJSON(json);
            };
            for (const input of [frombutton, tobutton]) {
                input.onchange = saveSomeRange;
                input.onclick = (e) => e.stopPropagation();
            }
            const suffix = document.createElement("span");
            suffix.innerText = translations["some-sentense_suffix"] == undefined ? "conditions" : translations["some-sentense_suffix"];
            somefield.append(suffix);
            area.append(somefield);
        }

        // Only for non-top-level (has "/"), show summary
        if (path.split("/").length > 1) {
            const summarized = document.createElement("div");
            summarized.classList.add("summary");
            if (jsonnode.SubConditions) {
                summarized.innerHTML = this._summarize(jsonnode);
            }
            area.appendChild(summarized);
        }

        const detailarea = document.createElement("div");
        detailarea.classList.add("detailarea");
        if (jsonnode.SubConditions && jsonnode.SubConditions.length) {
            const subconarea = document.createElement("div");
            subconarea.classList.add("subcondition");
            for (const is in jsonnode.SubConditions) {
                const childarea = document.createElement("fieldset");
                childarea.classList.add("item");
                if (path.indexOf("/") < 1) {
                    childarea.onclick = function () { this.classList.toggle("focus") }
                }
                this._jsonLoader(jsonnode.SubConditions[is], childarea, path + "/" + is);
                subconarea.append(childarea);
            }
            detailarea.appendChild(subconarea);
        }
        if (jsonnode.Variables) {
            for (const iv in jsonnode.Variables) {
                const variableitem = document.createElement("div");
                variableitem.classList.add("variable");
                if (this.operatorswithrange.includes(operator) && iv > 0) {
                    variableitem.classList.add("range");
                }
                variableitem.innerText = jsonnode.Variables[iv];
                if (jsonnode.Operator != "PARAM") {
                    variableitem.setAttribute("operator", "_variable");
                    variableitem.setAttribute("path", path);
                    variableitem.setAttribute("index", iv);
                    variableitem.onclick = (e) => this._editItem(e);
                }
                detailarea.appendChild(variableitem);
            }
        }
        area.appendChild(detailarea);

        if (this.booleanoperators.includes(operator)) {
            if (operator != "NOT" || !jsonnode.SubConditions || jsonnode.SubConditions.length < 1) {
                const addbutton = document.createElement("div");
                addbutton.classList.add("addbutton");
                addbutton.innerText = "+";
                addbutton.setAttribute("path", path + "/" + (jsonnode.SubConditions ? jsonnode.SubConditions.length : "0"));
                addbutton.setAttribute("operator", operator);
                addbutton.onclick = (e) => this.boolDialog.open(e);
                area.append(addbutton);
            }
        } else if (this.compoperators.includes(operator) && (
            ((jsonnode.Variables?.length || 0) + (jsonnode.SubConditions?.length || 0)) < 2
        )) {
            const addcompbutton = document.createElement("div");
            addcompbutton.classList.add("addcompbutton");
            addcompbutton.innerText = "+";
            addcompbutton.setAttribute("path", path);
            addcompbutton.setAttribute("operator", operator);
            addcompbutton.onclick = this.numericDialog.open.bind(this.numericDialog);
            area.append(addcompbutton);
        } else if (this.textoperators.includes(operator)) {
            if (!jsonnode.SubConditions || jsonnode.SubConditions.length < 1) {
                const askenvbutton = document.createElement("div");
                askenvbutton.classList.add("askenvbutton");
                askenvbutton.innerText = "+";
                askenvbutton.setAttribute("path", path);
                askenvbutton.setAttribute("operator", operator);
                askenvbutton.onclick = function(){this.textDialog.open(null, null, null, null, true, false, function(disp,val,type,exttype,extval){
                    const parentjson = this.getJSON();
                    const currentnode = this._getSubCondition(parentjson, path);
                    if (type === "env") {
                        currentnode.SubConditions = [];
                        currentnode.SubConditions.push({"Operator": this.operatormap[exttype], "Variables": [extval],"SubConditions": [{"Operator": "PARAM", "Variables": [val],"SubConditions": null}]});
                    } else if (type == "variable") {
                        currentnode.Variables = [];
                        currentnode.Variables.push(val);
                    }
                    this.setJSON(parentjson);
                }.bind(this))}.bind(this);
                area.append(askenvbutton);
            }
            if (!jsonnode.Variables || !jsonnode.Variables.length) {
                const inputtextbutton = document.createElement("div");
                inputtextbutton.classList.add("inputtextbutton");
                inputtextbutton.innerText = "+";
                inputtextbutton.setAttribute("path", path);
                inputtextbutton.setAttribute("operator", operator);
                inputtextbutton.onclick = function(){this.textDialog.open(null, null, null, null, true, true, function(disp,val,type,exttype,extval){
                    const parentjson = this.getJSON();
                    const currentnode = this._getSubCondition(parentjson, path);
                    if (type === "env") {
                        currentnode.SubConditions = [];
                        currentnode.SubConditions.push({"Operator": this.operatormap[exttype], "Variables": [extval],"SubConditions": [{"Operator": "PARAM", "Variables": [val],"SubConditions": null}]});
                    } else if (type == "variable") {
                        currentnode.Variables = [];
                        currentnode.Variables.push(val);
                    }
                    this.setJSON(parentjson);
                }.bind(this), "^[0-9]+(\\.[0-9]+)?$")}.bind(this);
                area.append(inputtextbutton);
            }
        } else if (this.calcoperators.includes(operator)) {
            const inputnumbutton = document.createElement("div");
            inputnumbutton.classList.add("asknumbutton");
            inputnumbutton.innerText = "+";
            inputnumbutton.setAttribute("path", path);
            inputnumbutton.setAttribute("operator", operator);
            const currentObj = this;
            inputnumbutton.onclick = function() {
                this.open(currentObj, function(disp,val,type,exttype,extval){
                    const parentjson = this.getJSON();
                    const currentnode = this._getSubCondition(parentjson, path);
                    if (type === "env") {
                        currentnode.SubConditions = [];
                        currentnode.SubConditions.push({"Operator": this.operatormap[exttype], "Variables": [extval],"SubConditions": [{"Operator": "PARAM", "Variables": [val],"SubConditions": null}]});
                    } else if (type == "variable") {
                        currentnode.Variables = [];
                        currentnode.Variables.push(val);
                    }
                    this.setJSON(parentjson);
                }.bind(this)).bind(this);
                area.append(inputnumbutton);
            }
        } else if (this.textextractors.includes(operator)) {
            if ((!jsonnode.SubConditions || jsonnode.SubConditions.length < 1) && (!jsonnode.Variables || jsonnode.Variables.length < 1)) {
                const inputtextbutton = document.createElement("div");
                inputtextbutton.classList.add("inputtextbutton");
                inputtextbutton.innerText = "+";
                inputtextbutton.setAttribute("path", path);
                inputtextbutton.setAttribute("operator", operator);
                const includeColor = this.colorSource && path.indexOf("/") < 0;
                inputtextbutton.onclick = function(){this.textDialog.open(null, null, null, null, true, true, function(disp,val,type,exttype,extval){
                    const parentjson = this.getJSON();
                    const currentnode = this._getSubCondition(parentjson, path);
                    if (type === "color") {
                        currentnode.SubConditions = [this._colorPickupNode(val, exttype, extval)];
                    } else if (type === "env") {
                        currentnode.SubConditions = [];
                        currentnode.SubConditions.push({"Operator": this.operatormap[exttype], "Variables": [extval],"SubConditions": [{"Operator": "PARAM", "Variables": [val],"SubConditions": null}]});
                    } else if (type == "variable") {
                        currentnode.Variables = [];
                        currentnode.Variables.push(val);
                    }
                    this.setJSON(parentjson);
                }.bind(this), undefined, { includeColor })}.bind(this);
                area.append(inputtextbutton);
            }
        } else if ((this.extractionoperators.includes(operator) ||
            this.textoperators.includes(operator) ||
            this.convoperators.includes(operator))
            && !jsonnode.Variables && (!jsonnode.SubConditions || operator != "PARSEINT")
        ) {
            const inputtextbutton = document.createElement("div");
            inputtextbutton.classList.add("inputtextbutton");
            inputtextbutton.innerText = "?";
            inputtextbutton.setAttribute("path", path);
            inputtextbutton.setAttribute("operator", operator);
            inputtextbutton.onclick = function(){this.textDialog.open(null, null, null, null, true, true, function(disp,val,type,exttype,extval){
                const parentjson = this.getJSON();
                const currentnode = this._getSubCondition(parentjson, path);
                if (type === "env") {
                    currentnode.SubConditions = [];
                    currentnode.SubConditions.push({"Operator": this.operatormap[exttype], "Variables": [extval],"SubConditions": [{"Operator": "PARAM", "Variables": [val],"SubConditions": null}]});
                } else if (type == "variable") {
                    currentnode.Variables = [];
                    currentnode.Variables.push(val);
                }
                this.setJSON(parentjson);
            }.bind(this))}.bind(this);
            area.append(inputtextbutton);
        }
    }

    /**
     * COLOR_PICKUP over an event field: the device gets the color named in it
     * ("make it blue" -> #0000FF). No language: the API tries all 7.
     * @private
     */
    _colorPickupNode(field, exttype, extval) {
        const extractor = this.operatormap[exttype] || "WHOLESENTENCE";
        return {
            "Operator": "COLOR_PICKUP",
            "Variables": [],
            "SubConditions": [{
                "Operator": extractor,
                "Variables": [extval ?? ""],
                "SubConditions": [{"Operator": "PARAM", "Variables": [field], "SubConditions": null}]
            }]
        };
    }

    /**
     * Summarize JSON node into human-readable format - matches original summarize behavior
     * @private
     */
    _summarize(node) {
        if (!node) return null;

        switch (node.Operator) {
            case "AND":
                const items_and = [];
                if (node.SubConditions) {
                    for (const i in node.SubConditions) {
                        items_and.push("<span class='or'>" + this._summarize(node.SubConditions[i]) + "</span>");
                    }
                }
                if (items_and.length) {
                    return items_and.join(translations["and-joint"]);
                } else {
                    return translations["and-notset"];
                }
                break;
            case "OR":
                const items_or = [];
                if (node.SubConditions) {
                    for (const i in node.SubConditions) {
                        items_or.push("<span class='or'>" + this._summarize(node.SubConditions[i]) + "</span>");
                    }
                }
                if (items_or.length) {
                    return items_or.join(translations["or-joint"]);
                } else {
                    return translations["or-notset"];
                }
                break;
            case "NOT":
                const items_not = [];
                if (node.SubConditions) {
                    for (const i in node.SubConditions) {
                        items_not.push("<span class='or'>" + this._summarize(node.SubConditions[i]) + "</span>");
                    }
                }
                if (items_not.length) {
                    return translations["not-sentense"].replace("{0}", items_not.join(translations["or-joint"]));
                }else {
                    return translations["not-notset"];
                }
                break;
            case "SOME":
                const items_some = [],
                    range_some_from = node.Variables&&node.Variables[0]?parseInt(node.Variables[0].split("-")[0]):null,
                    range_some_to = node.Variables&&node.Variables[0]&&node.Variables[0].split("-").length>1?parseInt(node.Variables[0].split("-")[1]):null;
                for (const i in node.SubConditions) {
                    items_some.push("<span class='or'>" + this._summarize(node.SubConditions[i]) + "</span>");
                }
                if (items_some.length) {
                    if (!range_some_from&&!range_some_to || range_some_from==1&&!range_some_to) {
                        return translations["some-notset"];
                    } else if (range_some_from&&!range_some_to) {
                        return translations["some-sentense_from"].replace("{0}", items_some.join(translations["or-joint"])).replace("{1}", range_some_from);
                    } else if (!range_some_from&&range_some_to) {
                        return translations["some-sentense_to"].replace("{0}", items_some.join(translations["or-joint"])).replace("{1}", range_some_to);
                    } else if (range_some_from&&range_some_to) {
                        return translations["some-sentense_fromto"].replace("{0}", items_some.join(translations["or-joint"])).replace("{1}", range_some_from).replace("{2}", range_some_to);
                    }
                    return translations["some-sentense"].replace("{0}", items_some.join(translations["or-joint"]));
                }else {
                    return translations["some-notset"];
                }
                break;
            case "EQUIVALENT":
                const items_equivalent = [];
                for (const i in node.SubConditions) {
                    items_equivalent.push(this._summarize(node.SubConditions[i]));
                }
                for (const i in node.Variables) {
                    items_equivalent.push("<span class='static'>" + translations["staticvalue"].replace("{0}", node.Variables[i]) + "</span>");
                }
                if (!items_equivalent.length) {
                    return "<span class='novalue'>" + translations["equivalent-novalue"] + "</span>";
                } else if (items_equivalent.length == 1) {
                    items_equivalent.push("<span class='missingvalue'>" + translations["equivalent-missingvalue"] + "</span>");
                    return translations["equivalent-sentense"].replace("{0}", items_equivalent.join(translations["equivalent-joint"]));
                } else {
                    return translations["equivalent-sentense"].replace("{0}", items_equivalent.join(translations["equivalent-joint"]));
                }
                break;
            case "GREATER_THAN":
            case "GREATER_OR_EQUAL":
            case "LESS_THAN":
            case "LESS_OR_EQUAL":
                let target_compare;
                const items_compare = [];
                const sentense = 
                    node.Operator=="GREATER_THAN"?"greaterthan-sentense":
                    node.Operator=="GREATER_OR_EQUAL"?"greaterorequal-sentense":
                    node.Operator=="LESS_THAN"?"lessthan-sentense":
                    node.Operator=="LESS_OR_EQUAL"?"lessorequal-sentense":"";
                if (node.SubConditions.length>0) {
                    target_compare = this._summarize(node.SubConditions[0]);
                    for (const i in node.SubConditions.slice(1)) {
                        items_compare.push(this._summarize(node.SubConditions.slice(1)[i]));
                    }
                } else {
                    target_compare = "<span class='novalue'>" + translations["compare-missingvalue"] + "</span>";
                }
                if (node.SubConditions.length == 1 && node.Variables && node.Variables.length == 2) {
                    // [threshold, currency or unit]: the API compares the amount
                    // only when the event's currency matches ("10 USD").
                    items_compare.push("<span class='static'>" + translations["staticvalue"].replace("{0}", node.Variables[0] + " " + node.Variables[1]) + "</span>");
                } else {
                    for (const i in node.Variables) {
                        items_compare.push("<span class='static'>" + translations["staticvalue"].replace("{0}", node.Variables[i]) + "</span>");
                    }
                }
                if (!items_compare.length) {
                    items_compare.push("<span class='novalue'>" + translations["compare-novalue"] + "</span>");
                }
                return translations[sentense].replace("{0}", target_compare).replace("{1}", items_compare.join(translations["equals-joint"]));
                break;
            case "EQUALS":
                const items_equals = [];
                for (const i in node.SubConditions) {
                    items_equals.push(this._summarize(node.SubConditions[i]));
                }
                for (const i in node.Variables) {
                    items_equals.push("<span class='static'>" + translations["staticvalue"].replace("{0}", node.Variables[i]) + "</span>");
                }
                if (!items_equals.length) {
                    return "<span class='novalue'>" + translations["equals-novalue"] + "</span>";
                } else if (items_equals.length == 1) {
                    items_equals.push("<span class='missingvalue'>" + translations["equals-missingvalue"] + "</span>");
                    return translations["equals-sentense"].replace("{0}", items_equals.join(translations["equals-joint"]));
                } else {
                    return translations["equals-sentense"].replace("{0}", items_equals.join(translations["equals-joint"]));
                }
                break;
            case "INCLUDES":
                let target_includes;
                let range_includes_from = "";
                let range_includes_to = "";
                const items_includes = [];
                if (node.SubConditions && node.SubConditions.length > 0) {
                    target_includes = this._summarize(node.SubConditions[0]);
                    for (const i in node.SubConditions.slice(1)) {
                        items_includes.push(translations["staticvalue"].replace("{0}", this._summarize(node.SubConditions[i])));
                    }
                } else {
                    target_includes = "<span class='novalue'>" + translations["includes-novalue"] + "</span>";
                }
                if (node.Variables.length > 0) {
                    items_includes.push("<span class='static'>" + translations["staticvalue"].replace("{0}", node.Variables[0]) + "</span>");
                }
                if (node.Variables.length > 1) {
                    if (node.Variables[1].split("-")[0]&&parseInt(node.Variables[1].split("-")[0])) {
                        range_includes_from = parseInt(node.Variables[1].split("-")[0]);
                    }
                    if (node.Variables[1].split("-")[0]&&node.Variables[1].split("-").length>1&&parseInt(node.Variables[1].split("-")[1])){
                        range_includes_to = parseInt(node.Variables[1].split("-")[1]);
                    }
                }
                let comparar;
                if (items_includes?.length) {
                    comparar = items_includes.join(translations["valueof-joint"]);
                } else {
                    comparar = "<span class='novalue'>" + translations["includes-missingvalue"] + "</span>";
                }
                if (!range_includes_from&&!range_includes_to || range_includes_from==1&&!range_includes_to) {
                    return translations["includes-sentense-one"].replace("{0}", target_includes).replace("{1}", comparar);
                } else if (range_includes_from&&!range_includes_to) {
                    return translations["includes-sentense-rangefrom"].replace("{0}", target_includes).replace("{1}", comparar).replace("{2}", range_includes_from);
                } else if (!range_includes_from&&range_includes_to) {
                    return translations["includes-sentense-rangeto"].replace("{0}", target_includes).replace("{1}", comparar).replace("{2}", range_includes_to);
                } else if (range_includes_from&&range_includes_to) {
                    return translations["includes-sentense-rangefromto"].replace("{0}", target_includes).replace("{1}", comparar).replace("{2}", range_includes_from).replace("{3}", range_includes_to);
                }
                break;
            case "REGEX_MATCH":
                const items_regex = [];
                const regexs = [];
                for (const i in node.SubConditions) {
                    items_regex.push(this._summarize(node.SubConditions[i]));
                }
                for (const i in node.Variables) {
                    regexs.push("<span class='regexparam'>" + translations["regexparam"].replace("{0}", node.Variables[i]) + "</span>");
                }
                let target_regex;
                if (items_regex.length) {
                    target_regex = items_regex.join(translations["valueof-joint"]);
                } else {
                    target_regex = "<span class='novalue'>" + translations["regex-missingvalue"] + "</span>";
                }
                let regex;
                if (regexs.length) {
                    regex = regexs.join(translations["valueof-joint"]);
                } else {
                    regex = "<span class='novalue'>" + translations["regex-missingvalue"] + "</span>";
                }
                
                return translations["regex-sentense"].replace("{0}", target_regex).replace("{1}", regex);
                break;
            case "WHOLESENTENCE":
                const items_whole = [];
                for (const i in node.SubConditions) {
                    items_whole.push(this._summarize(node.SubConditions[i]));
                }
                for (const i in node.Variables) {
                    items_whole.push(node.Variables[i]);
                }
                return translations["textextract-whole"].replace("{0}", items_whole.join(translations["valueof-joint"]));
                break;
            case "REGEX_EXTRACT":
                const items_regex_extract = [];
                const regexs_extract = [];
                for (const i in node.SubConditions) {
                    items_regex_extract.push(this._summarize(node.SubConditions[i]));
                }
                for (const i in node.Variables) {
                    regexs_extract.push("<span class='regexparam'>" + node.Variables[i] + "</span>");
                }
                let target_regex_extract;
                if (items_regex_extract.length) {
                    target_regex_extract = items_regex_extract.join(translations["valueof-joint"]);
                } else {
                    target_regex_extract = "<span class='novalue'>" + translations["regex-missingvalue"] + "</span>";
                }
                let regex_extract;
                if (regexs_extract.length) {
                    regex_extract = regexs_extract.join(translations["valueof-joint"]);
                } else {
                    regex_extract = "<span class='novalue'>" + translations["regex-missingvalue"] + "</span>";
                }
                
                return translations["textextract-regex"].replace("{0}", target_regex_extract).replace("{1}", regex_extract);
                break;
            case "SUBSTRING":
                let target_substring;
                let range_substring_from = "";
                let range_substring_to = "";
                const items_substring = [];
                if (node.SubConditions&&node.SubConditions.length>0) {
                    target_substring = this._summarize(node.SubConditions[0]);
                    for (const i in node.SubConditions.slice(1)) {
                        items_substring.push(this._summarize(node.SubConditions[i]));
                    }
                } else {
                    target_substring = "<span class='novalue'>" + translations["textextract-sub_missingvalue"] + "</span>";
                }
                for (const i in node.Variables) {
                    items_substring.push(node.Variables[i]);
                }
                if (items_substring.length > 0) {
                    if (items_substring[0].split("-")&&parseInt(items_substring[0].split("-")[0])) {
                        range_substring_from = parseInt(items_substring[0].split("-")[0]);
                    }
                    if (items_substring[0].split("-")&&items_substring[0].split("-").length>1&&parseInt(items_substring[0].split("-")[1])){
                        range_substring_to = parseInt(items_substring[0].split("-")[1]);
                    }
                }
                if (!range_substring_from&&!range_substring_to) {
                    return translations["textextract-sub_missingvalue"];
                } else if (range_substring_from&&!range_substring_to) {
                    return translations["textextract-sub_from"].replace("{0}", target_substring).replace("{1}", range_substring_from);
                } else if (!range_substring_from&&range_substring_to) {
                    return translations["textextract-sub_to"].replace("{0}", target_substring).replace("{1}", range_substring_to);
                } else if (range_substring_from&&range_substring_to) {
                    return translations["textextract-sub_fromto"].replace("{0}", target_substring).replace("{1}", range_substring_from).replace("{2}", range_substring_to);
                }
                break;
            case "FIRST":
                let target_first;
                const items_first = [];
                let length_first;
                if (node.SubConditions.length>0) {
                    target_first = this._summarize(node.SubConditions[0]);
                    for (const i in node.SubConditions.slice(1)) {
                        items_first.push(this._summarize(node.SubConditions[i]));
                    }
                } else {
                    target_first = "<span class='novalue'>" + translations["textextract-sub_missingvalue"] + "</span>";
                }
                for (const i in node.Variables) {
                    items_first.push(node.Variables[i]);
                }
                length_first = parseInt(items_first[0]);
                if (!length_first) {
                    return translations["textextract-sub_missingvalue"];
                } else {
                    return translations["textextract-first"].replace("{0}", target_first).replace("{1}", length_first);
                }
                break;
            case "LAST":
                let target_last;
                const items_last = [];
                let length_last;
                if (node.SubConditions.length>0) {
                    target_last = this._summarize(node.SubConditions[0]);
                    for (const i in node.SubConditions.slice(1)) {
                        items_last.push(this._summarize(node.SubConditions[i]));
                    }
                } else {
                    target_last = "<span class='novalue'>" + translations["textextract-sub_missingvalue"] + "</span>";
                }
                for (const i in node.Variables) {
                    items_last.push(node.Variables[i]);
                }
                length_last = parseInt(items_last[0]);
                if (!length_last) {
                    return translations["textextract-sub_missingvalue"];
                } else {
                    return translations["textextract-last"].replace("{0}", target_last).replace("{1}", length_last);
                }
                break;
            case "ADD":
                const items_add = [];
                for (const i in node.SubConditions) {
                    items_add.push(this._summarize(node.SubConditions[i]));
                }
                for (const i in node.Variables) {
                    items_add.push(node.Variables[i]);
                }
                if (items_add.length) {
                    return items_add.join(translations["plus-joint"]);
                } else {
                    return translations["calc-missingvalue"];
                }
                break;
            case "SUBTRACT":
                let orig_subtract;
                const items_subtract = [];
                if (node.SubConditions.length>0) {
                    orig_subtract = this._summarize(node.SubConditions[0]);
                    for (const i in node.SubConditions.slice(1)) {
                        items_subtract.push(this._summarize(node.SubConditions[i]));
                    }
                } else {
                    orig_subtract = translations["calc-missingvalue"];
                }
                for (const i in node.Variables) {
                    items_subtract.push(node.Variables[i]);
                }
                if (items_subtract.length) {
                    return orig_subtract + translations["subtract-joint"] + items_subtract.join(translations["subtract-joint"]);
                } else {
                    return orig_subtract + translations["subtract-joint"] + translations["calc-missingvalue"];
                }
                break;
            case "MULTIPLY":
                const items_multiply = [];
                for (const i in node.SubConditions) {
                    items_multiply.push(this._summarize(node.SubConditions[i]));
                }
                for (const i in node.Variables) {
                    items_multiply.push(node.Variables[i]);
                }
                if (items_multiply.length) {
                    return items_multiply.join(translations["multiply-joint"]);
                } else {
                    return translations["calc-missingvalue"];
                }
                break;
            case "DIVIDE":
                let orig_divide;
                const items_divide = [];
                if (node.SubConditions.length>0) {
                    orig_divide = this._summarize(node.SubConditions[0]);
                    for (const i in node.SubConditions.slice(1)) {
                        items_divide.push(this._summarize(node.SubConditions[i]));
                    }
                } else {
                    orig_divide = translations["calc-missingvalue"];
                }
                for (const i in node.Variables) {
                    items_divide.push(node.Variables[i]);
                }
                if (items_divide.length) {
                    return orig_divide + translations["divide-joint"] + items_divide.join(translations["subtract-joint"]);
                } else {
                    return orig_divide + translations["divide-joint"] + translations["calc-missingvalue"];
                }
                break;
            case "MODULO":
                let orig_modulo;
                const items_modulo = [];
                if (node.SubConditions.length>0) {
                    orig_modulo = this._summarize(node.SubConditions[0]);
                    for (const i in node.SubConditions.slice(1)) {
                        items_modulo.push(this._summarize(node.SubConditions[i]));
                    }
                } else {
                    orig_modulo = translations["calc-missingvalue"];
                }
                for (const i in node.Variables) {
                    items_modulo.push(node.Variables[i]);
                }
                if (items_modulo.length) {
                    return translations["modulo-sentense"].replace("{0}", orig_modulo).replace("{1}", items_modulo.join(translations["subtract-joint"]));
                } else {
                    return translations["modulo-sentense"].replace("{0}", orig_modulo).replace("{1}", translations["calc-missingvalue"]);
                }
                break;
            case "PARSEINT":
                const items_parseint = [];
                for (const i in node.SubConditions) {
                    items_parseint.push(this._summarize(node.SubConditions[i]));
                }
                for (const i in node.Variables) {
                    items_parseint.push(node.Variables[i]);
                }
                if (items_parseint.length) {
                    return "<span class='parseint'>" + items_parseint.join(translations["valueof-joint"]) + "</span>";
                } else {
                    return translations["calc-missingvalue"];
                }
                break;
            case "EXCHANGE":
                const items_exchange = [];
                let currency;
                for (const i in node.SubConditions) {
                    items_exchange.push(this._summarize(node.SubConditions[i]));
                }
                if (node.Variables.length > 1) {
                    currency = node.Variables[1];
                } else 
                if (node.Variables.length > 0) {
                    currency = node.Variables[0];
                } else {
                    currency = translations["calc-missingvalue"];
                }
                if (items_exchange.length) {
                    return translations["exchange-sentense"].replace("{0}", items_exchange.join(translations["valueof-joint"])).replace("{1}", currency);
                } else {
                    return translations["calc-missingvalue"];
                }
                break;
            case "COLOR_PICKUP":
                const items_colorpickup = [];
                for (const i in node.SubConditions) {
                    items_colorpickup.push(this._summarize(node.SubConditions[i]));
                }
                if (!items_colorpickup.length) {
                    return translations["calc-missingvalue"];
                }
                return (translations["colorpickup-sentense"] || "Color named in {0}")
                    .replace("{0}", items_colorpickup.join(translations["valueof-joint"]));
            case "PARAM":
                const items_param = [];
                for (const i in node.SubConditions) {
                    items_param.push(this._summarize(node.SubConditions[i]));
                }
                for (const i in node.Variables) {
                    items_param.push("<span class='param'>" + this._getEventName(node.Variables[i]) + "</span>");
                }
                return translations["valueof-sentense"].replace("{0}", items_param.join(translations["valueof-joint"]));
                break;
        }
    }

    /**
     * Placeholder methods for dialog interactions
     * @private
     */
    _editItem(e) {
        const operator = e.target.getAttribute("operator");
        const path = e.target.getAttribute("path");
        
        try {
            const json = this.getJSON();
            const currentnode = this._getSubCondition(json, path);
            
            const finishupdating = () => {
                this.setJSON(json);
            };

            if (this.reverselookuptype[operator] == "boolean") {
                // Boolean operators edited via boolean dialog
                this.boolDialog.open(e);
            } else if (this.reverselookuptype[operator] == "optext") {
                // Text operators edited via boolean dialog
                this.boolDialog.open(e);
            } else if (this.reverselookuptype[operator] == "extract") {
                // Text extractors - open text input dialog
                let extractor = "wholesentence", extractorval = null;
                if (currentnode.SubConditions && currentnode.SubConditions.length > 0 && currentnode.SubConditions[0].Variables) {
                    extractor = currentnode.SubConditions[0].Variables[0];
                    if (currentnode.SubConditions[0].Variables.length > 1) {
                        extractorval = currentnode.SubConditions[0].Variables[1];
                    }
                }
                this.textDialog.open(currentnode.Variables[0], "env", extractor, extractorval, true, false, function(dispval, val, type, exttype, extval) {
                    if (exttype == "wholesentence") {
                        currentnode.Operator = "PARAM";
                        currentnode.Variables = [val];
                        currentnode.SubConditions = [];
                    } else {
                        currentnode.Operator = this.operatormap[exttype];
                        currentnode.Variables = [extval];
                        currentnode.SubConditions = [{"Operator": "PARAM", "SubConditions": null, "Variables": [val]}];
                    }
                    finishupdating();
                }.bind(this));
            } else if (operator == "_variable") {
                // Variable editing
                const ind = e.target.getAttribute("index");
                const current = e.target.innerText;
                if (this.operatorswithrange.includes(currentnode.Operator) && ind == this.rangeparamindex[currentnode.Operator]) {
                    this.rangeDialog.open(current, function(dispval, val) {
                        currentnode.Variables[ind] = val;
                        finishupdating();
                    }.bind(this), currentnode.Operator);
                } else {
                    this.textDialog.open(current, "variable", null, null, false, true, function(dispval, val) {
                        currentnode.Variables[ind] = val;
                        finishupdating();
                    }.bind(this), currentnode.Operator == "PARSEINT" ? "^[0-9]+(\\.[0-9]+)?$" : null);
                }
            }
        } catch (err) {
            console.error('Error in editItem:', err);
        }
    }

    _deleteItem(e) {
        try {
            const path = e.target.getAttribute("path");
            const json = this.getJSON();
            
            const paths = path.split("/");
            let parentnode = json;
            let currentnode = json;
            
            for (const i in paths.slice(1)) {
                parentnode = currentnode;
                currentnode = currentnode.SubConditions[paths.slice(1)[i]];
            }
            
            if (parentnode.SubConditions && currentnode) {
                parentnode.SubConditions.splice(parentnode.SubConditions.indexOf(currentnode), 1);
                this.setJSON(json);
            }
        } catch (err) {
            console.error('Error in deleteItem:', err);
        }
    }

    _editBoolItem(path) {
        try {
            const json = this.getJSON();
            const currentnode = this._getSubCondition(json, path);
            
            if (document.getElementById("booltextradio").checked) {
                // Text operator handling
                const variables = [];
                const compvariables = [];
                const paramvariables = [];
                const subconditions = [];
                
                if (document.getElementById("textconditionselectvalue").value && 
                    document.getElementById("textconditionselectvalue").value != "undefined") {
                    variables.push(document.getElementById("textconditionselectvalue").value);
                }
                if (document.getElementById("textconditionselectrange").value && 
                    document.getElementById("textconditionselectrange").value != "undefined") {
                    variables.push(document.getElementById("textconditionselectrange").value);
                }
                if (document.getElementById("textcomparebaseextvalue").value && 
                    document.getElementById("textcomparebaseextvalue").value != "undefined") {
                    compvariables.push(document.getElementById("textcomparebaseextvalue").value);
                }
                if (document.getElementById("textcomparebasevalue").value && 
                    document.getElementById("textcomparebasevalue").value != "undefined") {
                    paramvariables.push(document.getElementById("textcomparebasevalue").value);
                }
                
                if (document.getElementById("textcomparebaseexttype").value == "wholesentence") {
                    subconditions.push({"Operator": "PARAM", "Variables": paramvariables});
                } else {
                    subconditions.push({
                        "Operator": this.operatormap[document.getElementById("textcomparebaseexttype").value],
                        "SubConditions": [{"Operator": "PARAM", "Variables": paramvariables}],
                        "Variables": compvariables
                    });
                }
                
                currentnode.Operator = this.operatormap[document.getElementById("textconditionselecttype").value];
                currentnode.Variables = variables;
                currentnode.SubConditions = subconditions;
                
            } else if (document.getElementById("boolnumericradio").checked) {
                // Numeric operator handling
                const numericcomparebasevalue = document.getElementById("numericcomparebase").value;
                const numericcompareoperator = document.getElementById("numericcompareoperator").value;
                const numericcomparetarget = document.getElementById("numericcomparetarget").value;
                
                currentnode["Operator"] = this.operatormap[numericcompareoperator];
                currentnode["SubConditions"] = [JSON.parse(numericcomparebasevalue), JSON.parse(numericcomparetarget)];
                
            } else if (document.getElementById("boolcurrencyradio").checked) {
                const field = this.boolDialog.getSelectedExchangeableField();
                const target = document.getElementById("currencycomparetarget").value;
                if (!field || !target) {
                    return;
                }
                currentnode.Operator = this.operatormap[document.getElementById("currencycompareoperator").value];
                currentnode.Variables = [];
                const exchangeSubConditions = [
                    { Operator: "PARAM", Variables: [this.boolDialog.getConditionParameter(field)] }
                ];
                const variables = [document.getElementById("currencyselector").value];
                const sourceCurrencyParameter = this.boolDialog.getSourceCurrencyParameter(field);
                if (sourceCurrencyParameter) {
                    variables.unshift(sourceCurrencyParameter);
                }
                currentnode.SubConditions = [{
                    Operator: "EXCHANGE",
                    SubConditions: exchangeSubConditions,
                    Variables: variables
                }, JSON.parse(target)];

            } else if (document.getElementById("boolconditionradio").checked) {
                // Add boolean condition
                currentnode["Operator"] = document.getElementById("boolcondition").value;
                currentnode["Variables"] = [];
                currentnode["SubConditions"] = [];
            }

            document.getElementById("boolModal").style["display"] = "none";
            this.setJSON(json);
        } catch (err) {
            console.error('Error in editBoolItem:', err);
        }
    }

    /**
     * Helper to get sub-condition by path
     * @private
     */
    _getSubCondition(json, pathstring) {
        const paths = pathstring.split("/").splice(1); // Remove the first empty string from split
        let currentnode = json;
        for (const i in paths){
            if (currentnode.SubConditions) {
                if (currentnode.SubConditions[paths[i]]) {
                    currentnode = currentnode.SubConditions[paths[i]];
                } else {
                    currentnode.SubConditions[paths[i]] = {"Operator": this.baseType, "SubConditions": [], "Variables": []};
                    currentnode = currentnode.SubConditions[paths[i]];
                }
            } else {
                currentnode.SubConditions = [];
                currentnode.SubConditions.push({"Operator": this.baseType, "SubConditions": [], "Variables": []});
                currentnode = currentnode.SubConditions[0];
            }
        }
        return currentnode;
    }
    
    /**
     * Generates human-readable display text for text extraction/condition operations
     */
    _generateDisplayText(tasktype, operationtype, ...values) {
        let dispval = translations["generic-notset"];
        switch (tasktype) {
            case "extract":
                switch (operationtype) {
                    case "regex_extract":
                        dispval = translations["textextract-regex"].replace("{0}", translations[values[0]]).replace("{1}", values[1]);
                        break;
                    case "substring":
                        const range_from = values[1], range_to = values[2];
                        if (!range_from&&!range_to) {
                            dispval = translations["textextract-sub_missingvalue"];
                        } else if (range_from&&!range_to) {
                            dispval = translations["textextract-sub_from"].replace("{0}",translations[values[0]]).replace("{1}", range_from);
                        } else if (!range_from&&range_to) {
                            dispval = translations["textextract-sub_to"].replace("{0}",translations[values[0]]).replace("{1}", range_to);
                        } else if (range_from&&range_to) {
                            dispval = translations["textextract-sub_fromto"].replace("{0}",translations[values[0]]).replace("{1}", range_from).replace("{2}", range_to);
                        }
                        break;
                    case "first":
                        dispval = translations["textextract-first"].replace("{0}", translations[values[0]]).replace("{1}", values[1]);
                        break;
                    case "last":
                        dispval = translations["textextract-last"].replace("{0}", translations[values[0]]).replace("{1}", values[1]);
                        break;
                    default:
                        dispval = translations["textextract-whole"].replace("{0}",translations[values[0]]);
                        break;
                }
                break;
            case "input":
                const val = values[0] ? values[0] : translations["textcondition-missingvalue"];
                switch (operationtype){
                    case "equals":
                        dispval = translations["textcondition-equals"].replace("{0}", val);
                        break;
                    case "includes":
                        const range_includes_from = values[1], range_includes_to = values[2];
                        if (!range_includes_from && !range_includes_to) {
                            dispval = translations["textcondition-one"].replace("{0}", val);
                        } else if (range_includes_from && !range_includes_to) {
                            dispval = translations["textcondition-rangefrom"].replace("{0}", val).replace("{1}", range_includes_from);
                        } else if (!range_includes_from && range_includes_to) {
                            dispval = translations["textcondition-rangeto"].replace("{0}", val).replace("{1}", range_includes_to);
                        } else if (range_includes_from && range_includes_to) {
                            dispval = translations["textcondition-rangefromto"].replace("{0}", val).replace("{1}", range_includes_from).replace("{2}", range_includes_to);
                        }
                        break;
                    case "regex_match":
                        dispval = translations["textcondition-regex"].replace("{0}", val);
                        break;
                }
                break;
        }
        return dispval
    }

    _getEventName(eventname) {
        const translated = translations[this._generateLocalizedKey(eventname)];
        if (translated !== undefined) return translated;
        // Exchange conditions name the amount by its API parameter
        // ("event_amount", "event_amount_currency"); show the schema field's label.
        const aliases = { event_amount: "amount_value" };
        const fieldName = aliases[eventname] || (String(eventname).startsWith("event_") ? String(eventname).slice(6) : null);
        if (fieldName) {
            const aliased = translations[this._generateLocalizedKey(fieldName)];
            if (aliased !== undefined) return aliased;
        }
        return eventname;
    }

    _generateLocalizedKey(eventname) {
        return "schema." + conditionEditor.platform + "." + eventname + ".label";
    }
 }

/**
 * BoolDialogHandler - Manages the boolean dialog for the ConditionEditor
 */
class BoolDialogHandler {
    constructor(editor) {
        this.editor = editor;
        this.elem = document.getElementById("boolBody");
        this.localizeCurrencyOptions();

        document.getElementById("boolmodal_text").onclick = function(e) {
            document.getElementById('booltextradio').checked=true;
            document.getElementById('boolmodal_text').classList.add('available');
            document.getElementById('boolmodal_numeric').classList.remove('available');
            document.getElementById('boolmodal_currency').classList.remove('available');
            document.getElementById('boolmodal_bool').classList.remove('available');
            this.validate();
        }.bind(this);

        document.getElementById("boolmodal_numeric").onclick = function(e) {
            document.getElementById('boolnumericradio').checked=true;
            document.getElementById('boolmodal_text').classList.remove('available');
            document.getElementById('boolmodal_numeric').classList.add('available');
            document.getElementById('boolmodal_currency').classList.remove('available');
            document.getElementById('boolmodal_bool').classList.remove('available');
            this.validate();
        }.bind(this);

        document.getElementById("boolmodal_currency").onclick = function(e) {
            document.getElementById('boolcurrencyradio').checked=true;
            document.getElementById('boolmodal_text').classList.remove('available');
            document.getElementById('boolmodal_numeric').classList.remove('available');
            document.getElementById('boolmodal_currency').classList.add('available');
            document.getElementById('boolmodal_bool').classList.remove('available');
            this.validate();
        }.bind(this);

        document.getElementById("textSelector").onclick = function(e) {
            this.editor.textDialog.open(document.getElementById('textcomparebasevalue').value, document.getElementById('textcomparebasetype').value,document.getElementById('textcomparebaseexttype').value, document.getElementById('textcomparebaseextvalue').value,true, false, function(disp,val,type,exttype,extval){
                document.getElementById('textcomparebasedisplay').innerHTML=disp;
                document.getElementById('textcomparebasevalue').value=val;
                document.getElementById('textcomparebasetype').value=type;
                document.getElementById('textcomparebaseexttype').value=exttype;
                document.getElementById('textcomparebaseextvalue').value=extval;
                document.getElementById('textcomparebaseplaceholder').style['display']=val?'none':'inline';
                document.getElementById('textcomparebasedisplay').style['display']=val?'inline':'none';
                this.validate();
            }.bind(this));
        }.bind(this);

        document.getElementById("textConditionSelector").onclick = function(e) {
            this.editor.textConditionDialog.open(document.getElementById('textconditionselecttype').value, document.getElementById('textconditionselectrange').value, document.getElementById('textconditionselectvalue').value, function(disp,type,range,val){
                document.getElementById('textconditionselectdisplay').innerText=disp;
                document.getElementById('textconditionplaceholder').style['display']=val?'none':'inline';
                document.getElementById('textconditionselectdisplay').style['display']=val?'inline':'none';
                document.getElementById('textconditionselectvalue').value=val;
                document.getElementById('textconditionselecttype').value=type;
                document.getElementById('textconditionselectrange').value=range;
                this.validate();
            }.bind(this));
        }.bind(this);

        document.getElementById("numericcomparebasedisp").onclick = function(e) {
            this.editor.numericDialog.open(
                document.getElementById('numericcomparebase').value,
                function(val,disp) {
                    document.getElementById('numericcomparebase').value = val;
                    document.getElementById('numericcomparebaseplacedisp').innerHTML=disp;
                    document.getElementById('numericcomparebaseplacedisp').style['display']='inline';
                    document.getElementById('numericcomparebaseplaceholder').style['display']='none';
                    document.getElementById('numericcomparebase').value=val;
                    this.validate();
            }.bind(this));
        }.bind(this);

        document.getElementById("numericcomparetargetdisp").onclick = function(e) {
            this.editor.numericDialog.open(
                document.getElementById('numericcomparetarget').value,
                function(val,disp){
                    document.getElementById('numericcomparetarget').value = val;
                    document.getElementById('numericcomparetargetplacedisp').innerHTML=disp;
                    document.getElementById('numericcomparetargetplacedisp').style['display']='inline';
                    document.getElementById('numericcomparetargetplaceholder').style['display']='none';
                    document.getElementById('numericcomparetarget').value=val;
                    this.validate();
            }.bind(this));
        }.bind(this);


        document.getElementById("currencycomparetargetdisp").onclick = function(e) {
            this.editor.numericDialog.open(
                document.getElementById('currencycomparetarget').value,
                function(val,disp){
                    document.getElementById('currencycomparetarget').value = val;
                    document.getElementById('currencycomparetargetplacedisp').innerHTML=disp;
                    document.getElementById('currencycomparetargetplacedisp').style['display']='inline';
                    document.getElementById('currencycomparetargetplaceholder').style['display']='none';
                    document.getElementById('currencycomparetarget').value=val;
                    this.validate();
            }.bind(this));
        }.bind(this);

        document.getElementById("currencyfieldselector").onchange = function() {
            this.applyExchangeFieldCurrencyDefault();
            this.updateExchangeRateWarning();
            this.validate();
        }.bind(this);
        document.getElementById("currencyselector").onchange = this.validate.bind(this);
        document.getElementById("currencycompareoperator").onchange = this.validate.bind(this);

        document.getElementById("boolmodal_bool").onclick= function(e) {
            document.getElementById('boolconditionradio').checked=true;
            document.getElementById('boolmodal_text').classList.remove('available');
            document.getElementById('boolmodal_numeric').classList.remove('available');
            document.getElementById('boolmodal_currency').classList.remove('available');
            document.getElementById('boolmodal_bool').classList.add('available');
            this.validate();
        }.bind(this);

        document.getElementById("boolcondition").onchange = function(e) {
            this.validate();
        }.bind(this);

        if (document.getElementById("boolcondition").options.length === 0) {
            const emptyoption = document.createElement("option");
            emptyoption.value = "";
            emptyoption.text = "";
            document.getElementById("boolcondition").appendChild(emptyoption);
            for (const i in editor.booleanoperators) {
                const option = document.createElement("option");
                option.value = editor.booleanoperators[i];
                option.text = editor.booleanoperators[i];
                document.getElementById("boolcondition").appendChild(option);
            }
        }
    }

    localizeCurrencyOptions() {
        const locale = document.documentElement.lang || "en";
        const selector = document.getElementById("currencyselector");
        for (const option of selector.options) {
            const symbol = new Intl.NumberFormat(locale, {
                style: "currency",
                currency: option.value,
                currencyDisplay: "narrowSymbol"
            }).formatToParts(0).find((part) => part.type === "currency")?.value || option.value;
            option.textContent = `${option.value} (${symbol})`;
        }
    }

    /**
     * Open boolean dialog for editing boolean/text operators
     */
    open(e) {
        try {
            const path = e.target.getAttribute("path");
            const operator = e.target.getAttribute("operator");
            const json = this.editor.getJSON();
            const currentnode = this.editor._getSubCondition(json, path);
            
            // Reset boolean dialog state
            this.elem.className = "";
            this.elem.classList.add("modal-body");
            this.elem.classList.add(this.editor.namingmap[operator]);
            this.elem.classList.add(this.editor.reverselookuptype[operator]);
            
            document.getElementById("boolmodal_text").style["display"] = "block";
            document.getElementById("boolmodal_numeric").style["display"] = "block";
            document.getElementById("boolmodal_bool").style["display"] = "block";
            document.getElementById("booltextradio").style["display"] = "inline";
            document.getElementById("boolnumericradio").style["display"] = "inline";
            document.getElementById("boolconditionradio").style["display"] = "inline";
            this.populateExchangeableFields();
            const currencyModeAvailable = this.getExchangeableFields().length > 0;
            document.getElementById("boolmodal_currency").style["display"] = currencyModeAvailable ? "block" : "none";
            document.getElementById("boolcurrencyradio").style["display"] = currencyModeAvailable ? "inline" : "none";

            if (this.editor.textoperators.includes(currentnode.Operator)) {
                document.getElementById("boolmodal_text").style["display"] = "inline";
                document.getElementById("boolmodal_numeric").style["display"] = "none";
                document.getElementById("boolmodal_bool").style["display"] = "none";
                document.getElementById("booltextradio").style["display"] = "none";
                document.getElementById("booltextradio").checked = true;
                document.getElementById("boolmodal_text").classList.add("available");
                document.getElementById("textcomparebaseplaceholder").style["display"] = currentnode.SubConditions&&currentnode.SubConditions.length ? "none":"inline-block";
                document.getElementById("textcomparebasedisplay").style["display"] = currentnode.SubConditions&&currentnode.SubConditions.length ? "inline":"none";
                let extopr, taropr, targetbase, targetvar, targetvar1, targetvar2, extvar1, extvar2,  extvar3, operator;
                if (currentnode.SubConditions&&currentnode.SubConditions[0]&&currentnode.SubConditions[0].Operator == "PARAM") {
                    taropr = this.editor.namingmap[currentnode.SubConditions[0].Operator];
                    targetbase = currentnode.SubConditions[0].Variables[0];
                    targetvar1 = currentnode.SubConditions[0].Variables[1];
                    targetvar2 = currentnode.SubConditions[0].Variables[2];
                    extopr = this.editor.namingmap[currentnode.Operator];
                    extvar1 = currentnode.Variables[0];
                    extvar2 = currentnode.Variables&&currentnode.Variables.length&&currentnode.Variables[1]?currentnode.Variables[1].split("-")[0]:currentnode.Variables[1];
                    extvar3 = currentnode.Variables&&currentnode.Variables.length>1&&currentnode.Variables[1].split("-").length>1?currentnode.Variables[1].split("-")[1]:currentnode.Variables[2];
                    operator = currentnode.Operator;
                    document.getElementById("textcomparebasedisplay").innerText = this.editor._generateDisplayText("extract", taropr, this.editor._generateLocalizedKey(targetbase), targetvar1, targetvar2);
                    document.getElementById("textcomparebaseexttype").value = taropr=="param"?"wholesentence":taropr;
                    document.getElementById("textcomparebasevalue").value = targetbase;
                    document.getElementById("textcomparebasetype").value = "env";
                    document.getElementById("textconditionselectdisplay").innerHTML = this.editor._generateDisplayText("input", extopr, extvar1, extvar2, extvar3);
                    document.getElementById("textconditionplaceholder").style["display"] = "none";
                    document.getElementById("textconditionselectdisplay").style["display"] = "inline";
                    document.getElementById("textconditionselectvalue").value = extvar1;
                    document.getElementById("textconditionselecttype").value = extopr;
                    document.getElementById("textcomparebaseextvalue").value = "";
                    document.getElementById("textconditionselectrange").value = currentnode.Variables[1];
                } else {
                    taropr = this.editor.namingmap[currentnode.SubConditions[0].Operator];
                    let paramcondition = currentnode.SubConditions[0];
                    targetbase = paramcondition.SubConditions&&paramcondition.SubConditions[0]&&paramcondition.SubConditions[0].Variables?paramcondition.SubConditions[0].Variables[0]:null;
                    targetvar = paramcondition&&paramcondition.Variables?paramcondition.Variables[0]:null;
                    targetvar1 = targetvar?targetvar.split("-")[0]:targetvar;
                    targetvar2 = targetvar&&targetvar.split("-").length>1?targetvar.split("-")[1]:paramcondition.Variables[1];
                    extopr = this.editor.namingmap[currentnode.Operator];
                    extvar1 = currentnode.Variables[0];
                    extvar2 = currentnode.Variables&&currentnode.Variables.length&&currentnode.Variables[1]?currentnode.Variables[1].split("-")[0]:currentnode.Variables[1];
                    extvar3 = currentnode.Variables&&currentnode.Variables.length>1&&currentnode.Variables[1].split("-").length>1?currentnode.Variables[1].split("-")[1]:currentnode.Variables[2];
                    operator = currentnode.Operator;
                    document.getElementById("textcomparebasedisplay").innerText = this.editor._generateDisplayText("extract", taropr, this.editor._generateLocalizedKey(targetbase), targetvar1, targetvar2);
                    document.getElementById("textcomparebaseexttype").value = taropr=="param"?"wholesentence":taropr;
                    document.getElementById("textcomparebasevalue").value = targetbase;
                    document.getElementById("textcomparebasetype").value = "env";
                    document.getElementById("textconditionselectdisplay").innerHTML = this.editor._generateDisplayText("input", extopr, extvar1, extvar2, extvar3);
                    document.getElementById("textconditionplaceholder").style["display"] = "none";
                    document.getElementById("textconditionselectdisplay").style["display"] = "inline";
                    document.getElementById("textconditionselectvalue").value = extvar1;
                    document.getElementById("textconditionselecttype").value = extopr;
                    document.getElementById("textcomparebaseextvalue").value = targetvar;
                    document.getElementById("textconditionselectrange").value = currentnode.Variables[1];
                }
            } else {
                document.getElementById("booltextradio").checked = false;
                document.getElementById("boolmodal_text").classList.remove("available");
                document.getElementById("textcomparebaseplaceholder").style["display"] = "inline-block";
                document.getElementById("textcomparebasedisplay").style["display"] = "none";
                document.getElementById("textcomparebasedisplay").innerText = "";
                document.getElementById("textcomparebasevalue").value = "";
                document.getElementById("textcomparebasetype").value = "";
                document.getElementById("textcomparebaseexttype").value = "";
                document.getElementById("textcomparebaseextvalue").value = "";
                document.getElementById("textconditionplaceholder").style["display"] = "inline";
                document.getElementById("textconditionselectdisplay").style["display"] = "none";
                document.getElementById("textconditionselectdisplay").innerText = translations["compare-novalue"];
                document.getElementById("textconditionselectvalue").value = "";
                document.getElementById("textconditionselecttype").value = "";
                document.getElementById("textconditionselectrange").value = "";
            }
            
            document.getElementById("boolnumericradio").checked = false;
            document.getElementById("boolmodal_numeric").classList.remove("available");
            document.getElementById("numericcomparebaseplaceholder").style["display"] = "inline-block";
            document.getElementById("numericcomparebaseplacedisp").style["display"] = "none";
            document.getElementById("numericcomparebase").value = "";
            document.getElementById("numericcompareoperator").value = "greater_than";
            document.getElementById("numericcomparetargetplaceholder").style["display"] = "inline-block";
            document.getElementById("numericcomparetargetplacedisp").style["display"] = "none";
            document.getElementById("numericcomparetarget").value = "";
            document.getElementById("currencyselector").value = "USD";
            document.getElementById("currencycompareoperator").value = "greater_than";
            document.getElementById("currencycomparetargetplaceholder").style["display"] = "inline-block";
            document.getElementById("currencycomparetargetplacedisp").style["display"] = "none";
            document.getElementById("currencycomparetarget").value = "";
            document.getElementById("boolcurrencyradio").checked = false;
            document.getElementById("boolmodal_currency").classList.remove("available");
            document.getElementById("currencyfieldselector").selectedIndex = 0;
            this.applyExchangeFieldCurrencyDefault();
            this.updateExchangeRateWarning();
            document.getElementById("boolconditionradio").checked = false;
            document.getElementById("boolmodal_bool").classList.remove("available");
            document.getElementById("boolSubmitButton").disabled = "disabled";
            document.getElementById("boolcondition").value = "";

            const exchangeCondition = currentnode.SubConditions?.[0]?.Operator === "EXCHANGE"
                ? currentnode.SubConditions[0]
                : null;
            if (exchangeCondition && currencyModeAvailable) {
                // EXCHANGE is saved as {SubConditions: [PARAM amount], Variables: [source currency parameter?, target currency]}.
                const exchangeVariables = exchangeCondition.Variables || [];
                const targetCurrency = exchangeVariables[exchangeVariables.length - 1];
                const selectedField = this.getExchangeableFields().find((field) =>
                    this.getConditionParameter(field) === exchangeCondition.SubConditions?.[0]?.Variables?.[0] &&
                    (!this.getSourceCurrencyParameter(field) ||
                        this.getSourceCurrencyParameter(field) === exchangeVariables[0]));
                if (selectedField) {
                    document.getElementById("boolcurrencyradio").checked = true;
                    document.getElementById("boolmodal_currency").classList.add("available");
                    document.getElementById("currencyfieldselector").value = selectedField.Name;
                    document.getElementById("currencyselector").value = targetCurrency || "USD";
                    document.getElementById("currencycompareoperator").value = this.editor.namingmap[currentnode.Operator] || "greater_than";
                    const targetValue = currentnode.SubConditions?.[1];
                    if (targetValue) {
                        const target = JSON.stringify(targetValue);
                        document.getElementById("currencycomparetarget").value = target;
                        document.getElementById("currencycomparetargetplacedisp").innerHTML = this.editor._summarize(targetValue);
                        document.getElementById("currencycomparetargetplacedisp").style["display"] = "inline";
                        document.getElementById("currencycomparetargetplaceholder").style["display"] = "none";
                    }
                    this.updateExchangeRateWarning();
                }
            }

            document.getElementById("boolModal").style["display"] = "block";
            document.getElementById("boolPath").value = path;
            
            // Store reference to editor for callback
            const self = this;
            document.getElementById("boolSubmitButton").onclick = function() {
                self.editor._editBoolItem(path);
            };
            this.validate();
        } catch (err) {
            console.error('Error in BoolDialogHandler.open():', err);
        }
    }

    /**
     * Validate boolean dialog form inputs
     */
    validate() {
        document.getElementById("boolSubmitButton").disabled = "disabled";
        if (document.getElementById("booltextradio").checked) {
            document.getElementById("boolSubmitButton").disabled =
                document.getElementById("textcomparebasevalue").value &&
                document.getElementById("textcomparebasetype").value && 
                document.getElementById("textconditionselectvalue").value && 
                document.getElementById("textconditionselecttype").value ? "" : "disabled";
        } else if (document.getElementById("boolnumericradio").checked) {
            document.getElementById("boolSubmitButton").disabled =
                document.getElementById("numericcomparebase").value &&
                document.getElementById("numericcompareoperator").value && 
                document.getElementById("numericcomparetarget").value ? "" : "disabled";
        } else if (document.getElementById("boolcurrencyradio").checked) {
            document.getElementById("boolSubmitButton").disabled =
                this.getSelectedExchangeableField() &&
                document.getElementById("currencyselector").value &&
                document.getElementById("currencycompareoperator").value &&
                document.getElementById("currencycomparetarget").value ? "" : "disabled";
        } else if (document.getElementById("boolconditionradio").checked) {
            document.getElementById("boolSubmitButton").disabled =
                document.getElementById("boolcondition").value ? "" : "disabled";
        }
    }

    getExchangeableFields() {
        return this.editor.eventFieldOptions.filter((field) => field.Exchangeable === true);
    }

    getConditionParameter(field) {
        return field.ConditionParameter || field.Name;
    }

    getSourceCurrencyParameter(field) {
        return field.SourceCurrencyParameter || "";
    }

    getSelectedExchangeableField() {
        const selectedName = document.getElementById("currencyfieldselector").value;
        return this.getExchangeableFields().find((field) => field.Name === selectedName);
    }

    populateExchangeableFields() {
        const selector = document.getElementById("currencyfieldselector");
        selector.replaceChildren();
        for (const field of this.getExchangeableFields()) {
            const option = document.createElement("option");
            option.value = field.Name;
            option.textContent = field.Label || field.Name;
            selector.appendChild(option);
        }
    }

    updateExchangeRateWarning() {
        const field = this.getSelectedExchangeableField();
        const warning = document.getElementById("currencyratewarning");
        warning.style.display = field?.ExchangeRateApproximate ? "block" : "none";
    }

    applyExchangeFieldCurrencyDefault() {
        const currency = this.getSelectedExchangeableField()?.ExchangeRateCurrency;
        const selector = document.getElementById("currencyselector");
        if (currency && Array.from(selector.options).some((option) => option.value === currency)) {
            selector.value = currency;
        }
    }
}

class TextDialogHandler {
    constructor(editor) {
        this.editor = editor;
        document.getElementById("textEnvArea").onclick = function(e) {
            document.getElementById('textenvradio').checked=true;
            document.getElementById('textEnvArea').classList.add('available');
            document.getElementById('textColorArea').classList.remove('available');
            document.getElementById('textEnterArea').classList.remove('available');
            document.getElementById('textExtArea').classList.add('available');
            document.getElementById('textExtSelect').disabled='';
            document.getElementById('textColorExtArea').classList.remove('available');
            document.getElementById('textColorExtSelect').disabled='disabled';
            this.validate();
        }.bind(this);

        document.getElementById("textEnvSelect").onchange = this.validate;

        document.getElementById("textColorArea").onclick = function(e) {
            document.getElementById('textcolorradio').checked=true;
            document.getElementById('textColorArea').classList.add('available');
            document.getElementById('textEnvArea').classList.remove('available');
            document.getElementById('textEnterArea').classList.remove('available');
            document.getElementById('textExtArea').classList.remove('available');
            document.getElementById('textExtSelect').disabled='disabled';
            document.getElementById('textColorExtArea').classList.add('available');
            document.getElementById('textColorExtSelect').disabled='';
            this.validate();
        }.bind(this);

        document.getElementById("textColorExtSelect").onchange = this.validate;

        document.getElementById("textEnterArea").onclick = function (){
            document.getElementById('textenterradio').checked=true;
            document.getElementById('textEnterArea').classList.add('available');
            document.getElementById('textEnvArea').classList.remove('available');
            document.getElementById('textExtArea').classList.remove('available');
            document.getElementById('textExtSelect').disabled='disabled';
            document.getElementById('textColorArea').classList.remove('available');
            document.getElementById('textColorExtArea').classList.remove('available');
            document.getElementById('textColorExtSelect').disabled='disabled';
            this.validate();
        }.bind(this);

        document.getElementById("textEnter").onchange = this.validate;

        document.getElementById("textExtArea").onchange = function(e) {
            document.getElementById('textenvradio').checked=true;
            document.getElementById('textEnvArea').classList.add('available');
            document.getElementById('textColorArea').classList.remove('available');
            document.getElementById('textColorExtArea').classList.remove('available');
            document.getElementById('textExtArea').classList.add('available');
            this.validate();
        }.bind(this);

        document.getElementById("textExtSelect").onchange = function(e) {
            this.validate();
            document.getElementById('textExtRegex').style['display']=e.target.value=='regex_extract'?'inline-block':'none';
            document.getElementById('textExtSubFrom').style['display']=e.target.value=='substring'?'inline-block':'none';
            document.getElementById('textExtSubTo').style['display']=e.target.value=='substring'?'inline-block':'none';
            document.getElementById('textExtFirst').style['display']=e.target.value=='first'?'inline-block':'none';
            document.getElementById('textExtLast').style['display']=e.target.value=='last'?'inline-block':'none';
        }.bind(this);
        
        if (document.getElementById("textExtSelect").options.length === 0) {
            const emptyoption = document.createElement("option");
            emptyoption.value = "";
            emptyoption.text = "";
            document.getElementById("textExtSelect").appendChild(emptyoption);
            for (const i in editor.textextractors) {
                const option = document.createElement("option");
                option.value = editor.namingmap[editor.textextractors[i]] ||editor.textextractors[i];
                option.text = translations[editor.textextractors[i]] || editor.textextractors[i];
                document.getElementById("textExtSelect").appendChild(option);
            }
        }

        document.getElementById("textExtRegex").onchange = this.validate;
        document.getElementById("textExtSubFrom").onchange = this.validate;
        document.getElementById("textExtSubTo").onchange = this.validate;
        document.getElementById("textExtFirst").onchange = this.validate;
        document.getElementById("textExtLast").onchange = this.validate;

        document.getElementById("textColorExtArea").onchange = function(e) {
            document.getElementById('textcolorradio').checked=true;
            document.getElementById('textEnvArea').classList.remove('available');
            document.getElementById('textExtArea').classList.remove('available');
            document.getElementById('textColorArea').classList.add('available');
            document.getElementById('textColorExtArea').classList.add('available');
            this.validate();
        }.bind(this);

        document.getElementById("textColorsourceSelect").onchange = this.validate;
        document.getElementById("textColorExtSelect").onchange = function(e) {
            this.validate();
            document.getElementById('textColorExtRegex').style['display']=e.target.value=='regex_extract'?'inline-block':'none';
            document.getElementById('textColorExtSubFrom').style['display']=e.target.value=='substring'?'inline-block':'none';
            document.getElementById('textColorExtSubTo').style['display']=e.target.value=='substring'?'inline-block':'none';
            document.getElementById('textColorExtFirst').style['display']=e.target.value=='first'?'inline-block':'none';
            document.getElementById('textColorExtLast').style['display']=e.target.value=='last'?'inline-block':'none';
        }.bind(this);
        
        if (document.getElementById("textColorExtSelect").options.length === 0) {
            const emptyoption = document.createElement("option");
            emptyoption.value = "";
            emptyoption.text = "";
            document.getElementById("textColorExtSelect").appendChild(emptyoption);
            for (const i in editor.textextractors) {
                const option = document.createElement("option");
                option.value = editor.namingmap[editor.textextractors[i]] ||editor.textextractors[i];
                option.text = translations[editor.textextractors[i]] || editor.textextractors[i];
                document.getElementById("textColorExtSelect").appendChild(option);
            }
        }

        document.getElementById("textColorExtRegex").onchange = this.validate;
        document.getElementById("textColorExtSubFrom").onchange = this.validate;
        document.getElementById("textColorExtSubTo").onchange = this.validate;
        document.getElementById("textColorExtFirst").onchange = this.validate;
        document.getElementById("textColorExtLast").onchange = this.validate;
    }

    /**
     * Open text dialog for editing text conditions
     */
    open(currentvalue, currenttype, currentextractor, currentextractorval, includeenv, includeenter, callback, validator, options){
        const includeColor = options?.includeColor === true;
        document.getElementById("textBody").className = "";
        document.getElementById("textBody").classList.add("modal-body");
        document.getElementById("textBody").classList.add("textselection");
        if (includeColor) {
            document.getElementById("textBody").classList.add("includecolor");
        }
        document.getElementById("textcolorradio").checked = false;
        document.getElementById("textcolorradio").style["display"] = includeColor ? "inline-block" : "none";
        document.getElementById("textenvradio").checked = currenttype == "env";
        const defaultEventField = (this.editor.eventFieldOptions.find((field) => field.Name === "message") || this.editor.eventFieldOptions[0])?.Name || "";
        document.getElementById("textEnvSelect").value = currenttype == "env" ? currentvalue : defaultEventField;
        document.getElementById("textColorsourceSelect").value = defaultEventField;
        document.getElementById("textColorExtSelect").value = "wholesentence";
        document.getElementById("textColorExtSelect").disabled = "disabled";
        for (const id of ["textColorExtRegex", "textColorExtSubFrom", "textColorExtSubTo", "textColorExtFirst", "textColorExtLast"]) {
            document.getElementById(id).style["display"] = "none";
            document.getElementById(id).value = "";
        }
        document.getElementById('textColorExtArea').classList.remove('available');
        document.getElementById("textenterradio").checked = currenttype == "variable";
        document.getElementById("textEnter").value = currenttype == "variable" ? currentvalue : "";
        document.getElementById("textValidator").value = validator ?? "";

        document.getElementById('textColorArea').classList.remove('available');
        document.getElementById('textEnterArea').classList.remove('available');
        document.getElementById('textEnvArea').classList.remove('available');
        document.getElementById('textExtArea').classList.remove('available');
        document.getElementById('textExtSelect').disabled = currenttype == "variable" || !includeenv ? "disabled" : "";
        document.getElementById('textExtSelect').value=currentextractor??"wholesentence";
        document.getElementById('textExtRegex').style['display']= currentextractor=="regex_extract" ? "inline-block":"none";
        document.getElementById('textExtRegex').value=currentextractor=="regex_extract"?currentextractorval:"";
        document.getElementById('textExtSubFrom').style['display']= currentextractor=="substring" ? "inline-block":"none";
        document.getElementById('textExtSubFrom').value=currentextractor=="substring"?currentextractorval?.split("-")[0]:"";
        document.getElementById('textExtSubTo').style['display']= currentextractor=="substring" ? "inline-block":"none";
        document.getElementById('textExtSubTo').value=currentextractor=="substring"&&currentextractorval?.length>1?currentextractorval.split("-")[1]:"";
        document.getElementById('textExtFirst').style['display']= currentextractor=="first" ? "inline-block":"none";
        document.getElementById('textExtFirst').value=currentextractor=="first"?currentextractorval:"";
        document.getElementById('textExtLast').style['display']= currentextractor=="last" ? "inline-block":"none";
        document.getElementById('textExtLast').value=currentextractor=="last"?currentextractorval:"";
        document.getElementById("textenterradio").style["display"]= includeenter ? "inline-block" : "none";
        
        if (currenttype == "env" || !includeenter) {
            document.getElementById('textEnvArea').classList.add('available');
            document.getElementById('textExtArea').classList.add('available');
        } else if (currenttype == "variable" || !includeenv) {
            document.getElementById('textEnterArea').classList.add('available');
        }
        if (includeenter) {
            document.getElementById("textBody").classList.add("includeenter");
            document.getElementById("textenvradio").style["display"]= "inline-block";
        } else {
            document.getElementById("textenvradio").checked = true;
            document.getElementById("textenvradio").style["display"]= "none";
        }
        if (includeenv) {
            document.getElementById("textBody").classList.add("includeenv");
            document.getElementById("textenterradio").style["display"]= "inline-block";
        } else {
            document.getElementById("textenterradio").checked = true;
            document.getElementById("textenterradio").style["display"]= "none";
        }
        this.validate();
        document.getElementById("textModal").style["display"] = "block";
        document.getElementById("textSubmitButton").onclick = function() {
            let dispval,val,type,exttype,extval,env;
            if (includeColor && document.getElementById("textcolorradio").checked) {
                val = document.getElementById("textColorsourceSelect").value;
                type = "color";
                exttype = document.getElementById("textColorExtSelect").value || "wholesentence";
                switch (exttype) {
                    case "regex_extract":
                        extval = document.getElementById("textColorExtRegex").value;
                        break;
                    case "substring":
                        extval = `${document.getElementById('textColorExtSubFrom').value}-${document.getElementById('textColorExtSubTo').value}`;
                        break;
                    case "first":
                        extval = document.getElementById("textColorExtFirst").value;
                        break;
                    case "last":
                        extval = document.getElementById("textColorExtLast").value;
                        break;
                    default:
                        exttype = "wholesentence";
                        extval = "";
                        break;
                }
            } else if (document.getElementById("textenterradio").checked) {
                dispval = document.getElementById("textEnter").value;
                val = document.getElementById("textEnter").value;
                type = "variable";
            } else if (document.getElementById("textenvradio").checked) {
                val = document.getElementById("textEnvSelect").value;
                env = this.editor._generateLocalizedKey(val);
                type = "env";
                exttype = document.getElementById("textExtSelect").value;
                switch (exttype) {
                    case "regex_extract":
                        extval = document.getElementById("textExtRegex").value;
                        dispval = this.editor._generateDisplayText("extract", "regex_extract", env, extval);
                        break;
                    case "substring":
                        let from = document.getElementById('textExtSubFrom').value;
                        let to = document.getElementById('textExtSubTo').value;
                        extval = `${from}-${to}`;
                        dispval = this.editor._generateDisplayText("extract", "substring", env, from, to);
                        break;
                    case "first":
                        extval = document.getElementById("textExtFirst").value;
                        dispval = this.editor._generateDisplayText("extract", "first", env, extval);
                        break;
                    case "last":
                        extval = document.getElementById("textExtLast").value;
                        dispval = this.editor._generateDisplayText("extract", "last", env, extval);
                        break;
                    default:
                        extval = "";
                        exttype = "wholesentence";
                        dispval = this.editor._generateDisplayText("extract", "wholesentence", env);
                        break;
                }
            }
            callback(dispval, val, type, exttype, extval);
            document.getElementById("textModal").style["display"] = "none";
        }.bind(this);
        return this;
    }

    validate() {
        let valid = false;
        if (document.getElementById("textenvradio").checked) {
            valid = document.getElementById("textEnvSelect").value;
            if (document.getElementById("textExtSelect").value=="regex_extract") {
            try {
                RegExp(document.getElementById("textExtRegex").value);
            } catch {
                valid = false;
            }
            } else if (document.getElementById("textExtSelect").value=="substring") {
                try {
                    valid = isNaN(parseInt(document.getElementById("textExtSubTo").value)) ^ isNaN(parseInt(document.getElementById("textExtSubFrom").value)) || parseInt(document.getElementById("textExtSubTo").value) >= parseInt(document.getElementById("textExtSubFrom").value);
                } catch {
                    valid = false;
                }
            } else if (document.getElementById("textExtSelect").value=="first") {
                valid = parseInt(document.getElementById("textExtFirst").value);
            } else if (document.getElementById("textExtSelect").value=="last") {
                valid = parseInt(document.getElementById("textExtLast").value);
            }
        } else if (document.getElementById("textcolorradio").checked) {
            valid = document.getElementById("textColorsourceSelect").value;
            const colorExt = document.getElementById("textColorExtSelect").value;
            if (colorExt == "regex_extract") {
                try {
                    RegExp(document.getElementById("textColorExtRegex").value);
                } catch {
                    valid = false;
                }
            } else if (colorExt == "first") {
                valid = parseInt(document.getElementById("textColorExtFirst").value);
            } else if (colorExt == "last") {
                valid = parseInt(document.getElementById("textColorExtLast").value);
            }
        } else if (document.getElementById("textenterradio").checked) {
            valid = document.getElementById("textEnter").value;
            if (document.getElementById("textValidator").value) {
                valid &&= document.getElementById("textEnter").value.match(document.getElementById("textValidator").value);
            }
        }
        
        document.getElementById("textSubmitButton").disabled = valid ? "" : "disabled";
    }
}

class ExchangeDialogHandler {
    constructor(editor) {
        this.editor = editor;
    }

    open(currentvalue, currenttype, currentextractor, currentextractorval, includeenv, includeenter, callback, validator){
        document.getElementById("exchangeModal").style["display"] = "block";
        document.getElementById("exchangeSubmitButton").onclick = function() {
            let exchange = document.getElementById("exchangeSelect").value;
            callback(exchange, exchange);
            document.getElementById("exchangeModal").style["display"] = "none";
        }.bind(this);
    }
}

class RangeDialogHandler {
    constructor(editor) {
        this.editor = editor;
        document.getElementById("textRangeFrom").onchange = this.validate;
        document.getElementById("textRangeFrom").value = "";
        document.getElementById("textRangeTo").onchange = this.validate;
        document.getElementById("textRangeTo").value = "";
    }

    open(current, callback, operator) {
        const description = document.getElementById("textRangeDescription");
        if (description) {
            if (description.dataset.defaultText === undefined) {
                description.dataset.defaultText = description.innerText;
            }
            const key = operator === "INCLUDES" ? "range-description-includes"
                : operator === "SUBSTRING" ? "range-description-substring" : null;
            description.innerText = (key && translations[key]) || description.dataset.defaultText;
        }
        if (!current||current.indexOf("-")<0) {
            document.getElementById("textRangeFrom").value = current;
            document.getElementById("textRangeTo").value = "";
        } else {
            document.getElementById("textRangeFrom").value = current.split("-")[0];
            document.getElementById("textRangeTo").value = current.split("-")[1];
        }
        document.getElementById("textRangeSubmitButton").onclick = function() {
            let from = document.getElementById("textRangeFrom").value;
            let to = document.getElementById("textRangeTo").value;
            // Always store "from-to" so a single "from" reads as "from onwards"
            // ("2-") for both INCLUDES (times) and SUBSTRING (characters).
            const range = (from || to) ? `${from}-${to}` : "";
            callback(range, range);
            document.getElementById("textRangeModal").style["display"] = "none";
        }.bind(this);
        document.getElementById("textRangeModal").style["display"] = "block";
    }

    validate() {
        if (!document.getElementById("textRangeFrom").value || !document.getElementById("textRangeTo").value ||
            parseInt(document.getElementById("textRangeFrom").value) <= parseInt(document.getElementById("textRangeTo").value)) {
            document.getElementById("textRangeSubmitButton").disabled = "";
        } else {
            document.getElementById("textRangeSubmitButton").disabled = "disabled";
        }
    }
}

/**
 * TextConditionDialogHandler - Manages the text condition dialog for the ConditionEditor
 */
class TextConditionDialogHandler {
    constructor(editor) {
        this.editor = editor;

        document.getElementById("ext_eq").onclick = function(e) {
            document.getElementById('textConditionEqualradio').checked=true;
            document.getElementById('ext_eq').classList.add('available');
            document.getElementById('ext_range').classList.remove('available');
            document.getElementById('ext_reg').classList.remove('available');
            this.validate();
        }.bind(this);

        document.getElementById("textConditionEqualradio").onselect = this.validate;
        document.getElementById("textconditionequals").onchange = this.validate;

        document.getElementById("ext_range").onclick = function(e) {
            document.getElementById('textconditionrangeradio').checked=true;
            document.getElementById('ext_eq').classList.remove('available');
            document.getElementById('ext_range').classList.add('available');
            document.getElementById('ext_reg').classList.remove('available');
            this.validate();
        }.bind(this);

        document.getElementById("textconditionrangeradio").onselect = this.validate;
        document.getElementById("textconditionrangetext").onchange = this.validate;
        document.getElementById("textconditionrange-from").onchange = this.validate;
        document.getElementById("textconditionrange-to").onchange = this.validate;

        document.getElementById("ext_reg").onclick = function(e) {
            document.getElementById('textconditionregexradio').checked=true;
            document.getElementById('ext_eq').classList.remove('available');
            document.getElementById('ext_range').classList.remove('available');
            document.getElementById('ext_reg').classList.add('available');
            this.validate();
        }.bind(this);

        document.getElementById("textconditionregexradio").onselect = this.validate;
        document.getElementById("textconditionregex").onchange = this.validate;
    }

    /**
     * Open text condition dialog for editing text condition operators
     */
    open(currenttype, currentrange, currentval, callback) {
        document.getElementById("textConditionEqualradio").checked = currenttype == "equals";
        document.getElementById("textconditionrangeradio").checked = currenttype == "includes";
        document.getElementById("textconditionregexradio").checked = currenttype == "regex_match";
        document.getElementById("textconditionrange-from").value = currenttype == "includes" ? currentrange.split("-")[0] : "";
        document.getElementById("textconditionrange-to").value = currenttype == "includes" && currentrange.indexOf("-") && currentrange !== "-" ? currentrange.split("-")[1] : "";
        document.getElementById("textconditionequals").value = currenttype == "equals" ? currentval : "";
        document.getElementById("textconditionrangetext").value = currenttype == "includes" ? currentval : "";
        document.getElementById("textconditionregex").value = currenttype == "regex_match" ? currentval : "";
        this.validate();
        document.getElementById("textConditionModalButton").onclick = () => {
            let dispval, type, range, val;
            if (document.getElementById("textConditionEqualradio").checked) {
                type = "equals";
                val = document.getElementById("textconditionequals").value;
                dispval = this.editor._generateDisplayText("input", "equals", val);
            } else if (document.getElementById("textconditionrangeradio").checked) {
                type = "includes";
                val = document.getElementById("textconditionrangetext").value;
                range = `${document.getElementById("textconditionrange-from").value}-${document.getElementById("textconditionrange-to").value}`;
                dispval = this.editor._generateDisplayText("input", "includes", val, document.getElementById("textconditionrange-from").value, document.getElementById("textconditionrange-to").value);
            } else if (document.getElementById("textconditionregexradio").checked) {
                type = "regex_match";
                val = document.getElementById("textconditionregex").value;
                dispval = this.editor._generateDisplayText("input", "regex_match", val);
            }
            callback(dispval, type, range, val);
            document.getElementById("textConditionModal").style["display"] = "none";
        }
        document.getElementById("textConditionModal").style["display"] = "block";
    }

    /**
     * Validate text condition dialog form inputs
     */
    validate() {
        if (document.getElementById("textConditionEqualradio").checked) {
            document.getElementById("textConditionModalButton").disabled = document.getElementById("textconditionequals").value?"":"disabled";
            return;
        } else if (document.getElementById("textconditionrangeradio").checked) {
            document.getElementById("textConditionModalButton").disabled = document.getElementById("textconditionrangetext").value && (!document.getElementById("textconditionrange-from").value 
            || !document.getElementById("textconditionrange-to").value || 
            parseInt(document.getElementById("textconditionrange-to").value) > 
            parseInt(document.getElementById("textconditionrange-from").value)) ? "" : "disabled";
            return;
        } else if (document.getElementById("textconditionregexradio").checked) {
            try {
                RegExp(document.getElementById("textconditionregex").value);
                document.getElementById("textConditionModalButton").disabled = "";
            } catch {
                document.getElementById("textConditionModalButton").disabled = "disabled";
            }
            return;
        }
        document.getElementById("textConditionModalButton").disabled = "disabled";
    }
}

/**
 * NumericDialogHandler - Manages the numeric input dialog for the ConditionEditor
 */
class NumericDialogHandler {
    constructor(editor) {
        this.editor = editor;
        if (!document.getElementById("calctoolarea").children.length) {
            for (const i in this.editor.calcoperators) {
                const operatorbutton = document.createElement("div"), operatortype = this.editor.calcoperators[i];
                operatorbutton.innerHTML = this.editor.calcoperatorssign[operatortype];
                operatorbutton.classList.add("calcoperator");
                operatorbutton.setAttribute("operatortype", operatortype);
                operatorbutton.onclick = function(e){
                    this.appendOperator(e.target.getAttribute("operatortype"));
                }.bind(this);
                document.getElementById("calctoolarea").appendChild(operatorbutton);
            }
            const horizontalline = document.createElement("hr");
            document.getElementById("calctoolarea").appendChild(horizontalline);
            const calcvalinputbutton = document.createElement("div");
            calcvalinputbutton.classList.add("calcvalinputbutton");
            calcvalinputbutton.innerText = translations["calcvalinput"];
            calcvalinputbutton.onclick = this.openTextInput.bind(this);
            document.getElementById("calctoolarea").appendChild(calcvalinputbutton);
        }
        window.onkeyup = function(e) {
            if (window.keyupEvent) {
                window.keyupEvent.call(this, e);
            }
        }.bind(this);
    }

    /**
     * Open numeric input dialog for editing numeric formulas
     */
    open(currentformula, callback) {
        document.getElementById("calcformula").value = currentformula;
        document.getElementById("calccursorpos").value = "/";
        try {
            const formula = JSON.parse(currentformula);
            this.visualizeFormula(formula);
        } catch {
            this.visualizeFormula({});
        }
        document.getElementById("numModal").style["display"] = "block";
        this.validate();
        document.getElementById("numModalButton").onclick = function(){
            callback(document.getElementById("calcformula").value, document.getElementById("calcdisplay").innerText);
            document.getElementById("numModal").style["display"] = "none";
        }
        window.keyupEvent = function(e) {
            if (e.key === "Escape") {
                document.getElementById("numModal").style["display"] = "none";
            } else if (e.key === "Enter") {
                if (!document.getElementById("numModalButton").disabled) {
                    callback(document.getElementById("calcformula").value, document.getElementById("calcdisplay").innerText);
                    document.getElementById("numModal").style["display"] = "none";
                }
            } else if (!isNaN(e.key)) {
                this.typeNumericValue(parseInt(e.key));
            } else if (e.key === "+") {
                this.appendOperator("ADD");
            } else if (e.key === "-") {
                this.appendOperator("SUBTRACT");
            } else if (e.key === "*") {
                this.appendOperator("MULTIPLY");
            } else if (e.key === "/") {
                this.appendOperator("DIVIDE");
            } else if (e.key === "%") {
                this.appendOperator("MODULO");
            }
        }
        return this;
    }

    /**
     * Validate numeric dialog form inputs
     */
    validate() {
        const current = document.getElementById("calcformula").value;
        try {
            const formula = JSON.parse(current);
            const singlevalue = (formula.Operator == "PARSEINT" && !formula.SubConditions) || (formula.SubConditions && formula.SubConditions.length == 1 && formula.SubConditions[0].Operator === "PARSEINT");
            document.getElementById("numModalButton").disabled = singlevalue || this.checkNumValid(formula, true) ? "" : "disabled";
        } catch (e) {
            document.getElementById("numModalButton").disabled = "disabled";
        }
    }
    
    /**
     * Appends a calculation operator to the formula
     */
    appendOperator(operatortype) {
        this.appendWrappedOperatorToFormula(operatortype);
    }

    typeNumericValue(value) {
        const current = document.getElementById("calcformula").value;
        let formula;
        let placeHolderReplaced = false;
        try {
            formula = JSON.parse(current);
        } catch {
            formula = {};
        }
        const cursorpath = document.getElementById("calccursorpos").value;
        const pathParts = cursorpath.split("/").filter(part => part);
        let targetNode = formula;
        for (const part of pathParts) {
            const [type, index] = part.split(":");
            if (type === "sub" && targetNode.SubConditions) {
                if (targetNode.SubConditions[index]) {
                    targetNode = targetNode.SubConditions[index];
                } else {
                    targetNode.SubConditions[index] = {"Operator": "PARSEINT", "SubConditions": null, "Variables": []};
                    targetNode = targetNode.SubConditions[index];
                }
            } else if (type === "placeholder" && targetNode.SubConditions && targetNode.SubConditions[index]) {
                targetNode.SubConditions[targetNode.SubConditions.length] = {"Operator": "PARSEINT", "SubConditions": null, "Variables": [value]};
                placeHolderReplaced = true;
            } else {
                console.error(`Invalid path: ${cursorpath}`);
                return;
            }
        }
        if (!placeHolderReplaced) {
            if (targetNode.Operator === "PARSEINT" && !targetNode.SubConditions) {
                if (targetNode.Variables && targetNode.Variables.length > 0 && !isNaN(targetNode.Variables[0])) {
                    targetNode.Variables[0] = targetNode.Variables[0] + value.toString();
                } else {
                    targetNode.Variables = [value];
                }
            } else if (targetNode.SubConditions && targetNode.SubConditions.length === 1 && targetNode.SubConditions[0].Operator === "PARSEINT") {
                targetNode.SubConditions[0].Variables = [value];
            } else {
                targetNode.Operator = "PARSEINT";
                targetNode.Variables = [value];
            }
        }
        document.getElementById("calcformula").value = JSON.stringify(formula);
        this.visualizeFormula(formula); 
    }

    /**
     * Appends a value to the calculation formula
     */
    openTextInput() {
        const keyEventEvac = window.keyupEvent;
        window.keyupEvent = null;
        this.editor.textDialog.open(null, null, null, null, true, true, function(dispval, val, type, exttype, extval){
            let appendnode;
            if (type == "env") {
                if (exttype && exttype != "wholesentence" && extval) {
                    appendnode = {"Operator": "PARSEINT", "SubConditions": [{"Operator": this.editor.operatormap[exttype], "SubConditions": [{"Operator": "PARAM", "SubConditions": null, "Variables": [val]}], "Variables": [extval]}], "Variables": null };
                } else {
                    appendnode = {"Operator": "PARSEINT", "SubConditions": [{"Operator": "PARAM", "SubConditions": null, "Variables": [val]}], "Variables": null };
                }
            } else if (type == "variable") {
                appendnode = {"Operator": "PARSEINT", "SubConditions": null, "Variables": [val]};
            }
            if (appendnode) {
                this.appendItemToFormula(appendnode);
            }
            window.keyupEvent = keyEventEvac;
        }.bind(this), "^[0-9]+(\\.[0-9]+)?$");
        document.getElementById("textModal").ondialogclose = function(){ window.keyupEvent = keyEventEvac; };
    }

    /**
     * Appends a Exchange pattern
     */
    openExchangeInput() {
        this.editor.exchangeDialog.open(null, null, null, null, true, true, function(dispval, val, type, exttype, extval){
            let appendnode;
            if (type == "env") {
                if (exttype && exttype != "wholesentence" && extval) {
                    appendnode = {"Operator": "PARSEINT", "SubConditions": [{"Operator": this.editor.operatormap[exttype], "SubConditions": [{"Operator": "PARAM", "SubConditions": null, "Variables": [val]}], "Variables": [extval]}], "Variables": null };
                } else {
                    appendnode = {"Operator": "PARSEINT", "SubConditions": [{"Operator": "PARAM", "SubConditions": null, "Variables": [val]}], "Variables": null };
                }
            } else if (type == "variable") {
                appendnode = {"Operator": "PARSEINT", "SubConditions": null, "Variables": [val]};
            }
            if (appendnode) {
                this.appendItemToFormula(appendnode);
            }
        }.bind(this), "^[0-9]+(\\.[0-9]+)?$");
    }

    /**
     * Visualizes the calculation formula
     */
    visualizeFormula(val){
        const current = document.getElementById("calcformula").value;
        let formula;
        try {
            formula = JSON.parse(current);
        } catch {
            formula = {};
        }
        document.getElementById("visualizedcalc").after(document.getElementById("calccursor"));
        document.getElementById("visualizedcalc").replaceChildren();
        this.appendElem(formula, document.getElementById("visualizedcalc"), "");
        document.getElementById("calcdisplay").innerText = document.getElementById("visualizedcalc").innerText;
        const insertTopPlaceHolder = document.createElement("span");
        insertTopPlaceHolder.innerHTML = "&nbsp;";
        insertTopPlaceHolder.style["display"] = "inline-block";
        insertTopPlaceHolder.style["width"] = "0.3rem";
        insertTopPlaceHolder.style["height"] = "1.5rem";
        insertTopPlaceHolder.onclick = function(e){
            document.getElementById("calccursorpos").value = "/sub:0:pre";
            this.setCursor(JSON.parse(document.getElementById("calcformula").value));
        }.bind(this);
        document.getElementById("visualizedcalc").prepend(insertTopPlaceHolder);
        this.setCursor(formula);
    }

    /**
     * Updates cursor position in the formula editor
     */
    updateCursor(e){
        document.getElementById("calccursorpos").value = e.target.getAttribute("path");
        this.setCursor(JSON.parse(document.getElementById("calcformula").value));
        e.stopPropagation();
    }

    /**
     * Sets the cursor position in the formula
     */
    setCursor(node) {
        const cursorpath = document.getElementById("calccursorpos").value;
        let targetelement = document.getElementById("visualizedcalc");
        let prepending = false;
        for (const i in cursorpath.split("/")) {
            const address = cursorpath.split("/")[i];
            if (!address) {
                continue;
            }
            const type = address.split(":")[0];
            const index = address.split(":")[1];
            prepending = address.split(":").length > 2 && address.split(":")[2] == "pre";
            const directChildren = Array.from(targetelement.children).filter(child => child.classList.contains(type));
            targetelement = directChildren[index];
        }
        if (targetelement) {
            if (prepending) {
                targetelement.prepend(document.getElementById("calccursor"));
            } else {
                targetelement.append(document.getElementById("calccursor"));
            }
        } else {
            document.getElementById("visualizedcalc").append(document.getElementById("calccursor"));
        }
    }

    /**
     * Appends a calculation element to the UI
     */
    appendElem(node, base, path) {
        if (node) {
            switch(node.Operator) {
                case "ADD":
                    for (const i in node.SubConditions) {
                        if (base.childNodes.length) {
                            const plussign = document.createElement("span");
                            plussign.innerText = "＋";
                            plussign.setAttribute("path",  path + "/sub:" + i + ":pre");
                            plussign.onclick = this.updateCursor.bind(this);
                            plussign.classList.add("plussign");
                            base.append(plussign);
                        }
                        const child = document.createElement("span");
                        child.classList.add("sub");
                        if (node.SubConditions[i].SubConditions && node.SubConditions[i].SubConditions.length > 1) {
                            child.classList.add("plusbracket");
                        }
                        child.setAttribute("path",  path + "/sub:" + i);
                        child.onclick = this.updateCursor.bind(this);
                        this.appendElem(node.SubConditions[i], child, path + "/sub:" + i);
                        base.append(child);
                    }
                    for (const i in node.Variables) {
                        if (base.childNodes.length) {
                            const plussign = document.createElement("span");
                            plussign.classList.add("plussign");
                            plussign.setAttribute("path",  path + "/const:" + i + ":pre");
                            plussign.onclick = this.updateCursor.bind(this);
                            plussign.innerText = "＋";
                            base.append(plussign);
                        }
                        const prependelem = document.createElement("span");
                        prependelem.setAttribute("path",  path + "/const:" + i);
                        prependelem.onclick = this.updateCursor.bind(this);
                        prependelem.classList.add("prepend");
                        base.append(prependelem);
                        const variableelem = document.createElement("span");
                        variableelem.classList.add("const");
                        variableelem.classList.add("add");
                        variableelem.setAttribute("path",  path + "/const:" + i);
                        variableelem.onclick = this.updateCursor.bind(this);
                        variableelem.innerText = node.Variables[i];
                        base.append(variableelem);
                        const appendelem = document.createElement("span");
                        appendelem.classList.add("append");
                        appendelem.setAttribute("path",  path + "/const:" + i);
                        appendelem.onclick = this.updateCursor.bind(this);
                        base.append(appendelem);
                    }
                    if ((!node.SubConditions || node.SubConditions.length < 2) && (!node.Variables || node.Variables.length < 2)) {
                        if ((!node.SubConditions || node.SubConditions.length < 1) && (!node.Variables || node.Variables.length < 1)){
                            const placeholder = document.createElement("span");
                            placeholder.classList.add("placeholder");
                            placeholder.innerText = translations["calc-missingvalue"];
                            placeholder.setAttribute("path",  path + "/placeholder:0");
                            placeholder.onclick = this.fillPlaceHolder.bind(this);
                            base.append(placeholder);
                        }
                        const plussign = document.createElement("span");
                        plussign.innerText = "＋";
                        base.append(plussign);
                        const placeholder = document.createElement("span");
                        placeholder.classList.add("placeholder");
                        placeholder.innerText = translations["calc-missingvalue"];
                        placeholder.setAttribute("path",  path + "/placeholder:0");
                        placeholder.onclick = this.fillPlaceHolder.bind(this);
                        base.append(placeholder);
                    }
                    break;
                case "MULTIPLY":
                    for (const i in node.SubConditions) {
                        if (base.childNodes.length) {
                            const multiplysign = document.createElement("span");
                            multiplysign.innerText = "×";
                            multiplysign.setAttribute("path",  path + "/sub:" + i + ":pre");
                            multiplysign.onclick = this.updateCursor.bind(this);
                            multiplysign.classList.add("multiplysign");
                            base.append(multiplysign);
                        }
                        const child = document.createElement("span");
                        if (node.SubConditions[i].SubConditions && node.SubConditions[i].SubConditions.length > 1) {
                            child.classList.add("multiplybracket");
                        }
                        child.classList.add("sub");
                        this.appendElem(node.SubConditions[i], child, path + "/sub:" + i);
                        if (child.childNodes.length && node.SubConditions[i].Operator != "PARAM" && node.SubConditions[i].Operator != "PARSEINT") {
                            const bracketbegin = document.createElement("span");
                            bracketbegin.innerText = "(";
                            bracketbegin.setAttribute("path",  path + "/sub:" + i + ":pre");
                            bracketbegin.onclick = this.updateCursor.bind(this);
                            child.prepend(bracketbegin);
                            const bracketend = document.createElement("span");
                            bracketend.innerText = ")";
                            bracketend.setAttribute("path",  path + "/sub:" + i);
                            bracketend.onclick = this.updateCursor.bind(this);
                            child.append(bracketend);
                        }
                        child.setAttribute("path",  path + "/sub:" + i);
                        child.onclick = this.updateCursor.bind(this);
                        base.append(child);
                    }
                    for (const i in node.Variables) {
                        if (base.childNodes.length) {
                            const multiplysign = document.createElement("span");
                            multiplysign.classList.add("multiplysign");
                            multiplysign.setAttribute("path",  path + "/const:" + i + ":pre");
                            multiplysign.onclick = this.updateCursor.bind(this);
                            multiplysign.innerText = "×";
                            base.append(multiplysign);
                        }
                        const prependelem = document.createElement("span");
                        prependelem.setAttribute("path",  path + "/const:" + i);
                        prependelem.onclick = this.updateCursor.bind(this);
                        prependelem.classList.add("prepend");
                        base.append(prependelem);
                        const variableelem = document.createElement("span");
                        variableelem.classList.add("const");
                        variableelem.classList.add("multiply");
                        variableelem.setAttribute("path",  path + "/const:" + i);
                        variableelem.onclick = this.updateCursor.bind(this);
                        variableelem.innerText = node.Variables[i];
                        base.append(variableelem);
                        const appendelem = document.createElement("span");
                        appendelem.classList.add("append");
                        appendelem.setAttribute("path",  path + "/const:" + i);
                        appendelem.onclick = this.updateCursor.bind(this);
                        base.append(appendelem);
                    }
                    if ((!node.SubConditions || node.SubConditions.length < 2) && (!node.Variables || node.Variables.length < 2)) {
                        if ((!node.SubConditions || node.SubConditions.length < 1) && (!node.Variables || node.Variables.length < 1)){
                            const placeholder = document.createElement("span");
                            placeholder.classList.add("placeholder");
                            placeholder.innerText = translations["calc-missingvalue"];
                            placeholder.setAttribute("path",  path + "/placeholder:0");
                            placeholder.onclick = this.fillPlaceHolder.bind(this);
                            base.append(placeholder);
                        }
                        const multiplysign = document.createElement("span");
                        multiplysign.innerText = "×";
                        base.append(multiplysign);
                        const placeholder = document.createElement("span");
                        placeholder.classList.add("placeholder");
                        placeholder.innerText = translations["calc-missingvalue"];
                        placeholder.setAttribute("path",  path + "/placeholder:0");
                        placeholder.onclick = this.fillPlaceHolder.bind(this);
                        base.append(placeholder);
                    }
                    break;
                case "SUBTRACT":
                    for (const i in node.SubConditions) {
                        if (base.childNodes.length) {
                            const minussign = document.createElement("span");
                            minussign.innerText = "－";
                            minussign.setAttribute("path",  path + "/sub:" + i + ":pre");
                            minussign.onclick = this.updateCursor.bind(this);
                            minussign.classList.add("minussign");
                            base.append(minussign);
                        }
                        const child = document.createElement("span");
                        child.classList.add("sub");
                        if (node.SubConditions[i].SubConditions && node.SubConditions[i].SubConditions.length > 1) {
                            child.classList.add("minusbracket");
                        }
                        child.setAttribute("path",  path + "/sub:" + i);
                        child.onclick = this.updateCursor.bind(this);
                        this.appendElem(node.SubConditions[i], child, path + "/sub:" + i);
                        base.append(child);
                    }
                    for (const i in node.Variables) {
                        if (base.childNodes.length) {
                            const minussign = document.createElement("span");
                            minussign.classList.add("minussign");
                            minussign.setAttribute("path",  path + "/const:" + i + ":pre");
                            minussign.onclick = this.updateCursor.bind(this);
                            minussign.innerText = "－";
                            base.append(minussign);
                        }
                        const prependelem = document.createElement("span");
                        prependelem.setAttribute("path",  path + "/const:" + i);
                        prependelem.onclick = this.updateCursor.bind(this);
                        prependelem.classList.add("prepend");
                        base.append(prependelem);
                        const variableelem = document.createElement("span");
                        variableelem.classList.add("const");
                        variableelem.classList.add("subtract");
                        variableelem.setAttribute("path",  path + "/const:" + i);
                        variableelem.onclick = this.updateCursor.bind(this);
                        variableelem.innerText = node.Variables[i];
                        base.append(variableelem);
                        const appendelem = document.createElement("span");
                        appendelem.classList.add("append");
                        appendelem.setAttribute("path",  path + "/const:" + i);
                        appendelem.onclick = this.updateCursor.bind(this);
                        base.append(appendelem);
                    }
                    if ((!node.SubConditions || node.SubConditions.length < 2) && (!node.Variables || node.Variables.length < 2)) {
                        if ((!node.SubConditions || node.SubConditions.length < 1) && (!node.Variables || node.Variables.length < 1)){
                            const placeholder = document.createElement("span");
                            placeholder.classList.add("placeholder");
                            placeholder.innerText = translations["calc-missingvalue"];
                            placeholder.setAttribute("path",  path + "/placeholder:0");
                            placeholder.onclick = this.fillPlaceHolder.bind(this);
                            base.append(placeholder);
                        }
                        const minussign = document.createElement("span");
                        minussign.innerText = "－";
                        base.append(minussign);
                        const placeholder = document.createElement("span");
                        placeholder.classList.add("placeholder");
                        placeholder.innerText = translations["calc-missingvalue"];
                        placeholder.setAttribute("path",  path + "/placeholder:0");
                        placeholder.onclick = this.fillPlaceHolder.bind(this);
                        base.append(placeholder);
                    }
                    break;
                case "DIVIDE":
                    for (const i in node.SubConditions) {
                        if (base.childNodes.length) {
                            const divisionsign = document.createElement("span");
                            divisionsign.innerText = "÷";
                            divisionsign.setAttribute("path",  path + "/sub:" + i + ":pre");
                            divisionsign.onclick = this.updateCursor.bind(this);
                            divisionsign.classList.add("divisionsign");
                            base.append(divisionsign);
                        }
                        const child = document.createElement("span");
                        if (node.SubConditions[i].SubConditions && node.SubConditions[i].SubConditions.length > 1) {
                            child.classList.add("divisionbracket");
                        }
                        child.classList.add("sub");
                        this.appendElem(node.SubConditions[i], child, path + "/sub:" + i);
                        if (child.childNodes.length && node.SubConditions[i].Operator != "PARAM" && node.SubConditions[i].Operator != "PARSEINT") {
                            const bracketbegin = document.createElement("span");
                            bracketbegin.innerText = "(";
                            bracketbegin.setAttribute("path",  path + "/sub:" + i + ":pre");
                            bracketbegin.onclick = this.updateCursor.bind(this);
                            child.prepend(bracketbegin);
                            const bracketend = document.createElement("span");
                            bracketend.innerText = ")";
                            bracketend.setAttribute("path",  path + "/sub:" + i);
                            bracketend.onclick = this.updateCursor.bind(this);
                            child.append(bracketend);
                        }
                        child.setAttribute("path",  path + "/sub:" + i);
                        child.onclick = this.updateCursor.bind(this);
                        base.append(child);
                    }
                    for (const i in node.Variables) {
                        if (base.childNodes.length) {
                            const divisionsign = document.createElement("span");
                            divisionsign.classList.add("divisionsign");
                            divisionsign.setAttribute("path",  path + "/const:" + i + ":pre");
                            divisionsign.onclick = this.updateCursor.bind(this);
                            divisionsign.innerText = "÷";
                            base.append(divisionsign);
                        }
                        const prependelem = document.createElement("span");
                        prependelem.setAttribute("path",  path + "/const:" + i);
                        prependelem.onclick = this.updateCursor.bind(this);
                        prependelem.classList.add("prepend");
                        base.append(prependelem);
                        const variableelem = document.createElement("span");
                        variableelem.classList.add("const");
                        variableelem.classList.add("division");
                        variableelem.setAttribute("path",  path + "/const:" + i);
                        variableelem.onclick = this.updateCursor.bind(this);
                        variableelem.innerText = node.Variables[i];
                        base.append(variableelem);
                        const appendelem = document.createElement("span");
                        appendelem.classList.add("append");
                        appendelem.setAttribute("path",  path + "/const:" + i);
                        appendelem.onclick = this.updateCursor.bind(this);
                        base.append(appendelem);
                    }
                    if ((!node.SubConditions || node.SubConditions.length < 2) && (!node.Variables || node.Variables.length < 2)) {
                        if ((!node.SubConditions || node.SubConditions.length < 1) && (!node.Variables || node.Variables.length < 1)){
                            const placeholder = document.createElement("span");
                            placeholder.classList.add("placeholder");
                            placeholder.innerText = translations["calc-missingvalue"];
                            placeholder.setAttribute("path",  path + "/placeholder:0");
                            placeholder.onclick = this.fillPlaceHolder.bind(this);
                            base.append(placeholder);
                        }
                        const divisionsign = document.createElement("span");
                        divisionsign.innerText = "÷";
                        base.append(divisionsign);
                        const placeholder = document.createElement("span");
                        placeholder.classList.add("placeholder");
                        placeholder.innerText = translations["calc-missingvalue"];
                        placeholder.setAttribute("path",  path + "/placeholder:0");
                        placeholder.onclick = this.fillPlaceHolder.bind(this);
                        base.append(placeholder);
                    }
                    break;
                case "MODULO":
                    const items_modulo = [];
                    for (const i in node.SubConditions) {
                        const child = document.createElement("span");
                        if (node.SubConditions[i].SubConditions && node.SubConditions[i].SubConditions.length > 1) {
                            child.classList.add("modulobracket");
                        }
                        child.classList.add("sub");
                        this.appendElem(node.SubConditions[i], child, path + "/sub:" + i);
                        if (child.childNodes.length && node.SubConditions[i].Operator != "PARAM" && node.SubConditions[i].Operator != "PARSEINT") {
                            const bracketbegin = document.createElement("span");
                            bracketbegin.innerText = "(";
                            bracketbegin.setAttribute("path",  path + "/sub:" + i + ":pre");
                            bracketbegin.onclick = this.updateCursor.bind(this);
                            child.prepend(bracketbegin);
                            const bracketend = document.createElement("span");
                            bracketend.innerText = ")";
                            bracketend.setAttribute("path",  path + "/sub:" + i);
                            bracketend.onclick = this.updateCursor.bind(this);
                            child.append(bracketend);
                        }
                        child.setAttribute("path",  path + "/sub:" + i);
                        child.onclick = this.updateCursor.bind(this);
                        items_modulo.push(child);
                    }
                    for (const i in node.Variables) {
                        const variableelem = document.createElement("span");
                        variableelem.classList.add("const");
                        variableelem.classList.add("modulo");
                        variableelem.setAttribute("path",  path + "/const:" + i);
                        variableelem.onclick = this.updateCursor.bind(this);
                        variableelem.innerText = node.Variables[i];
                        items_modulo.push(variableelem);
                    }
                    if ((!node.SubConditions || node.SubConditions.length < 2) && (!node.Variables || node.Variables.length < 2)) {
                        if ((!node.SubConditions || node.SubConditions.length < 1) && (!node.Variables || node.Variables.length < 1)){
                            const placeholder = document.createElement("span");
                            placeholder.classList.add("placeholder");
                            placeholder.innerText = translations["calc-missingvalue"];
                            placeholder.setAttribute("path",  path + "/placeholder:0");
                            placeholder.onclick = this.fillPlaceHolder.bind(this);
                            items_modulo.push(placeholder);
                        }
                        const placeholder = document.createElement("span");
                        placeholder.classList.add("placeholder");
                        placeholder.innerText = translations["calc-missingvalue"];
                        placeholder.setAttribute("path",  path + "/placeholder:0");
                        placeholder.onclick = this.fillPlaceHolder.bind(this);
                        items_modulo.push(placeholder);
                    }
                    const modulosentense = document.createElement("span");
                    modulosentense.classList.add("modulobracket", "sub");
                    modulosentense.innerHTML = translations["modulo-sentense"].replace("{0}", '<span></span>').replace("{1}", '<span></span>');
                    base.append(modulosentense);
                    const span1 = modulosentense.children[0];
                    const span2 = modulosentense.children[1];
                    span1.replaceWith(items_modulo[0]);
                    const dividedby = document.createElement("span");
                    for(const i in items_modulo.slice(1)) {
                        dividedby.append(items_modulo.slice(1)[i]);
                    }
                    span2.replaceWith(dividedby);
                    break;
                case "PARAM":
                    for (const i in node.Variables) {
                        const param = document.createElement("span");
                        param.classList.add("param");
                        param.classList.add("const");
                        param.innerText = this._getEventName(node.Variables[i]);
                        param.setAttribute("path",  path + "/param:" + i);
                        param.onclick = this.updateCursor.bind(this);
                        base.append(param);
                    }
                    break;
                case "PARSEINT":
                    const items_parseint = [];
                    for (const i in node.SubConditions) {
                        items_parseint.push(this.editor._summarize(node.SubConditions[i]));
                    }
                    for (const i in node.Variables) {
                        items_parseint.push(node.Variables[i]);
                    }
                    const param = document.createElement("span");
                    param.classList.add("parseint");
                    param.innerHTML = translations["translations-value"].replace("{0}", items_parseint.join(translations["valueof-joint"]));
                    param.setAttribute("path",  path);
                    param.onclick = this.updateCursor.bind(this);
                    base.append(param);
                    break;
            }
        }
    }

    /**
     * Appends an item to the calculation formula
     */
    appendItemToFormula(elem) {
        const cursorpath = document.getElementById("calccursorpos").value;
        let formula;
        if (document.getElementById("calcformula").value)
        {
            formula = JSON.parse(document.getElementById("calcformula").value);
            let targetcontainer = formula;
            if (cursorpath.split("/").length>2) {
                for (const i in cursorpath.split("/").slice(0, cursorpath.split("/").length-1)) {
                    const address = cursorpath.split("/")[i];
                    if (!address) {
                        continue;
                    }
                    const type = address.split(":")[0];
                    const index = address.split(":")[1];
                    if (type=="sub" || type == "placeholder") {
                        targetcontainer = targetcontainer.SubConditions[index];
                    } else if (type == "const") {
                        targetcontainer = targetcontainer.Variables[index];
                    }
                }
            }
            const address = cursorpath.split("/")[cursorpath.split("/").length-1];
            const type = address.split(":")[0];
            const index = address.split(":")[1];
            const prepending = address.split(":").length > 2 && address.split(":")[2] == "pre";
            if (cursorpath.length < 2 || type == "placeholder" || !address) {
                if (targetcontainer.SubConditions) {
                    targetcontainer.SubConditions.push(elem);
                } else {
                    targetcontainer.SubConditions = [elem];
                }
                document.getElementById("calccursorpos").value = document.getElementById("calccursorpos").value.replace("placeholder", "sub");
            } else if (type == "sub") {
                if (targetcontainer.SubConditions) {
                    targetcontainer.SubConditions.splice(index + (prepending?0:1), 0, elem);
                } else {
                    targetcontainer.SubConditions = [elem];
                }
            } else if (type == "const" || type == "param") { // even if the cursor is on "variable", cannot splice between variables since the appendance is SubCondition anyway. Append to the last of SubConditions
                if (targetcontainer.SubConditions) {
                    targetcontainer.SubConditions.push(elem);
                } else {
                    targetcontainer.SubConditions = [elem];
                }
            }
        } else {
            formula = elem;
        }
        document.getElementById("calcformula").value = JSON.stringify(formula);
        this.visualizeFormula();
        document.getElementById("calccursorpos").value = document.getElementById("calccursorpos").value.replace("placeholder", "sub");
        this.validate();
    }

    appendWrappedOperatorToFormula(operator) {
        const cursorpath = document.getElementById("calccursorpos").value;
        let cursor = "";
        let formula;
        if (document.getElementById("calcformula").value) {
            formula = JSON.parse(document.getElementById("calcformula").value);
            let targetcontainer = formula;
            if (cursorpath.split("/").length>2) {
                for (const i in cursorpath.split("/").slice(0, cursorpath.split("/").length-1)) {
                    const address = cursorpath.split("/")[i];
                    if (!address) {
                        continue;
                    }
                    const type = address.split(":")[0];
                    const index = address.split(":")[1];
                    if (type=="sub" || type == "placeholder") {
                        targetcontainer = targetcontainer.SubConditions[index];
                    } else if (type == "const") {
                        targetcontainer = targetcontainer.Variables[index];
                    }
                    cursor += type + ":" + index + "/";
                }
            }
            let elem = {"Operator": operator, SubConditions: [], Variables: []};
            if (parseInt(targetcontainer) || typeof targetcontainer == "string") {
                elem.Variables = [targetcontainer];
                cursor += "/const:1";
            } else {
                elem.SubConditions = [structuredClone(targetcontainer)];
                cursor += "/sub:1";
            }
            targetcontainer.Operator = operator;
            targetcontainer.SubConditions = elem.SubConditions;
            targetcontainer.Variables = elem.Variables;
        } else {
            formula = {"Operator": operator, SubConditions: [], Variables: []};
            cursor = "/sub:0";
        }
        document.getElementById("calcformula").value = JSON.stringify(formula);
        this.visualizeFormula();
        document.getElementById("calccursorpos").value = cursor.replace("placeholder", "sub");
        this.validate();
    }

    /**
     * Validates numeric formula
     */
    checkNumValid(formula, isRoot = false) {
        if ((!formula.SubConditions || !formula.SubConditions.length) && (!formula.Variables || !formula.Variables.length)){
            return false;
        }
        if (this.editor.calcoperators.includes(formula.Operator) && (formula.SubConditions ? formula.SubConditions.length : 0 + formula.Variables ? formula.Variables.length : 0) < (isRoot ? 1 : 2)) {
            return false;
        }
        let subcheck = true;
        for (const i in formula.SubConditions) {
            subcheck &&= this.checkNumValid(formula.SubConditions[i]);
        }
        return subcheck;
    }


    /**
     * Fills a placeholder in the calculation formula
     */
    fillPlaceHolder(e) {
        document.getElementById("calccursorpos").value = e.target.getAttribute("path");
        this.openTextInput();
        event.stopPropagation();
    }
}

/**
 * Closes a modal by ID
 */
function closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) {
        modal.style.display = "none";
        if (modal.ondialogclose) {
            modal.ondialogclose();
        }
    }
}

/**
 * Updates test event parameter fields
 */
function updateTestEventParams() {
    console.log('updateTestEventParams called');
    // TODO: Implement dynamic parameter fields based on event type
}

/**
 * Runs a condition test
 */
async function runConditionTest() {
    const eventType = document.getElementById('testEventType').value;
    
    if (!eventType) {
        alert(window._i18nMsg?.['condition.ui.selectEventType'] || 'Please select an event type');
        return;
    }
    
    const data = getConditionData();
    const conditionLogic = parseJSON(data.logic);
    let deviceActionParams;
    try {
        deviceActionParams = deviceActionHandler.getActionParams();
    } catch (error) {
        alert(error.message);
        return;
    }
    
    if (!conditionLogic) {
        alert(window._i18nMsg?.['condition.invalidLogicJSON'] || 'Invalid condition logic JSON');
        return;
    }
    
    if (!window.createTestEventFromMetadata) {
        alert(window._i18nMsg?.['condition.ui.testMetadataUnavailable'] || 'Test event metadata builder not available');
        return;
    }

    let sampleEvent;
    try {
        const customParams = getTestEventParams();
        const platform = conditionToolboxContext.platform || '{{.CurrentChannel.Platform}}';
        sampleEvent = await window.createTestEventFromMetadata(
            platform,
            eventType,
            customParams,
            { watchTargetId: '{{.CurrentChannel.ID}}' }
        );
    } catch (error) {
        alert((window._i18nMsg?.['condition.ui.testMetadataLoadFailed'] || 'Failed to load event metadata:') + ' ' + error.message);
        return;
    }
    
    const testRequest = {
        condition_logic: conditionLogic,
        test_event: sampleEvent,
        ...deviceActionParams,
        trigger_real_device: document.getElementById('testTriggerRealDevice').checked
    };
    
    // Show loading state
    const resultsContainer = document.getElementById('testResultsContainer');
    const resultsContent = document.getElementById('testResultsContent');
    if (!resultsContainer || !resultsContent) {
        alert(window._i18nMsg?.['condition.ui.testResultsUnavailable'] || 'Test results container not found');
        return;
    }

    resultsContent.innerHTML = '<div style="text-align: center;"><p>' + (window._i18nMsg?.['condition.testing'] || 'Testing...') + '</p></div>';
    resultsContainer.style.display = 'block';
    
    // Triggering a real device waits on the brand's service, which can be
    // slow, so show the page-level waiting overlay for it.
    const busyOverlay = testRequest.trigger_real_device ? window.TauchoBusy : null;
    busyOverlay?.show({ key: 'loading.test' });

    // Call the test endpoint
    fetch('/api/conditions/test-draft', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        credentials: 'include',
        body: JSON.stringify(testRequest)
    })
    .then(response => {
        if (!response.ok) {
            throw new Error((window._i18nMsg?.['condition.ui.testFailed'] || 'Test failed:') + ' ' + response.status);
        }
        return response.json();
    })
    .then(result => {
        // Display results
        let resultHTML = '<pre style="max-height: 300px; overflow-y: auto; background: #fff; padding: 0.5rem; border-radius: 3px; font-size: 0.85rem;">' + JSON.stringify(result, null, 2) + '</pre>';
        resultHTML += '<div style="margin-top: 1rem; padding: 1rem; background: #fff; border-left: 4px solid ' + (result.matched ? '#28a745' : '#dc3545') + ';">';
        resultHTML += '<strong>' + (window._i18nMsg?.['condition.matched'] || 'Matched') + ':</strong> <span style="color:' + (result.matched ? 'green' : 'red') + ';">' + (result.matched ? '✓ ' + (window._i18nMsg?.['condition.ui.yes'] || 'Yes') : '✗ ' + (window._i18nMsg?.['condition.ui.no'] || 'No')) + '</span><br>';
        if (result.matched) {
            resultHTML += '<strong>' + (window._i18nMsg?.['condition.wouldTrigger'] || 'Would trigger') + ':</strong> <span style="color:' + (result.would_trigger ? 'green' : 'red') + ';">' + (result.would_trigger ? '✓ ' + (window._i18nMsg?.['condition.ui.yes'] || 'Yes') : '✗ ' + (window._i18nMsg?.['condition.ui.no'] || 'No')) + '</span><br>';
            if (result.computed_values && result.computed_values.length > 0) {
                resultHTML += '<strong>' + (window._i18nMsg?.['condition.details'] || 'Details') + ':</strong> <code>' + result.computed_values.join(', ') + '</code><br>';
            }
        }
        if (result.execution_error) {
            resultHTML += '<br><strong style="color:red;">' + (window._i18nMsg?.['condition.errors'] || 'Errors') + ':</strong> ' + result.execution_error + '<br>';
        }
        if (result.execution_result) {
            resultHTML += '<br><strong style="color:green;">' + (window._i18nMsg?.['condition.success'] || 'Success') + ':</strong> ' + result.execution_result + '<br>';
        }
        resultHTML += '</div>';
        
        resultsContent.innerHTML = resultHTML;
    })
    .catch(error => {
        console.error('Test error:', error);
        resultsContent.innerHTML = '<div style="color:red; padding: 1rem; background: #f8d7da; border-radius: 3px;"><strong>' + (window._i18nMsg?.['condition.error'] || 'Error') + ':</strong> ' + error.message + '</div>';
    })
    .finally(() => busyOverlay?.hide());
}

/**
 * Opens the Regex Tester modal
 */
function openRegexTester() {
    const modal = document.getElementById('regexTesterModal');
    if (modal) {
        modal.style.display = 'block';
        document.getElementById('regexPattern').focus();
    }
}
window.openRegexTester = openRegexTester;

/**
 * Tests a regex pattern against test string
 */
function testRegexPattern() {
    const pattern = document.getElementById('regexPattern').value.trim();
    const testString = document.getElementById('regexTestString').value;
    const resultDiv = document.getElementById('regexResult');
    
    if (!pattern) {
        resultDiv.textContent = window._i18nMsg?.['condition.ui.regexPatternRequired'] || 'Please enter a regex pattern';
        resultDiv.style.color = '#d32f2f';
        return;
    }
    
    try {
        const regex = new RegExp(pattern);
        const matches = testString.match(regex);
        
        if (matches) {
            resultDiv.textContent = `✓ ${window._i18nMsg?.['condition.ui.regexMatchFound'] || 'Match found!'}\n\n${window._i18nMsg?.['condition.ui.regexMatchedText'] || 'Matched text'}: "${matches[0]}"${matches.length > 1 ? `\n\n${window._i18nMsg?.['condition.ui.regexCaptureGroups'] || 'Capture groups'}: ${matches.slice(1).map((m, i) => `[${i + 1}] "${m}"`).join(', ')}` : ''}`;
            resultDiv.style.color = '#2e7d32';
        } else {
            resultDiv.textContent = `✗ ${window._i18nMsg?.['condition.noMatch'] || 'No match found'}`;
            resultDiv.style.color = '#d32f2f';
        }
    } catch (err) {
        resultDiv.textContent = `✗ ${window._i18nMsg?.['condition.ui.regexInvalidPattern'] || 'Invalid regex pattern'}:\n${err.message}`;
        resultDiv.style.color = '#d32f2f';
    }
}
window.testRegexPattern = testRegexPattern;

/**
 * Opens the Condition Snippets/Examples modal
 */
function openConditionExamples() {
    const modal = document.getElementById('conditionSnippetsModal');
    if (modal) {
        modal.style.display = 'block';
    }
}
window.openConditionExamples = openConditionExamples;

/**
 * Copies text to clipboard and shows feedback
 */
function copyToClipboard(text, element) {
    navigator.clipboard.writeText(text).then(() => {
        const originalText = element.textContent;
        const originalBg = element.style.backgroundColor;
        element.style.backgroundColor = '#4caf50';
        element.style.color = 'white';
        element.textContent = `✓ ${window._i18nMsg?.['condition.ui.copied'] || 'Copied!'}`;
        
        setTimeout(() => {
            element.textContent = originalText;
            element.style.backgroundColor = originalBg;
            element.style.color = '';
        }, 1500);
    }).catch(err => {
        console.error('Failed to copy:', err);
        alert(window._i18nMsg?.['condition.copyClipboardFailed'] || 'Could not copy to clipboard');
    });
}
window.copyToClipboard = copyToClipboard;

/**
 * Opens the Operator Reference modal
 */
function openOperatorReference() {
    const modal = document.getElementById('operatorRefModal');
    if (modal) {
        modal.style.display = 'block';
    }
}
window.openOperatorReference = openOperatorReference;
