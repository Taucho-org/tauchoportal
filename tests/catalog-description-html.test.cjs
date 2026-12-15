// In-house brands (DWANGO, Taucho, Unicorn) write their product descriptions
// with a few HTML tags. Their catalog cards must render that formatting, but
// only through a safe allowlist (no scripts, event handlers, styles or
// javascript: links). Every other brand keeps escaping the description.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const root = path.join(__dirname, '..');
const sanitizerSource = fs.readFileSync(path.join(root, 'public', 'js', 'catalog-description-html.js'), 'utf8');
const catalogsDir = path.join(root, 'templates', 'partials', 'catalogs');
const IN_HOUSE_BRANDS = ['dwango', 'taucho', 'unicorn'];

function loadSanitizer() {
    const context = { window: {} };
    vm.runInNewContext(sanitizerSource, context);
    return context.window.TauchoCatalogDescription.sanitize;
}

const sanitize = loadSanitizer();

test('keeps allowed formatting tags', () => {
    assert.equal(
        sanitize('<p>Glows in <strong>7 colors</strong><br>and <em>syncs</em> to chat.</p>'),
        '<p>Glows in <strong>7 colors</strong><br>and <em>syncs</em> to chat.</p>'
    );
    assert.equal(
        sanitize('<ul><li>USB-C</li><li>Bluetooth</li></ul>'),
        '<ul><li>USB-C</li><li>Bluetooth</li></ul>'
    );
});

test('removes script and style elements with their content', () => {
    assert.equal(sanitize('Hi<script>alert(1)</script> there'), 'Hi there');
    assert.equal(sanitize('A<style>body{display:none}</style>B'), 'AB');
    assert.equal(sanitize('A<iframe src="https://evil.example"></iframe>B'), 'AB');
});

test('strips event handler, style and class attributes from allowed tags', () => {
    assert.equal(
        sanitize('<p onclick="alert(1)" style="position:fixed" class="x">Text</p>'),
        '<p>Text</p>'
    );
    assert.equal(sanitize('<b onmouseover=alert(1)>Bold</b>'), '<b>Bold</b>');
});

test('drops disallowed tags but keeps their text', () => {
    assert.equal(sanitize('<img src=x onerror="alert(1)">Photo'), 'Photo');
    assert.equal(sanitize('<font color="red">Red</font>'), 'Red');
    assert.equal(sanitize('<form action="https://evil.example"><input name="p">Send</form>'), 'Send');
});

test('links keep only http(s)/mailto hrefs and open in a new tab', () => {
    assert.equal(
        sanitize('<a href="https://jpstore.dwango.jp/" onclick="x()">Store</a>'),
        '<a href="https://jpstore.dwango.jp/" target="_blank" rel="noopener noreferrer">Store</a>'
    );
    assert.equal(sanitize('<a href="javascript:alert(1)">Bad</a>'), '<a>Bad</a>');
    assert.equal(sanitize('<a href=" JaVaScRiPt:alert(1)">Bad</a>'), '<a>Bad</a>');
    assert.equal(sanitize('<a href="data:text/html,<script>alert(1)</script>">Bad</a>'), '<a>Bad</a>');
    assert.equal(
        sanitize('<a href="mailto:shop@example.com">Mail</a>'),
        '<a href="mailto:shop@example.com" target="_blank" rel="noopener noreferrer">Mail</a>'
    );
});

test('closes unclosed tags and ignores stray closing tags so the card layout cannot break', () => {
    assert.equal(sanitize('<p><strong>Bold'), '<p><strong>Bold</strong></p>');
    assert.equal(sanitize('Text</div></article>'), 'Text');
    assert.equal(sanitize('<b><i>x</b>y'), '<b><i>x</i></b>y');
});

test('plain text and existing entities are kept as text', () => {
    assert.equal(sanitize('5 < 6 & 7 > 3'), '5 &lt; 6 &amp; 7 &gt; 3');
    assert.equal(sanitize('Tom &amp; Jerry &copy; 2026'), 'Tom &amp; Jerry &copy; 2026');
    assert.equal(sanitize('&lt;script&gt;'), '&lt;script&gt;');
    assert.equal(sanitize('<!-- note -->Shown'), 'Shown');
    assert.equal(sanitize(null), '');
});

// --- The brand partials ---------------------------------------------------

function inlineCatalogScript(brand) {
    const html = fs.readFileSync(path.join(catalogsDir, `${brand}.html`), 'utf8');
    const match = html.match(/<script>\s*(\(\(\) => \{[\s\S]*?)<\/script>/);
    assert.ok(match, `${brand}.html has its catalog script`);
    // html/template fills {{...}} actions inside the script with JS string literals.
    return { html, script: match[1].replace(/\{\{[\s\S]*?\}\}/g, '"label"') };
}

function fakeElement() {
    return {
        hidden: false,
        textContent: '',
        innerHTML: '',
        value: '',
        dataset: {},
        listeners: {},
        addEventListener(type, listener) { this.listeners[type] = listener; },
        querySelector() { return fakeElement(); },
        querySelectorAll() { return []; }
    };
}

async function renderInHouseCatalog(brand, products) {
    const { html, script } = inlineCatalogScript(brand);
    // The partial loads the sanitizer itself; run the same file first.
    assert.match(html, /<script src="\/js\/catalog-description-html\.js"><\/script>/,
        `${brand}.html loads the description sanitizer`);
    const parts = new Map();
    const catalogRoot = fakeElement();
    catalogRoot.querySelector = selector => {
        if (!parts.has(selector)) parts.set(selector, fakeElement());
        return parts.get(selector);
    };
    const window = {
        _i18nCatalog: {},
        selectProduct() {}
    };
    const context = {
        window,
        console,
        URLSearchParams,
        Intl,
        document: {
            documentElement: { lang: 'en' },
            querySelector: selector => (selector === `.catalog-${brand}` ? catalogRoot : null)
        },
        fetch: async () => ({ ok: true, json: async () => ({ products, total: products.length }) }),
        setTimeout,
        clearTimeout
    };
    vm.createContext(context);
    vm.runInContext(sanitizerSource, context);
    vm.runInContext(script, context);
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 0));
    return parts.get('[data-catalog-products]').innerHTML;
}

const htmlProduct = {
    id: 'p1',
    name: 'test-product',
    display_name: 'Test Product',
    availability: 'available',
    description: '<p>Glows in <strong>7 colors</strong></p><img src=x onerror="alert(1)"><script>alert(2)</script>'
};

for (const brand of IN_HOUSE_BRANDS) {
    test(`${brand} catalog renders description HTML through the allowlist`, async () => {
        const grid = await renderInHouseCatalog(brand, [htmlProduct]);
        assert.ok(
            grid.includes('<div class="special-product-description"><p>Glows in <strong>7 colors</strong></p></div>'),
            `expected rendered formatting in ${brand} card, got: ${grid}`
        );
        assert.ok(!grid.includes('&lt;strong&gt;'), 'formatting tags must not be shown as escaped text');
        assert.ok(!grid.includes('onerror="alert(1)"'), 'event handlers from the description must be removed');
        assert.ok(!grid.includes('alert(2)'), 'scripts from the description must be removed');
    });
}

test('other brand catalogs keep escaping descriptions (HTML only for the 3 in-house brands)', () => {
    const others = fs.readdirSync(catalogsDir)
        .filter(file => file.endsWith('.html'))
        .map(file => file.replace(/\.html$/, ''))
        .filter(brand => !IN_HOUSE_BRANDS.includes(brand));
    assert.ok(others.length > 0);
    for (const brand of others) {
        const html = fs.readFileSync(path.join(catalogsDir, `${brand}.html`), 'utf8');
        assert.ok(!html.includes('catalog-description-html.js'), `${brand}.html must not load the HTML sanitizer`);
        assert.ok(!html.includes('TauchoCatalogDescription'), `${brand}.html must not render description HTML`);
    }
});
