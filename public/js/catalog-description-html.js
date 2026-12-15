// Product descriptions of the in-house brands (DWANGO, Taucho, Unicorn) are
// written by hand with a few HTML tags. Their catalog partials pass the
// description through this sanitizer instead of escaping it, so only a small
// allowlist of formatting tags reaches the page: no scripts, no event
// handlers, no styles, and links only to http(s)/mailto.
// Every other brand's partial keeps escaping its description as plain text.
(function (global) {
    'use strict';

    // Tags kept as tags. Everything else is dropped, but its text stays.
    const ALLOWED_TAGS = new Set([
        'a', 'b', 'blockquote', 'br', 'code', 'del', 'div', 'em', 'h4', 'h5', 'h6',
        'hr', 'i', 'li', 'mark', 'ol', 'p', 's', 'small', 'span', 'strong', 'sub',
        'sup', 'u', 'ul'
    ]);
    const VOID_TAGS = new Set(['br', 'hr']);
    // Tags whose whole content is removed, not just the tag.
    const DROP_CONTENT_TAGS = new Set([
        'script', 'style', 'iframe', 'object', 'embed', 'noscript', 'template',
        'textarea', 'title', 'svg', 'math', 'select', 'frameset', 'noembed', 'xmp'
    ]);
    const SAFE_HREF = /^(https?:\/\/|mailto:)/i;
    const TAG_PATTERN = /^<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^\s"'>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?\s*>/;
    const ATTRIBUTE_PATTERN = /([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    const ENTITY_PATTERN = /^&(?:[a-zA-Z][a-zA-Z0-9]{1,31}|#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6});/;

    function escapeText(text) {
        let out = '';
        for (let index = 0; index < text.length; index++) {
            const character = text[index];
            if (character === '&') {
                const entity = text.slice(index).match(ENTITY_PATTERN);
                if (entity) {
                    out += entity[0];
                    index += entity[0].length - 1;
                } else {
                    out += '&amp;';
                }
            } else if (character === '<') out += '&lt;';
            else if (character === '>') out += '&gt;';
            else if (character === '"') out += '&quot;';
            else if (character === "'") out += '&#39;';
            else out += character;
        }
        return out;
    }

    function escapeAttribute(value) {
        return String(value).replace(/[&<>"']/g, character => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[character]);
    }

    function openTag(name, attributeText) {
        if (name !== 'a') return `<${name}>`;
        let href = '';
        ATTRIBUTE_PATTERN.lastIndex = 0;
        let match;
        while ((match = ATTRIBUTE_PATTERN.exec(attributeText || '')) !== null) {
            if (match[1].toLowerCase() !== 'href') continue;
            const value = (match[2] ?? match[3] ?? match[4] ?? '').trim();
            if (SAFE_HREF.test(value)) href = value;
            break;
        }
        return href
            ? `<a href="${escapeAttribute(href)}" target="_blank" rel="noopener noreferrer">`
            : '<a>';
    }

    function sanitize(input) {
        const html = String(input ?? '');
        const open = [];
        let out = '';
        let text = '';
        let index = 0;
        const flushText = () => {
            out += escapeText(text);
            text = '';
        };

        while (index < html.length) {
            if (html[index] !== '<') {
                const next = html.indexOf('<', index);
                const end = next === -1 ? html.length : next;
                text += html.slice(index, end);
                index = end;
                continue;
            }
            const rest = html.slice(index);
            if (rest.startsWith('<!--')) {
                const close = html.indexOf('-->', index + 4);
                index = close === -1 ? html.length : close + 3;
                continue;
            }
            if (/^<[!?]/.test(rest)) {
                const close = html.indexOf('>', index);
                index = close === -1 ? html.length : close + 1;
                continue;
            }
            const tag = rest.match(TAG_PATTERN);
            if (!tag) {
                text += '<';
                index += 1;
                continue;
            }
            index += tag[0].length;
            const closing = tag[1] === '/';
            const name = tag[2].toLowerCase();

            if (DROP_CONTENT_TAGS.has(name)) {
                if (!closing) {
                    const closeMatch = new RegExp(`</${name}\\s*>`, 'i').exec(html.slice(index));
                    index = closeMatch ? index + closeMatch.index + closeMatch[0].length : html.length;
                }
                continue;
            }
            if (!ALLOWED_TAGS.has(name)) continue;

            flushText();
            if (VOID_TAGS.has(name)) {
                if (!closing) out += `<${name}>`;
                continue;
            }
            if (!closing) {
                out += openTag(name, tag[3]);
                open.push(name);
                continue;
            }
            const position = open.lastIndexOf(name);
            if (position === -1) continue; // stray closing tag
            while (open.length > position) out += `</${open.pop()}>`;
        }
        flushText();
        while (open.length) out += `</${open.pop()}>`;
        return out;
    }

    const api = { sanitize };
    global.TauchoCatalogDescription = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
