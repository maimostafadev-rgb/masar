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
- `GET /api/admin/delivery-pricing` and `PATCH /api/admin/delivery-pricing` — admin-only pricing settings.
- `PATCH /api/admin/merchants/:id/location` — admin-only actual merchant pickup coordinates.
- `POST /api/orders/quote` — merchant-only road-distance and delivery-fee preview.
- `POST /api/orders` — merchant-only order creation; merchant identity comes from the JWT and the backend recalculates the fee before accepting the signed quote.
- `GET /api/orders` — authenticated list scoped to the current merchant/courier, or all orders for admin.
- `GET /api/orders/:id` — authenticated, ownership-scoped order details.
- `GET /api/orders/available` — assigned orders for the authenticated courier.
- `PATCH /api/orders/:id/accept` and `/reject` — courier-only actions on an order assigned to that courier.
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

## Ledger endpoints
- `GET /api/ledger` — authenticated, filtered entries; merchant/courier results are scoped to their profile.
- `POST /api/ledger/adjustment` — admin-only adjustment.
- `PATCH /api/ledger/:id/settle` — admin-only settlement.
- `GET /api/couriers/:id/statement?date=YYYY-MM-DD` — admin or the matching courier.

Run backend tests with `npm test`.
