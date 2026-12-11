// Shared helpers for a device action template's parameters (parameter_constraints,
// ui_fields, parameter_defaults). Used by the device Test modal (devices.js) and the
// condition editor (condition.js) so both show the same options for an action.
(function (global) {
    'use strict';

    function uiField(template, name) {
        return (template?.ui_fields || []).find(field => (field?.key || field?.name) === name) || null;
    }

    function constraint(template, name) {
        const value = template?.parameter_constraints?.[name];
        return value && typeof value === 'object' ? value : null;
    }

    // The parameters a person sets for the action. A template lists its device
    // placeholders (device_id, model_id, request_id...) in device_identify_parameters;
    // some also list action inputs there (Govee rgb). A parameter with a constraint
    // or a UI field is always an action input.
    function actionParameterNames(template) {
        if (!template) return [];
        const identify = new Set(template.device_identify_parameters || []);
        const names = [
            ...Object.keys(template.parameter_constraints || {}),
            ...(template.ui_fields || []).map(field => field?.key || field?.name).filter(Boolean),
            ...(template.optional_parameters || [])
        ];
        return [...new Set(names)].filter(name =>
            !identify.has(name) || constraint(template, name) || uiField(template, name)
        );
    }

    function isOptional(template, name) {
        return (template?.optional_parameters || []).includes(name);
    }

    function fieldLabel(template, name) {
        const field = uiField(template, name);
        return field?.label || field?.name || name;
    }

    function fieldType(template, name) {
        return String(uiField(template, name)?.type || constraint(template, name)?.type || 'text').toLowerCase();
    }

    function selectOptions(field) {
        return (field?.options || []).map(option => {
            if (option && typeof option === 'object' && !Array.isArray(option)) {
                const value = option.value ?? option.id ?? option.key ?? '';
                return { value, label: option.label ?? option.name ?? value };
            }
            return { value: option, label: option };
        });
    }

    function formatColorPickerValue(value) {
        if (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)) {
            return value.toLowerCase();
        }
        const numericValue = Number(value);
        if (!Number.isFinite(numericValue)) return '#000000';
        const packedValue = Math.max(0, Math.min(0xffffff, Math.trunc(numericValue)));
        return `#${packedValue.toString(16).padStart(6, '0')}`;
    }

    function defaultValue(template, name) {
        return template?.parameter_defaults?.[name] ?? constraint(template, name)?.default;
    }

    function unitOf(template, name) {
        return uiField(template, name)?.unit || constraint(template, name)?.unit || '';
    }

    // Builds the control for one parameter. Returns { control, input }: control is
    // what to append (a range gets a value readout beside it), input is the element
    // to read with readValue.
    function createInput(template, name, initialValue, doc) {
        const d = doc || global.document;
        const field = uiField(template, name);
        const rule = constraint(template, name);
        const type = fieldType(template, name);
        const isSelect = type === 'select' || Array.isArray(field?.options);
        const isToggle = type === 'toggle' || type === 'checkbox' || type === 'boolean';
        const isSlider = type === 'slider' || type === 'range';
        const isColor = type === 'color';
        const isNumeric = isSlider || ['integer', 'number', 'float'].includes(type);
        const value = initialValue === undefined ? defaultValue(template, name) : initialValue;

        const input = d.createElement(isSelect ? 'select' : 'input');
        if (isSelect) {
            const options = selectOptions(field);
            options.forEach(({ value: optionValue, label }) => {
                const option = d.createElement('option');
                option.value = String(optionValue ?? '');
                option.textContent = String(label ?? '');
                option.dataset.valueType = typeof optionValue;
                input.appendChild(option);
            });
            if (value != null && value !== '') {
                const selected = options.find(option =>
                    String(option.value) === String(value) || String(option.label) === String(value));
                if (selected) input.value = String(selected.value);
            }
        } else if (isToggle) {
            input.type = 'checkbox';
            input.checked = value === true || value === 1 ||
                ['true', '1', 'on'].includes(String(value).toLowerCase());
        } else if (isColor) {
            input.type = 'color';
            input.value = formatColorPickerValue(value ?? '#ffffff');
        } else {
            input.type = isSlider ? 'range' : isNumeric ? 'number' : 'text';
            const min = field?.min ?? rule?.min;
            const max = field?.max ?? rule?.max;
            if (min != null) input.min = String(min);
            if (max != null) input.max = String(max);
            if (isNumeric) {
                const step = field?.step ?? rule?.step;
                input.step = step != null ? String(step) : (String(rule?.type || type) === 'integer' ? '1' : 'any');
            }
            if (value != null && value !== '') {
                input.value = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
            } else if (isSlider && min != null && max != null) {
                // A range always has a value; start mid-way like the browser does.
                input.value = String(Math.round((Number(min) + Number(max)) / 2));
            }
            if (!isSlider && field?.placeholder) input.placeholder = field.placeholder;
        }
        input.dataset.parameter = name;

        if (!isSlider) return { control: input, input };
        const control = d.createElement('div');
        control.className = 'param-range-control';
        const output = d.createElement('output');
        output.className = 'param-range-value';
        const unit = unitOf(template, name);
        const refresh = () => { output.textContent = `${input.value}${unit ? ` ${unit}` : ''}`; };
        input.addEventListener('input', refresh);
        refresh();
        control.appendChild(input);
        control.appendChild(output);
        return { control, input };
    }

    function parseLooseValue(value) {
        try {
            return JSON.parse(value);
        } catch {
            return value;
        }
    }

    // Reads a control built by createInput (or the condition editor) as the type
    // the template declares: numbers as numbers, rgb24 colors as one integer.
    function readValue(template, name, input) {
        const field = uiField(template, name);
        const rule = constraint(template, name);
        const type = String(field?.type || rule?.type || '').toLowerCase();

        if (input.type === 'checkbox' || type === 'toggle') return input.checked;
        if (input.tagName === 'SELECT') {
            const option = input.selectedOptions[0];
            if (!option || input.value === '') return '';
            const ruleType = String(rule?.type || '').toLowerCase();
            const valueType = ['integer', 'number', 'float', 'boolean'].includes(ruleType)
                ? ruleType
                : String(option.dataset.valueType || '').toLowerCase();
            if (['integer', 'number', 'float'].includes(valueType)) return Number(input.value);
            if (valueType === 'boolean') return input.value === 'true';
            return input.value;
        }
        if (input.type === 'color') {
            const format = String(field?.format || rule?.format || '').toLowerCase();
            return format === 'rgb24' || String(rule?.type || '').toLowerCase() === 'integer'
                ? Number.parseInt(input.value.slice(1), 16)
                : input.value;
        }
        if (input.type === 'number' || input.type === 'range') {
            if (input.value === '') return '';
            const number = input.valueAsNumber;
            return String(rule?.type || '').toLowerCase() === 'integer' ? Math.trunc(number) : number;
        }
        if (field?.type === 'text') return input.value;
        return parseLooseValue(input.value);
    }

    global.TauchoTemplateParams = {
        actionParameterNames,
        isOptional,
        uiField,
        constraint,
        fieldLabel,
        fieldType,
        selectOptions,
        formatColorPickerValue,
        defaultValue,
        unitOf,
        createInput,
        readValue
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = global.TauchoTemplateParams;
})(typeof window !== 'undefined' ? window : globalThis);
