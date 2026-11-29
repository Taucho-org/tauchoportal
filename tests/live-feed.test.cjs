const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');

global.window = { _i18nMsg: {
    'liveFeed.triggered': '⚡ {name}: device triggered',
    'liveFeed.failed': '⚠️ {name}: device call failed',
    'liveFeed.noMatch': 'No condition matched',
    'liveFeed.checking': 'Checking conditions…',
    'liveFeed.waiting': 'waiting',
    'liveFeed.offline': 'offline',
    'liveFeed.ended': 'ended',
    'liveFeed.noStream': 'nostream',
    'liveFeed.unsupported': 'unsupported',
} };
const feed = require(path.join(__dirname, '..', 'public', 'js', 'live-feed.js'));

test('eventText combines amount and message', () => {
    assert.equal(feed.eventText({ message: 'hi' }), 'hi');
    assert.equal(feed.eventText({ amount_display: '¥500', message: 'gg' }), '¥500 · gg');
    assert.equal(feed.eventText({ amount_value: 100, amount_currency: 'bits' }), '100 bits');
    assert.equal(feed.eventText({}), '');
});

test('outcomeLines shows triggered and failed results', () => {
    const lines = feed.outcomeLines({ id: 'e1' }, [
        { live_event_id: 'e1', status: 'triggered', condition_name: 'Big gift' },
        { live_event_id: 'e1', status: 'failed', condition_name: 'Lamp', error: 'timeout' },
    ], Date.now());
    assert.deepEqual(lines.map(l => l.kind), ['triggered', 'failed']);
    assert.equal(lines[0].text, '⚡ Big gift: device triggered');
    assert.equal(lines[1].detail, 'timeout');
});

test('outcomeLines waits before saying nothing matched', () => {
    const now = Date.parse('2026-11-29T05:00:20Z');
    assert.equal(feed.outcomeLines({ received_at: '2026-11-29T05:00:15Z' }, [], now)[0].kind, 'checking');
    assert.equal(feed.outcomeLines({ received_at: '2026-11-29T04:59:00Z' }, undefined, now)[0].kind, 'nomatch');
});

test('resultsByEvent groups by live_event_id', () => {
    const m = feed.resultsByEvent([{ live_event_id: 'a' }, { live_event_id: 'a' }, { live_event_id: 'b' }, null]);
    assert.equal(m.get('a').length, 2);
    assert.equal(m.get('b').length, 1);
});

test('statusText covers each stream state', () => {
    assert.equal(feed.statusText({ stream: null }, 'twitch').text, 'nostream');
    assert.equal(feed.statusText({ stream: { status: 'live' }, events: [] }, 'twitch').text, 'waiting');
    assert.equal(feed.statusText({ stream: { status: 'live' }, events: [{}] }, 'twitch').kind, 'live');
    assert.equal(feed.statusText({ stream: { status: 'ended' }, events: [{}] }, 'twitch').text, 'ended');
    assert.equal(feed.statusText({ stream: { status: 'ended' }, events: [] }, 'twitch').text, 'offline');
    assert.equal(feed.statusText(null, 'tiktok').text, 'unsupported');
});
