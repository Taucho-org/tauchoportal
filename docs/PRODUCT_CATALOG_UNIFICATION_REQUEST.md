# API request: unify device and storefront products

## Current problem

The portal currently receives device-registration products from `/catalog/products` and
storefront items from `/catalog/storefront/products`. These are backed by separate
product records and have unrelated IDs. The device catalog includes the IDs and
supported actions needed to register a device; the storefront catalog includes
localized names and descriptions, images, and price offers. The portal cannot
reliably connect a storefront item to its device-registration product.

## Requested data model

- Use `products` as the canonical product record for every brand catalog item.
- Migrate the current storefront catalog records into those canonical products.
  Attach their localizations, images, and offers to the same canonical product ID.
- Keep each product ID stable and use that same ID when listing a product and
  starting device registration. Do not require the portal to infer a relationship
  from product names or `source_product_key`.
- Keep device-related fields such as `supported_actions` and any device-template
  association on the canonical product. Storefront-only products can have no
  device-template association; the portal can then show their details without
  offering device registration.

## Requested API behavior

Enrich the existing paginated product listing with storefront data, rather than
requiring the portal to join two unrelated product lists. For example:

```http
GET /catalog/products?brand_id=govee&active_only=true&language=ja&currency=JPY&limit=20&offset=0
```

Keep the current brand, search, category, sorting, and pagination capabilities used
by the portal. Add a clear `device_compatible_only` filter if clients need to limit
results to products that can be registered; retain the old
`with_templates_only` behavior during migration if existing clients still depend on it.

Each product should retain its existing device-registration fields and include:

- Localized `name` and `description`, plus the `language_code` actually used.
- Ordered `images` (`image_url`, `position`) and a primary `thumbnail_url` for
  clients that only need one image.
- The selected-currency `price`, `compare_at_price`, `currency`, and
  `discount_percent`, plus matching `offers` where available.
- A stable product `id` shared by storefront display and device registration.

Keep the portal's `{ products, pagination }` response shape. Resolve localization
using the requested language, then English; return null price fields when there is
no price in the requested currency. Do not silently convert prices.

The portal supports `en`, `ja`, `de`, `fr`, `es`, `zh`, and `ko`. Please accept these
language codes, including `ja` and `ko` (the current storefront API documentation
lists `jp` and `kr` instead), or document the required mapping. The portal will
request these currencies by locale:

| Language | Currency |
|---|---|
| `en` | `USD` |
| `ja` | `JPY` |
| `de`, `fr`, `es` | `EUR` |
| `zh` | `CNY` |
| `ko` | `KRW` |

## Migration and compatibility

Preserve existing product IDs and device-registration behavior. Keep the current
storefront endpoint as a temporary compatibility alias, or document its removal
after the portal has migrated to the enriched `/catalog/products` response. The
portal should not need to guess or maintain a mapping between the two product sets.

## Acceptance criteria

- A product can be displayed with localized details, multiple images, and a
  requested-currency price using one product ID.
- If that product is device-compatible, the same ID starts the existing
  device-registration flow.
- A product without device support remains browseable and does not expose a
  device-registration action.
- Existing device-registration clients continue to work during the migration.