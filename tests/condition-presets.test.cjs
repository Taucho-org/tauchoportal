const assert = require('node:assert/strict');
const { test } = require('node:test');
const presets = require('../public/js/condition-presets.js');

const superchat = {
    label: 'When a Super Chat of {amount} {currency} or more arrives',
    inputs: [
        { name: 'amount', type: 'number', default: '10', min: 0 },
        { name: 'currency', type: 'currency', default: 'USD', options: ['USD', 'JPY'] },
    ],
    condition_json: {
        Operator: 'GREATER_OR_EQUAL',
        SubConditions: [{ Operator: 'PARSEINT', SubConditions: [{ Operator: 'PARAM', Variables: ['amount_value'] }] }],
        Variables: ['{amount}', '{currency}'],
    },
};

test('fillPresetLogic replaces placeholders without touching the preset', () => {
    const filled = presets.fillPresetLogic(superchat.condition_json, { amount: '1000', currency: 'JPY' });
    assert.deepEqual(filled.Variables, ['1000', 'JPY']);
    assert.deepEqual(filled.SubConditions[0].SubConditions[0].Variables, ['amount_value']);
    assert.deepEqual(superchat.condition_json.Variables, ['{amount}', '{currency}']);
});

test('fillPresetLogic keeps unknown placeholders and inserts text literally', () => {
    const filled = presets.fillPresetLogic({ Operator: 'INCLUDES', Variables: ['{text}', '{other}'] }, { text: '$& "quoted" {x}' });
    assert.deepEqual(filled.Variables, ['$& "quoted" {x}', '{other}']);
});

test('hasLogic is false for "every event" presets', () => {
    assert.equal(presets.hasLogic({}), false);
    assert.equal(presets.hasLogic(null), false);
    assert.equal(presets.hasLogic(superchat.condition_json), true);
});

test('splitLabel yields text and input slots in order', () => {
    assert.deepEqual(presets.splitLabel('コメントに「{text}」が含まれたとき'), [
        { text: 'コメントに「' }, { input: 'text' }, { text: '」が含まれたとき' },
    ]);
    assert.deepEqual(presets.splitLabel('On every comment'), [{ text: 'On every comment' }]);
});

test('presetName fills values and leaves empty blanks visible', () => {
    assert.equal(presets.presetName(superchat.label, { amount: '5', currency: 'USD' }), 'When a Super Chat of 5 USD or more arrives');
    assert.equal(presets.presetName(superchat.label, { amount: '', currency: 'USD' }), 'When a Super Chat of {amount} USD or more arrives');
});

test('invalidInput rejects empty, non-numeric, negative and unknown currency', () => {
    assert.equal(presets.invalidInput(superchat.inputs, { amount: '10', currency: 'USD' }), null);
    assert.equal(presets.invalidInput(superchat.inputs, { amount: '', currency: 'USD' }), 'amount');
    assert.equal(presets.invalidInput(superchat.inputs, { amount: 'ten', currency: 'USD' }), 'amount');
    assert.equal(presets.invalidInput(superchat.inputs, { amount: '-1', currency: 'USD' }), 'amount');
    assert.equal(presets.invalidInput(superchat.inputs, { amount: '10', currency: 'XXX' }), 'currency');
    assert.equal(presets.invalidInput([{ name: 'text', type: 'text' }], { text: '  ' }), 'text');
});
