# Masar Backend

Node.js native HTTP server and the official MongoDB Node.js Driver. Express and Mongoose are not used.

## Setup
1. Copy `.env.example` to `.env`.
2. Set `MONGO_URI`, a random `JWT_SECRET` of at least 32 bytes (generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`), `FRONTEND_ORIGIN`, and `PUBLIC_APP_URL`. Keep the OpenRouteService key only in the backend `.env`; never place it in frontend configuration or source control.
3. Install dependencies: `npm install`.
4. Seed demo merchants and couriers: `npm run seed`.
5. Create the first admin from a local interactive terminal: `npm run admin:create`.
6. Start the server: `npm run dev`.

The initial-admin script does not accept a public registration request and does not echo the entered password. Admin credentials can then provision accounts for existing merchant/courier records and additional Admin accounts through the protected API. Initial bootstrap is protected by a unique partial index on the bootstrap marker; it does not restrict authorized Admin account creation. Passwords must be between 12 and 72 bytes.

## Configuration (`Backend/.env`)

Copy `.env.example` to `.env` and fill in your own values. The real `.env`
contains secrets (`MONGO_URI`, `JWT_SECRET`, the OpenRouteService key): never
commit it, never send it to anyone, and keep `node_modules` out of Git.

| Variable | Default / placeholder | Purpose |
| --- | --- | --- |
| `NODE_ENV` | `development` | `production` only on a real server; also arms the seed guard |
| `ALLOW_DEMO_SEED` | `false` | Explicit opt-in required to seed demo data in production |
| `MONGO_URI` | `mongodb://127.0.0.1:27017/masar` | MongoDB connection string |
| `PORT` | `5000` | API port |
| `FRONTEND_ORIGIN`, `PUBLIC_APP_URL` | `http://localhost:5173` | Allowed frontend origin / public app URL for tracking links |
| `JWT_SECRET` | *(empty — generate your own)* | JWT signing secret, at least 32 random bytes |
| `JWT_EXPIRES_IN_SECONDS` | `3600` | Token lifetime |
| `OPENROUTESERVICE_API_KEY` | *(empty)* | Road-routing key, backend only |
| `OPENROUTESERVICE_GLOBAL_BUDGET`, `OPENROUTESERVICE_BUDGET_WINDOW_MS` | *(empty)* | Provider request budget; leave empty until the real quota is verified (see routing note below) |
| `DELIVERY_PRICING_MODE` | `demo` outside production, `routing` in production | `routing` = real road distance; `demo` = straight-line estimate, non-production only, never in production |
| `COURIER_OFFER_TIMEOUT_SECONDS` | `60` | Courier offer acceptance window before dispatch moves on |
| `COURIER_LOCATION_MAX_AGE_SECONDS` | `120` | Courier location older than this is not dispatchable |
| `PLATFORM_COMMISSION_PERCENT` | `10` | Platform commission, % of merchandise subtotal |
| `DELIVERY_FEE_PAYER` | `customer` | `customer` or `merchant` pays the delivery fee |
| `OPERATIONS_DELAY_MINUTES` | `45` | Active order older than this is flagged delayed |
| `DELIVERY_PROOF_MAX_BYTES` | `2097152` | Max proof image size, decoded bytes (2 MiB) |
| `DELIVERY_CODE_MAX_ATTEMPTS` | `5` | Wrong delivery-code attempts before proof locks |
| `TRACKING_RATE_LIMIT` | `120` | Public tracking requests per IP per minute |
| `QUOTE_RATE_LIMIT` | `60` | Quote requests per IP per minute |
| `GEOCODE_RATE_LIMIT` | `30` | Pasted-address geocode requests per user per minute |
| `DELIVERY_CODE_REGENERATE_RATE_LIMIT` | `10` | Delivery-code regenerations per user and order per minute |

The business defaults above (10% commission, customer pays delivery, 60-second
courier offer) are the currently agreed starting values and are meant to be
tuned in `.env`, not in code.

## Demo seed (`npm run seed`)

Seeds fictional data from `src/data/seedData.json` (JSON has no comments, so
its rules live here): 20 merchants, 20 couriers, 80 products — two merchants
and two couriers in each of the ten current Cairo delivery areas, every one
with `location.coordinates` in `[lng, lat]` order. Names, phones, addresses,
and coordinates are invented demo values.

- Production guard: the seed refuses to run with `NODE_ENV=production`
  unless `ALLOW_DEMO_SEED=true` is set explicitly (bilingual error message).
- Re-running is safe: profile/catalog fields are refreshed with `$set`, while
  operational fields are `$setOnInsert` only — courier `status`, `location`,
  `locationUpdatedAt`, and merchant pickup `location` are never overwritten.
  A courier starts `available` with `locationUpdatedAt = now` at first insert
  and must send real location updates after that; re-seeding does not revive
  a stale courier or reset a `busy` one.
- Areas and coordinates are validated before connecting (Cairo areas only,
  `[lng, lat]` inside approximate Cairo bounds), so bad seed data fails fast.
- The pure helpers (`assertSeedAllowed`, `validateSeedData`,
  `buildSeedOperations`) are exported from `src/seed.js` and can be unit
  tested without a database or secrets; importing the file does not connect.

## Authentication endpoints
- `POST /api/auth/login` — authenticate an existing merchant, courier, or admin account.
- `GET /api/auth/me` — get the current account and its linked profile.
- `POST /api/auth/logout` — revoke the current JWT.
- `POST /api/admin/accounts` — admin-only creation of merchant/courier logins linked to existing profiles or additional Admin accounts.

Protected endpoints require `Authorization: Bearer <JWT>`. Tokens expire according to `JWT_EXPIRES_IN_SECONDS` (default: 3600).
Login is limited to 10 attempts per client IP per 15 minutes using atomic MongoDB counters shared across backend instances; successful login clears the current bucket. Rate-limit records expire using a MongoDB TTL index. Revoked token IDs are stored until expiry and removed automatically by a MongoDB TTL index. Existing tokens issued before this change require users to sign in again.

## Order endpoints
- `GET /` — service check.
- `GET /health` — database check.
- `GET /api/merchants` and `GET /api/couriers` — admin-only profile lists.
- `GET /api/delivery-areas` — authenticated merchant/admin list of the Cairo-only address options.
- `POST /api/geocode` — merchant/admin conversion of a pasted address (for example from a Google Maps `/maps/place/...` link that contains a Place ID but no coordinates) to approximate coordinates via OpenStreetMap Nominatim, with caching, a Cairo/Egypt bias, timeout, and `GEOCODE_RATE_LIMIT`. No autocomplete; the user must review the pin because address geocoding can be approximate.
- `GET /api/admin/delivery-pricing` and `PATCH /api/admin/delivery-pricing` — admin-only pricing settings.
- `PATCH /api/admin/merchants/:id/location` — admin-only actual merchant pickup coordinates.
- `POST /api/orders/quote` — merchant-only road-distance and delivery-fee preview.
- `POST /api/orders` — merchant-only order creation; merchant identity comes from the JWT and the backend recalculates the fee before accepting the signed quote.
- `GET /api/orders` — authenticated list scoped to the current merchant/courier, or all orders for admin.
- `GET /api/orders/:id` — authenticated, ownership-scoped order details.
- `GET /api/orders/available` — assigned orders for the authenticated courier.
- `PATCH /api/orders/:id/accept` and `/reject` — courier-only actions on an order assigned to that courier.
- `POST /api/orders/:id/delivery-code/regenerate` — owning merchant or admin only; replaces the delivery-code hash (the old code stops working immediately), resets code attempts, audits the action without storing the code, and returns the new 6-digit code once with `Cache-Control: no-store`. Closed (`delivered`/`cancelled`) orders are rejected, and requests are limited by `DELIVERY_CODE_REGENERATE_RATE_LIMIT` per user and order per minute.
- `PATCH /api/orders/:id/status` — merchant/courier transitions, scoped to the linked profile. Automated `system` actions are internal only.
- `GET /api/track/:token` — public, read-only, limited tracking data for the token.

Order IDs are not public tracking credentials. Tracking tokens are random, and only their hashes are stored.
Order item submissions must contain catalog `productId` values and positive integer quantities. The server resolves item names and prices from the authenticated merchant's catalog.

Delivery fees use the backend-only OpenRouteService `driving-car` endpoint. The browser sends the actual selected delivery coordinates, while the backend obtains the pickup coordinates from the merchant profile and computes the route and fee. Pricing defaults are 30 EGP base plus 5 EGP/km; administrators can update these settings. New orders store a pricing snapshot and retain the root `deliveryFee` field used by the existing ledger. If routing is unavailable or either location is missing, the order is not created.

Routing is disabled until the account's actual provider quota is confirmed and both `OPENROUTESERVICE_GLOBAL_BUDGET` (positive request count) and `OPENROUTESERVICE_BUDGET_WINDOW_MS` (positive window in milliseconds) are explicitly configured. Both quote previews and order confirmations consume the same MongoDB-backed provider-wide budget. Leave both values blank until the quota and its applicable window are verified; while blank, routing quotes and new orders requiring routing return an unavailable response without contacting OpenRouteService.

Order delivery finalization and courier release use durable effects stored on the order document, so they recover on server startup and periodically without MongoDB transactions. The cash-in ledger row is created idempotently before an order becomes `delivered`; pending effects are retried after failures. MongoDB indexes are created at startup, including the shared rate-limit TTL index. No historical order or ledger record is rewritten by this workflow.

Initial courier dispatch reserves the courier and assigns the order in one MongoDB transaction. New initial dispatches are marked as waiting and retried by a periodic database scan; historical/unmarked orders and rejection-triggered searches are not included. Dispatch recovery requires a replica-set deployment.

**Mandatory dispatch release cutover checklist:**
1. Stop all backend instances running the old nontransactional dispatch implementation.
2. Drain those instances or wait for all in-flight dispatch operations to finish.
3. Verify that no old backend instance remains active.
4. Only then start the new transactional backend instances.

Old and new dispatch implementations must not overlap: an old instance can reserve a courier or assign an order outside the transaction, racing with the new implementation's atomic reservation-and-assignment. After the cutover, run `node src/scripts/auditDispatchClaims.js` from `Backend` to report existing claims for manual review. The audit is read-only; it does not clear or rewrite claims.

The Cairo-only rule checks the submitted governorate and area labels. It does not verify that coordinates fall inside Cairo; no polygons or geofencing are used. OpenStreetMap tile attribution and OpenRouteService attribution remain visible on the map.

Frontend tests use Vitest. Backend routing tests mock OpenRouteService and do not make real API requests. A valid API key is required for local manual routing, but real API tests require separate authorization.

## Courier, proof, and operations endpoints (current-phase contracts)

These are the agreed contracts for this phase; an endpoint is only "done"
once its implementation and tests pass — do not assume a documented contract
is already live.

- `PATCH /api/couriers/me/location` — courier-only; body
  `{ "location": { "coordinates": [lng, lat] } }`. Updates the linked
  courier's position and `locationUpdatedAt` server-side.
- `PATCH /api/couriers/me/availability` — courier-only; body
  `{ "status": "available" }` or `{ "status": "offline" }`. `busy` is
  server-controlled (set by dispatch, cleared on delivery/cancel) and is
  rejected if sent by the client. Dispatch only offers orders to couriers who
  are `available` with a location at most `COURIER_LOCATION_MAX_AGE_SECONDS`
  old, and each offer expires after `COURIER_OFFER_TIMEOUT_SECONDS`.
- `POST /api/orders/:id/deliver` — assigned courier only; body
  `{ "deliveryCode": "123456", "proofImageBase64": "…" }` (image optional,
  decoded size at most `DELIVERY_PROOF_MAX_BYTES`, image content types only).
  A correct code finalizes delivery through the same durable-effects path as
  the status transition; wrong codes increment an attempt counter and lock
  proof entry at `DELIVERY_CODE_MAX_ATTEMPTS`, after which operations must
  intervene. The code is stored hashed/never returned by tracking.
- `GET /api/admin/operations/summary` — admin-only counts by status plus delayed
  orders (active longer than `OPERATIONS_DELAY_MINUTES`), unassigned orders,
  and available/stale couriers.
- `GET /api/admin/orders?status=…&delayed=true` — admin-only operations
  list with the same filters the summary counts.
- `POST /api/admin/orders/:id/reassign` — admin-only; body
  `{ "courierId": "courier-07", "reason": "…" }`, `courierId` optional (omit
  to release the current courier and restart automatic nearest search).
  Rejected for delivered/cancelled orders; records actor, previous courier,
  and reason.
- `POST /api/admin/orders/:id/cancel` — admin-only; body
  `{ "reason": "…" }`. Rejected for delivered orders; releases any reserved
  courier and records actor and reason. Cash/ledger effects follow the
  existing ledger rules — cancelling never rewrites historical ledger rows.
- `GET /api/merchants/:id/statement?week=YYYY-Www` — admin or
  the matching merchant. Returns per-day rows and week totals: merchandise
  gross, platform commission (`PLATFORM_COMMISSION_PERCENT` of subtotal),
  delivery fees (and who paid them, per `DELIVERY_FEE_PAYER`), cash
  collected, adjustments, and net payable.

Example — delivery proof:

```http
POST /api/orders/order-123/deliver
Authorization: Bearer <token>
Idempotency-Key: proof-order-123-attempt-1
Content-Type: application/json

{ "deliveryCode": "123456" }
```

```json
{ "ok": true, "data": { "orderId": "order-123", "status": "delivered",
  "deliveredAt": "2026-12-24T20:30:00.000Z" } }
```

Example — operations summary (shape only):

```json
{ "ok": true, "data": { "byStatus": { "pending": 2, "on_the_way": 5 },
  "delayed": 1, "unassigned": 2,
  "couriers": { "available": 6, "busy": 5, "offline": 3, "staleLocation": 2 } } }
```

### Idempotency

`POST /api/orders`, delivery proof, reassign, and cancel accept an
`Idempotency-Key` header. The server stores the key with a hash of the
request body and the resulting response: a retry with the same key and body
returns the original result (no duplicate order/effect), while the same key
with a different body returns `409`. Clients should generate one key per user
action and reuse it only for retries of that same action.

### Tracking privacy and rate limits

`GET /api/track/:token` returns only delivery status, status timestamps, and
— while `picked_up`/`on_the_way` — an approximate courier position (rounded
coordinates, omitted when the location is stale). It never returns the
customer's phone or address details, merchant/courier phone numbers, prices,
or the delivery code. Tracking is limited to `TRACKING_RATE_LIMIT` requests
per IP per minute and quotes to `QUOTE_RATE_LIMIT`, using the same shared
MongoDB counter approach as login limiting.

### Demo pricing mode

Outside production, an unset `DELIVERY_PRICING_MODE` defaults to `demo` for
local use without a routing key: quotes use a straight-line distance estimate,
responses and order pricing snapshots are marked demo-priced, and the mode
must never be enabled in production. In production the default is `routing`,
and explicitly setting `routing` in development keeps fail-closed routing
behavior. Demo fees are for demonstrating the flow, not for charging anyone.

## Ledger endpoints
- `GET /api/ledger` — authenticated, filtered entries; merchant/courier results are scoped to their profile.
- `POST /api/ledger/adjustment` — admin-only adjustment.
- `PATCH /api/ledger/:id/settle` — admin-only settlement.
- `GET /api/couriers/:id/statement?date=YYYY-MM-DD` — admin or the matching courier.

Run backend tests with `npm test`. GitHub Actions
(`.github/workflows/ci.yml`) runs `npm ci` + `npm test` for the backend and
`npm ci` + test + build + lint for the frontend on Node 20.19 and 22, with npm
caching per lockfile and `permissions: contents: read`. CI never seeds or
connects to a real database.
