// Simple condition presets ("When a comment contains {text}") for the Add
// Condition popup. Presets come from the API (GET /condition-presets/
// {platform}/{event}?lang=); "{name}" in a preset's label and rule marks
// where the user's input goes.
(function (root) {
    'use strict';

    const PLACEHOLDER = /\{([a-z_]+)\}/g;

    // Replace {name} in every string of a rule (deep copy; the preset is untouched).
    function fillPresetLogic(conditionJson, values) {
        const fill = (value) => {
            if (typeof value === 'string') {
                return value.replace(PLACEHOLDER, (match, name) => Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : match);
            }
            if (Array.isArray(value)) return value.map(fill);
            if (value && typeof value === 'object') {
                const out = {};
                Object.keys(value).forEach((key) => { out[key] = fill(value[key]); });
                return out;
            }
            return value;
        };
        return fill(conditionJson || {});
    }

    // True when the rule does something (an empty rule matches every event).
    function hasLogic(conditionJson) {
        return !!(conditionJson && (conditionJson.Operator || conditionJson.operator));
    }

    // Split a label into text parts and {name} input slots.
    function splitLabel(label) {
        const parts = [];
        let last = 0;
        String(label || '').replace(PLACEHOLDER, (match, name, offset) => {
            if (offset > last) parts.push({ text: label.slice(last, offset) });
            parts.push({ input: name });
            last = offset + match.length;
            return match;
        });
        if (last < String(label || '').length) parts.push({ text: label.slice(last) });
        return parts;
    }

    // Label with the values filled in, used as the condition's name.
    function presetName(label, values) {
        return String(label || '').replace(PLACEHOLDER, (match, name) => (values[name] !== undefined && values[name] !== '') ? values[name] : match).trim();
    }

    // Returns the name of the first input whose value is missing or invalid.
    function invalidInput(inputs, values) {
        for (const input of inputs || []) {
            const value = String(values[input.name] ?? '').trim();
            if (!value) return input.name;
            if (input.type === 'number') {
                const number = Number(value);
                if (!Number.isFinite(number)) return input.name;
                if (typeof input.min === 'number' && number < input.min) return input.name;
            }
            if (input.type === 'currency' && Array.isArray(input.options) && input.options.length && !input.options.includes(value)) {
                return input.name;
            }
        }
        return null;
    }

    root.ConditionPresets = { fillPresetLogic, hasLogic, splitLabel, presetName, invalidInput };
    if (typeof module !== 'undefined' && module.exports) module.exports = root.ConditionPresets;
})(typeof window !== 'undefined' ? window : globalThis);
