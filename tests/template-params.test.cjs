const assert = require('node:assert/strict');
const { test } = require('node:test');
const P = require('../public/js/template-params.js');

// Govee "Set RGB Color" as stored in device_brand_templates: rgb is listed with the
// device placeholders but has a constraint and a UI field, so it is an action input.
const goveeColor = {
    device_identify_parameters: ['request_id', 'model_id', 'device_id', 'rgb'],
    optional_parameters: [],
    parameter_constraints: { rgb: { max: 16777215, min: 0, type: 'integer', format: 'rgb24' } },
    ui_fields: [{ name: 'rgb', type: 'color', label: 'Color', format: 'rgb24', min: 0, max: 16777215 }]
};

test('action parameters keep constrained inputs and drop device placeholders', () => {
    assert.deepEqual(P.actionParameterNames(goveeColor), ['rgb']);
    assert.deepEqual(P.actionParameterNames({
        device_identify_parameters: ['device_id'],
        parameter_constraints: { brightness: { type: 'integer', min: 1, max: 100 } },
        optional_parameters: ['duration']
    }), ['brightness', 'duration']);
    assert.deepEqual(P.actionParameterNames({ device_identify_parameters: ['device_id'] }), []);
});

test('labels come from the UI field label', () => {
    assert.equal(P.fieldLabel(goveeColor, 'rgb'), 'Color');
    assert.equal(P.fieldLabel({}, 'brightness'), 'brightness');
});

test('rgb24 color reads back as one packed integer', () => {
    const input = { type: 'color', value: '#ff8000', tagName: 'INPUT' };
    assert.equal(P.readValue(goveeColor, 'rgb', input), 0xff8000);
    assert.equal(P.formatColorPickerValue(0xff8000), '#ff8000');
    assert.equal(P.formatColorPickerValue('#ABCDEF'), '#abcdef');
});

test('integer sliders read back as integers', () => {
    const template = { parameter_constraints: { temperature_kelvin: { type: 'integer', min: 2000, max: 9000 } },
        ui_fields: [{ name: 'temperature_kelvin', type: 'slider', min: 2000, max: 9000 }] };
    const input = { type: 'range', value: '4000', valueAsNumber: 4000, tagName: 'INPUT' };
    assert.equal(P.readValue(template, 'temperature_kelvin', input), 4000);
});

// After docs/color_picker_templates.sql (tauchoapis): every color action has one
// "color" parameter; the API turns "#RRGGBB" into R/G/B, hue/saturation or hex.
test('color templates show one picker and send #RRGGBB', () => {
    for (const format of ['hex', 'rgb', 'hsv']) {
        const template = {
            device_identify_parameters: ['device_id'],
            parameter_constraints: { color: { type: 'color', format } },
            ui_fields: [{ name: 'color', type: 'color', label: 'Color' }]
        };
        assert.deepEqual(P.actionParameterNames(template), ['color']);
        assert.equal(P.fieldType(template, 'color'), 'color');
        const input = { type: 'color', value: '#0000ff', tagName: 'INPUT' };
        assert.equal(P.readValue(template, 'color', input), '#0000ff');
    }
});
