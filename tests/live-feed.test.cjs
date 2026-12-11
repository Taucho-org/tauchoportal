const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');

global.window = { _i18nMsg: {
    'liveFeed.triggered': '{name}: device triggered',
    'liveFeed.failed': '{name}: device call failed',
    'liveFeed.noMatch': 'No condition matched',
    'liveFeed.checking': 'Checking conditions…',
    'liveFeed.waiting': 'waiting',
    'liveFeed.noLiveEvents': 'nolive',
    'liveFeed.accessDenied': 'denied',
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
    assert.equal(lines[0].text, 'Big gift: device triggered');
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
    assert.equal(feed.statusText(null, 'facebook').text, 'unsupported');
    assert.notEqual(feed.statusText(null, 'instagram').text, 'unsupported');
    assert.equal(feed.statusText({ stream: { status: 'live', no_live_events: true }, events: [] }, 'youtube').text, 'nolive');
    assert.equal(feed.statusText({ stream: { status: 'live', no_live_events: true, no_live_events_reason: 'access_denied' }, events: [] }, 'youtube').text, 'denied');
    assert.equal(feed.statusText({ stream: { status: 'live', no_live_events: true }, events: [{}] }, 'youtube').kind, 'live');
});

test('feedUrl adds since only when there is a cursor', () => {
    assert.equal(feed.feedUrl('w 1', null), '/api/live-feed?watch_id=w%201');
    assert.equal(feed.feedUrl('w1', '2026-11-29T06:00:00.5Z'), '/api/live-feed?watch_id=w1&since=2026-11-29T06%3A00%3A00.5Z');
});

test('mergeResults keeps earlier results and skips duplicates', () => {
    const known = new Map();
    let changed = feed.mergeResults(known, [{ id: 'r1', live_event_id: 'e1' }]);
    assert.deepEqual([...changed], ['e1']);
    // A later poll returns only the new result, plus an overlapping old one.
    changed = feed.mergeResults(known, [{ id: 'r1', live_event_id: 'e1' }, { id: 'r2', live_event_id: 'e1' }, { id: 'r3', live_event_id: 'e2' }]);
    assert.deepEqual([...changed].sort(), ['e1', 'e2']);
    assert.deepEqual(known.get('e1').map(r => r.id), ['r1', 'r2']);
    assert.equal(feed.mergeResults(known, []).size, 0);
});

test('statusText uses the rows on screen when an incremental poll has no events', () => {
    const feedLive = { stream: { status: 'live' }, events: [] };
    assert.equal(feed.statusText(feedLive, 'niconico').text, 'waiting');
    assert.equal(feed.statusText(feedLive, 'niconico', true).text, '');
    assert.equal(feed.statusText({ stream: { status: 'ended' }, events: [] }, 'niconico', true).text, 'ended');
});
