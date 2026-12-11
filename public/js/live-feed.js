// Live activity feed on the channel detail page.
//
// Polls GET /api/live-feed?watch_id=<id> and shows the latest events of the
// channel's current stream, with the conditions each one matched and whether
// the device call worked. Polls every 5 s while live, every 30 s otherwise,
// and pauses while the tab is hidden. The first request loads the latest
// events; later ones pass the server's cursor as ?since= so only new events
// and results come back.
(function () {
    'use strict';

    const LIVE_INTERVAL_MS = 5000;
    const IDLE_INTERVAL_MS = 30000;
    const MAX_BACKOFF_MS = 60000;
    const MAX_ROWS = 100;
    // A matched condition is recorded after its device call returns, so give
    // recent events a moment before saying nothing matched.
    const CHECKING_WINDOW_MS = 15000;
    // Platforms whose listener can't read live events yet. Instagram reads
    // comments on the owner's own live (tauchoapis#121).
    const UNSUPPORTED_PLATFORMS = new Set(['facebook', 'x', 'twitter']);

    function msg(key, fallback) {
        const all = (typeof window !== 'undefined' && window._i18nMsg) || {};
        return all['liveFeed.' + key] || fallback || key;
    }

    function eventLabel(type, platform) {
        if (typeof window !== 'undefined' && typeof window.getEventLabel === 'function') {
            return window.getEventLabel(type, platform);
        }
        return type;
    }

    // Text shown for an event's content: the message, an amount, or both.
    function eventText(ev) {
        const parts = [];
        const amount = ev.amount_display || (ev.amount_value ? `${ev.amount_value}${ev.amount_currency ? ' ' + ev.amount_currency : ''}` : '');
        if (amount) parts.push(amount);
        if (ev.message) parts.push(ev.message);
        return parts.join(' · ');
    }

    // Group results by the event they belong to.
    function resultsByEvent(results) {
        const map = new Map();
        for (const r of results || []) {
            if (!r || !r.live_event_id) continue;
            if (!map.has(r.live_event_id)) map.set(r.live_event_id, []);
            map.get(r.live_event_id).push(r);
        }
        return map;
    }

    // Add newly fetched results to the ones already known, keyed by event id
    // and de-duplicated by result id. Returns the ids of events that changed.
    function mergeResults(known, results) {
        const changed = new Set();
        for (const [eventId, list] of resultsByEvent(results)) {
            const prev = known.get(eventId) || [];
            const ids = new Set(prev.map(r => r.id));
            const added = list.filter(r => !r.id || !ids.has(r.id));
            if (!added.length) continue;
            known.set(eventId, prev.concat(added));
            changed.add(eventId);
        }
        return changed;
    }

    // URL of the next poll: the latest events first, then only what is new.
    function feedUrl(watchId, cursor) {
        let url = '/api/live-feed?watch_id=' + encodeURIComponent(watchId);
        if (cursor) url += '&since=' + encodeURIComponent(cursor);
        return url;
    }

    // Icon (icons.css name) shown before an outcome line, by kind.
    const OUTCOME_ICONS = { triggered: 'zap', failed: 'triangle-alert' };

    // Lines describing what happened for one event. Each line is
    // { kind: 'triggered'|'failed'|'checking'|'nomatch', text, detail? }.
    function outcomeLines(ev, results, now) {
        if (results && results.length) {
            return results.map(r => {
                const failed = r.status === 'failed';
                const text = msg(failed ? 'failed' : 'triggered').replace('{name}', r.condition_name || r.condition_id || '');
                return { kind: failed ? 'failed' : 'triggered', text, detail: failed ? (r.error || '') : '' };
            });
        }
        const received = Date.parse(ev.received_at || ev.created_at || '');
        if (!Number.isNaN(received) && now - received < CHECKING_WINDOW_MS) {
            return [{ kind: 'checking', text: msg('checking') }];
        }
        return [{ kind: 'nomatch', text: msg('noMatch') }];
    }

    // Status line above the list.
    // hasEvents says whether the panel shows any rows; it defaults to whether
    // this response had events.
    function statusText(feed, platform, hasEvents) {
        if (UNSUPPORTED_PLATFORMS.has(platform)) return { kind: 'warn', text: msg('unsupported') };
        const stream = feed && feed.stream;
        if (!stream) return { kind: 'idle', text: msg('noStream') };
        if (hasEvents === undefined) hasEvents = !!(feed.events && feed.events.length > 0);
        if (stream.status === 'live') {
            if (hasEvents) return { kind: 'live', text: '' };
            // The stream is live but has nothing to listen to (e.g. YouTube chat off).
            if (stream.no_live_events) {
                return { kind: 'warn', text: msg(stream.no_live_events_reason === 'access_denied' ? 'accessDenied' : 'noLiveEvents') };
            }
            return { kind: 'live', text: msg('waiting') };
        }
        return hasEvents ? { kind: 'idle', text: msg('ended') } : { kind: 'idle', text: msg('offline') };
    }

    function formatTime(iso) {
        const d = new Date(iso);
        return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString();
    }

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text; // never innerHTML: chat text is untrusted
        return node;
    }

    function buildRow(ev, platform) {
        const li = el('li', 'live-feed-item');
        li.dataset.eventId = ev.id;
        const head = el('div', 'live-feed-item-head');
        head.appendChild(el('span', 'live-feed-time', formatTime(ev.received_at)));
        head.appendChild(el('span', 'live-feed-type', eventLabel(ev.event_type, platform)));
        head.appendChild(el('span', 'live-feed-sender', ev.sender_name || msg('anonymous')));
        li.appendChild(head);
        const text = eventText(ev);
        if (text) li.appendChild(el('div', 'live-feed-text', text));
        li.appendChild(el('div', 'live-feed-outcomes'));
        return li;
    }

    function renderOutcomes(li, lines) {
        const box = li.querySelector('.live-feed-outcomes');
        if (!box) return;
        const key = JSON.stringify(lines);
        if (box.dataset.key === key) return;
        box.dataset.key = key;
        box.replaceChildren();
        for (const line of lines) {
            const icon = OUTCOME_ICONS[line.kind];
            const row = el('div', 'live-feed-outcome ' + line.kind + (icon ? ' ti-' + icon : ''), line.text);
            if (line.detail) row.appendChild(el('span', 'live-feed-outcome-detail', ' ' + line.detail));
            box.appendChild(row);
        }
    }

    function createFeed(root) {
        const watchId = root.dataset.watchId;
        const platform = root.dataset.platform || '';
        const list = root.querySelector('#liveFeedList');
        const status = root.querySelector('#liveFeedStatus');
        const dot = root.querySelector('#liveFeedDot');
        const rows = new Map(); // event id -> { li, ev }
        const results = new Map(); // event id -> results seen so far
        let streamId = null;
        let cursor = null; // from the last response; sent back as ?since=
        let timer = null;
        let delay = LIVE_INTERVAL_MS;
        let failures = 0;

        function setStatus(s) {
            status.textContent = s.text;
            status.className = 'live-feed-status ' + s.kind;
            status.hidden = !s.text;
            if (dot) dot.hidden = s.kind !== 'live';
        }

        function apply(feed) {
            const sid = feed.stream ? feed.stream.id : null;
            if (sid !== streamId) { // a new stream started: clear the old one's rows
                // An incremental response only has the new stream's newest
                // rows, so load it in full on the next poll.
                const partial = streamId !== null && cursor !== null;
                streamId = sid;
                rows.clear();
                results.clear();
                list.replaceChildren();
                cursor = partial ? null : (feed.cursor || null);
            } else {
                cursor = feed.cursor || null;
            }
            // Events come newest first; insert oldest first so the newest ends on top.
            const fresh = (feed.events || []).filter(ev => ev && ev.id && !rows.has(ev.id)).reverse();
            for (const ev of fresh) {
                const li = buildRow(ev, platform);
                rows.set(ev.id, { li, ev });
                list.insertBefore(li, list.firstChild);
            }
            while (rows.size > MAX_ROWS && list.lastChild) {
                rows.delete(list.lastChild.dataset.eventId);
                results.delete(list.lastChild.dataset.eventId);
                list.removeChild(list.lastChild);
            }
            mergeResults(results, feed.results);
            const now = Date.now();
            for (const { li, ev } of rows.values()) {
                renderOutcomes(li, outcomeLines(ev, results.get(ev.id), now));
            }
            setStatus(statusText(feed, platform, rows.size > 0));
            return feed.stream && feed.stream.status === 'live';
        }

        async function poll() {
            timer = null;
            if (document.hidden) return; // resumed by visibilitychange
            try {
                const res = await fetch(feedUrl(watchId, cursor), { credentials: 'include' });
                if (!res.ok) throw new Error('HTTP ' + res.status);
                const live = apply(await res.json());
                failures = 0;
                delay = live ? LIVE_INTERVAL_MS : IDLE_INTERVAL_MS;
            } catch (err) {
                failures++;
                delay = Math.min(LIVE_INTERVAL_MS * Math.pow(2, failures), MAX_BACKOFF_MS);
                setStatus({ kind: 'warn', text: msg('error') });
            }
            schedule();
        }

        function schedule() {
            if (timer || document.hidden) return;
            timer = setTimeout(poll, delay);
        }

        document.addEventListener('visibilitychange', () => {
            if (!document.hidden && !timer) poll();
        });

        if (UNSUPPORTED_PLATFORMS.has(platform)) {
            setStatus(statusText(null, platform));
            return;
        }
        poll();
    }

    const api = { eventText, resultsByEvent, mergeResults, feedUrl, outcomeLines, statusText, UNSUPPORTED_PLATFORMS };
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
        return;
    }
    window.LiveFeed = api;
    const start = () => {
        const root = document.getElementById('liveFeed');
        if (root && root.dataset.watchId) createFeed(root);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
})();
