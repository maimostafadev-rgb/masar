# Masar — Delivery Management Platform

## Requirements
- Node.js 20.19+ (or a compatible current release)
- MongoDB

## Backend setup
1. Open a terminal in `Backend`.
2. Install dependencies: `npm install`.
3. Copy `.env.example` to `.env`. Set `MONGO_URI`, generate a `JWT_SECRET` (for example, `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`), set `OPENROUTESERVICE_API_KEY` to a valid OpenRouteService key, and set `FRONTEND_ORIGIN` and `PUBLIC_APP_URL` to the frontend origin.
4. Seed the demo merchants and couriers: `npm run seed`.
5. Create the first admin locally: `npm run admin:create`. The script prompts for the email and reads the password without echoing it. It refuses to create another initial admin.
6. Start the API: `npm run dev`.

The API runs at `http://localhost:5000` by default.

## Account and authentication flow
- Only merchants, couriers, and admins can sign in using `POST /api/auth/login` with `{ "email": "...", "password": "..." }`.
- `GET /api/auth/me` returns the authenticated account and its linked merchant or courier profile.
- An authenticated admin provisions credentials for an existing merchant or courier using `POST /api/admin/accounts` with `{ "role": "merchant", "profileId": "merchant-01", "email": "...", "password": "..." }`. Use `role: "courier"` and an existing courier ID for courier accounts. Passwords must be 12–72 bytes.
- There is no public registration, customer account, or public admin registration.
- Send the returned JWT as `Authorization: Bearer <token>` on protected requests.

## Frontend setup
1. Open another terminal in `frontend`.
2. Install dependencies: `npm install`.
3. Start Vite: `npm run dev`.

The frontend uses `http://localhost:5000` by default. To change it, create `frontend/.env` with `VITE_API_URL=http://localhost:5000` (or your API URL).

## Order creation and customer tracking
- A logged-in merchant can create orders only for the merchant profile linked to that account; the API ignores any client-supplied merchant identity.
- The merchant enters customer contact and delivery details. New delivery addresses must select Cairo Governorate and an available existing Cairo area; known Giza areas are rejected. This is address-label validation, not polygon geofencing.
- The customer location must be selected on the map (or explicitly selected with device GPS). Approximate map viewport coordinates are never submitted as the delivery location.
- An administrator must save each merchant's actual pickup location before that merchant can request a delivery quote. A missing pickup location or unavailable road-routing service prevents order creation.
- Delivery quotes use OpenRouteService road distance and the current backend pricing settings. The server recalculates the route and fee when the merchant confirms; the client cannot set either value.
- The frontend map uses OpenStreetMap tiles and includes map attribution.
- The customer phone, street/building details, landmark, area, and selected coordinates are stored with the order; only limited tracking data is public.
- Successful order creation returns a unique tracking URL. Share that URL with the customer; order IDs alone do not provide public access.
- The public tracking page displays only delivery status and status timestamps. It does not allow order changes.

## Courier assignment flow
`pending → preparing → ready → searching_courier → assigned → accepted / rejected → picked_up → on_the_way → delivered`

Dispatch and status transitions remain server-controlled. Couriers can only view and act on orders assigned to their linked profile. Merchants can only access their own orders.

This project uses Node's built-in HTTP server and the native MongoDB driver. It does not use Express or Mongoose.
