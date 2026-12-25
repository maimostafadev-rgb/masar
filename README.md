# Masar — Delivery Management Platform

Masar connects merchants, couriers, customers, and an operations room in one
delivery workflow for a single city (currently Cairo Governorate), with cash on
delivery, automatic nearest-courier assignment, delivery proof, and
merchant/courier statements.

Stack: plain Node.js (built-in HTTP server) + native `mongodb` driver +
`bcrypt` + `dotenv` on the backend; React + Vite + React Router + Leaflet on
the frontend, tested with Vitest and linted with Oxlint. Express, Mongoose,
TypeScript, and WordPress are intentionally not used.

> Status note: this README documents the agreed contracts for the current
> phase. A documented endpoint or screen is not "done" until its implementation
> and tests pass; treat anything you have not run yourself as unverified.

## Requirements

- Node.js 20.19+ (or 22, the other version CI checks)
- MongoDB (local, or an Atlas cluster you control)
- An OpenRouteService API key for real road-routing delivery quotes
  (not needed for the non-production demo pricing mode below)

## Run from scratch

### 1. Backend

```bash
cd Backend
npm install
cp .env.example .env   # then fill in your own values, see below
npm run seed           # demo merchants/couriers/products (development only)
npm run admin:create   # create the first admin, interactive, local terminal
npm run dev            # API on http://localhost:5000
```

Check it: open `http://localhost:5000/health`.

In `Backend/.env` set at minimum:

- `MONGO_URI` — your MongoDB connection string.
- `JWT_SECRET` — a long random value, e.g.
  `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.
- `OPENROUTESERVICE_API_KEY` — backend only, never in frontend config.
- `FRONTEND_ORIGIN` / `PUBLIC_APP_URL` — normally `http://localhost:5173`.

Every other variable in `.env.example` has a safe documented default (see
"Business defaults" below). The real `.env` contains secrets: never commit it,
never send it to anyone, and keep `node_modules` out of Git too.

### 2. Frontend

```bash
cd frontend
npm install
npm run dev            # http://localhost:5173
```

The frontend talks to `http://localhost:5000` by default. To change it, create
`frontend/.env` with `VITE_API_URL=http://localhost:5000` (your API URL).

### 3. First sign-in

There is no public registration. Sign in with the admin you created via
`npm run admin:create`, then provision merchant/courier logins linked to the
seeded profiles (`POST /api/admin/accounts`, or the admin UI when available).
Passwords must be 12–72 bytes and are never recoverable from their hashes.

## Demo seed — read before running

`npm run seed` loads fictional demo data: 20 merchants, 20 couriers, and
80 products, two merchants and two couriers in each of the ten current Cairo
delivery areas (وسط البلد، مدينة نصر، مصر الجديدة، شبرا، حلوان، المعادي،
التجمع الخامس، عين شمس، الزمالك، المطرية). Every merchant and courier has
`location.coordinates` in `[lng, lat]` order. Names, phones, and addresses are
invented; coordinates are approximate demo points inside each area.

Safety rules built into the seed:

- It refuses to run when `NODE_ENV=production` unless you explicitly set
  `ALLOW_DEMO_SEED=true`. Never seed demo data over real data.
- Re-running it refreshes only safe profile/catalog fields (name, area,
  address, products…). Operational fields are written on first insert only
  (`$setOnInsert`): a courier's `status`, `location`, and
  `locationUpdatedAt`, and a merchant's pickup `location`, are never
  overwritten by a re-seed. A courier therefore starts `available` with a
  fresh `locationUpdatedAt` at first seed, and must send real location updates
  afterwards — re-seeding does not make a stale courier dispatchable again.
- It validates areas and coordinates before connecting, so a Giza area or a
  swapped `[lat, lng]` pair fails fast with a clear message.

## Business defaults (configurable in `Backend/.env`)

| Setting | Default | Meaning |
| --- | --- | --- |
| `PLATFORM_COMMISSION_PERCENT` | `10` | Platform commission, % of the merchandise subtotal |
| `DELIVERY_FEE_PAYER` | `customer` | Who pays the delivery fee (`customer` or `merchant`) |
| `COURIER_OFFER_TIMEOUT_SECONDS` | `60` | Seconds a courier has to accept an offer before it expires and dispatch moves on |
| `COURIER_LOCATION_MAX_AGE_SECONDS` | `120` | A courier whose last location is older than this is not dispatchable |
| `OPERATIONS_DELAY_MINUTES` | `45` | An order older than this in an active state is flagged delayed for operations |
| `DELIVERY_PROOF_MAX_BYTES` | `2097152` | Max delivery-proof image size (2 MiB, decoded) |
| `DELIVERY_CODE_MAX_ATTEMPTS` | `5` | Wrong delivery-code attempts before proof entry locks |
| `TRACKING_RATE_LIMIT` | `120` | Public tracking requests per IP per minute |
| `QUOTE_RATE_LIMIT` | `60` | Delivery-quote requests per IP per minute |
| `GEOCODE_RATE_LIMIT` | `30` | Pasted-address geocode requests per user per minute |
| `DELIVERY_PRICING_MODE` | `demo` outside production, `routing` in production | `routing` = real road distance; `demo` = estimate, non-production only |

These defaults are the currently agreed starting values, not final business
decisions — change them in `.env`, not in code.

### Demo pricing mode

Outside production, an unset `DELIVERY_PRICING_MODE` defaults to `demo`, so
the local order flow works without routing keys; quotes use a straight-line
estimate and are marked demo-priced. In production the default is `routing`:
delivery fees come from OpenRouteService road distance, and a missing pickup
location or unavailable routing blocks order creation. Setting
`DELIVERY_PRICING_MODE=routing` explicitly in development keeps that
fail-closed behavior. Demo mode must never run in production.

## Main flows and contracts

Auth: `POST /api/auth/login` → JWT sent as `Authorization: Bearer <token>`;
`GET /api/auth/me` returns the account and its linked profile. Only merchants,
couriers, and admins sign in; customers only get a tracking link.

Order lifecycle (server-controlled):
`pending → preparing → ready → searching_courier → assigned → accepted / rejected → picked_up → on_the_way → delivered`
(plus `cancelled` by merchant/operations under the rules below).

Newer contracts in this phase:

- **Courier location & availability** — `PATCH /api/couriers/me/location`
  with `{ "location": { "coordinates": [31.2643, 29.9611] } }` updates the
  signed-in courier's position and `locationUpdatedAt`;
  `PATCH /api/couriers/me/availability` with `{ "status": "available" }`
  (or `"offline"`) toggles availability. `busy` is server-controlled and
  cannot be set by the courier. A courier is only offered orders while
  `available` with a location no older than
  `COURIER_LOCATION_MAX_AGE_SECONDS`.
- **Delivery proof** — `POST /api/orders/:id/deliver` by the assigned
  courier with `{ "deliveryCode": "123456", "proofImageBase64": "…" }`
  (image optional, max `DELIVERY_PROOF_MAX_BYTES`). A correct code finalizes
  delivery; wrong codes count toward `DELIVERY_CODE_MAX_ATTEMPTS`, after
  which operations must intervene. The delivery code is never exposed on the
  public tracking page.
- **Operations room** (admin) — `GET /api/admin/operations/summary` (counts by
  status, delayed orders), `GET /api/admin/orders?status=on_the_way&delayed=true`,
  `POST /api/admin/orders/:id/reassign` with `{ "courierId": "courier-07", "reason": "…" }`
  (`courierId` optional: omit to restart automatic search), and
  `POST /api/admin/orders/:id/cancel` with `{ "reason": "…" }`.
  Reassign/cancel are rejected for delivered orders, and every action records
  who did it and why.
- **Merchant weekly statement** —
  `GET /api/merchants/:id/statement?week=2026-W52` (admin, or
  the matching merchant) returns per-day and week totals: merchandise gross,
  platform commission at `PLATFORM_COMMISSION_PERCENT`, delivery fees, cash
  collected, and net payable. Courier statements remain
  `GET /api/couriers/:id/statement?date=YYYY-MM-DD`.
- **Idempotency** — send an `Idempotency-Key: <unique-per-attempt>` header on
  `POST /api/orders` (and on delivery-proof / reassign / cancel). Retrying
  with the same key and same body returns the original result instead of
  creating a duplicate; reusing a key with a different body is a `409`.
- **Tracking privacy** — `GET /api/track/:token` is public and read-only, and
  returns only status, status timestamps, and — while the order is
  `picked_up`/`on_the_way` — an approximate courier position (rounded, and
  omitted when stale). It never returns customer phone/address details,
  merchant or courier phone numbers, or the delivery code. Order IDs alone
  are not tracking credentials; only the random token works, and tracking is
  rate-limited (`TRACKING_RATE_LIMIT`).

Example — courier location update:

```http
PATCH /api/couriers/me/location
Authorization: Bearer <token>
Content-Type: application/json

{ "location": { "coordinates": [31.2643, 29.9611] } }
```

```json
{ "ok": true, "data": { "courierId": "courier-01",
  "location": { "coordinates": [31.2643, 29.9611] },
  "locationUpdatedAt": "2026-12-24T20:00:00.000Z" } }
```

Example — order creation is idempotent and server-priced: the merchant sends
catalog items and the selected delivery location; the server resolves prices,
recalculates the route and fee, applies commission/delivery-fee-payer rules,
and returns the order plus its customer tracking URL. Client-supplied prices,
fees, or merchant identity are ignored.

## Delivery area rule

New deliveries are limited to Cairo Governorate and the ten areas above.
This is address-label validation plus seeded/profile coordinates, not polygon
geofencing. The customer location must be picked on the map (or explicitly via
device GPS); approximate map-viewport coordinates are never submitted as the
delivery location. The frontend map uses OpenStreetMap tiles with attribution.

## Tests and CI

```bash
cd Backend && npm test     # node --test
cd frontend && npm test    # Vitest
cd frontend && npm run build && npm run lint
```

GitHub Actions (`.github/workflows/ci.yml`) runs backend `npm ci` + tests and
frontend `npm ci` + tests + build + lint on Node 20.19 and 22, with npm caching
keyed to each lockfile and read-only permissions. CI never seeds or touches a
real database.
