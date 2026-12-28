# Forge Commerce

A responsive FORGE Men’s Hair Care storefront and a separate, private **Forge Commerce** admin. The project is in `meridian/`; the npm package is `forge-commerce`. The admin uses a black and neutral grayscale palette. The storefront keeps its original dark theme and can still be customized in the homepage editor.

## Preview locally

Requires Node.js 22 or newer and npm. From this folder:

```powershell
npm install
npm run build
npm start
```

Open http://127.0.0.1:4180/ for the storefront and http://127.0.0.1:4180/admin for the admin. The preview binds to `127.0.0.1:4180` by default; `PORT` and `HOST` override that. `npm run dev` starts Vite on port 5180 and proxies `/api` to port 4180.

**Local previews without credentials** leave the admin open. **Production mode requires credentials** and refuses to start without them. Generate a private password hash and random signing secret, then set them in the environment used by the server:

```powershell
npm run admin:password
$env:NODE_ENV = 'production'
$env:FORGE_ADMIN_USER = 'admin'
$env:FORGE_ADMIN_PASSWORD_HASH = '<generated hash>'
$env:FORGE_SESSION_SECRET = '<generated secret>'
npm start
```

The password prompt is hidden in a terminal; piped input is supported for setup scripts. The password itself is not stored. Use a new session secret when rotating credentials: changing it signs out every admin session and invalidates outstanding order receipt links. The local `preview.env` is for testing only and is ignored by Git. See [.env.example](.env.example) for the production-mode variables.

## What works

- **Storefront:** home, catalog, individual product pages, bundle options, cart quantities, search, routine quiz, FAQ, policies, contact form and newsletter signup. The two-product bundle allows the same product twice. Product descriptions, usage instructions, ingredients and the powder’s removable protective film warning are included.
- **Pricing and stock:** prices are in USD cents. The 3-Piece Kit is $25.99; the Pick Any 2 bundle is $21.98; each individual product is $10.99. Orders deduct bundle components from individual inventory. The preview charges $7.95 for U.S. ground shipping below $70 after discounts. Tax is $0 in the preview. The $70+ free-shipping offer comes from the captured storefront.
- **Affiliates and Venmo:** new stores start with no discount codes or affiliates. Create a referral code in Admin → Affiliates; the preview applies its customer discount to the subtotal and records commission on the subtotal **before discount**. Invited affiliates sign in at `/affiliate` using their invite email to see their code, share link, terms, referred orders, earnings and payout status. Each affiliate sees only their own records; no customer details are returned. Unused affiliates can be deleted with their code; affiliates with orders or payouts must be paused instead.
- **Venmo reminders:** set your Venmo username in Admin → Affiliates. The default `@Matthew-Lanziero` is a placeholder to confirm before using live reminders. When a referred Stripe order is paid and commission is positive, Forge emails the owner at `FORGE_OWNER_EMAIL` (or `FORGE_REPLY_TO` if unset) with the exact commission, affiliate, order and a prefilled Venmo payment link. The reminder is idempotent and retries on payment reconciliation or webhook redelivery. **Sending the reminder does not send money or mark it paid.** Pay the affiliate on Venmo, then use **Mark Venmo paid** in Admin → Affiliates. The affiliate can confirm receipt in their dashboard. Refunds adjust the due amount and flag the reminder for resending. Existing Stripe Connect accounts are still supported for automatic transfers; new invites no longer start Connect onboarding. Do not manually pay a connected affiliate whose transfer succeeded.
- **Installable apps:** the storefront and `/affiliate` have separate web app manifests, icons and install controls. Install from a supported desktop or mobile browser; iOS uses Safari → Share → Add to Home Screen. The service worker caches the app shell and offline fallback, never API responses. Sign in and earnings require a connection; admin is not cached.
- **Test checkout:** use the prefilled test card or any plausible test card number, `MM/YY` expiry and 3–4 digit security code. The confirmation and tracking page read the saved order. A test order creates a customer and clears the matching saved cart. **No funds are transferred.** The confirmation link contains a signed order receipt; the account lookup requires the order’s email and number. Public storefront state omits orders, customers, carts, messages, subscribers and integration credentials.
- **Admin:** overview, orders, products, inventory, customers, discounts, affiliate records, storefront copy, integration status and settings. Edit a product, save, reload and check that the change persists. Inventory edits are saved to the server; orders decrement stock, fulfillment records tracking, and a full remaining refund restores bundle components. Partial refunds do not restock. Contact messages and newsletter signups are saved and shown in Customers. No email is sent. Save failures show an error instead of a success message.
- **Private admin:** sign in at `/admin`. The server protects admin data, inventory, orders, uploads, settings, reset and MCP endpoints with a signed, HttpOnly, SameSite cookie. Mutations require a session-bound CSRF token; production cookies also require HTTPS. Failed sign-ins and order lookups are rate-limited by connection address. The storefront remains public. This is a single-owner admin, not a multi-user roles system.
- **Homepage editor:** open `/admin/editor` after signing in. Edit the hero headline, description, button label and featured product; show, hide and reorder homepage sections; choose Obsidian, Graphite or Espresso and customize individual colors; upload wordmark and icon logos; and manage up to six announcements. Draft changes update the isolated desktop/mobile iframe without saving to the live storefront. **Publish changes** saves the draft; leaving or reloading discards unpublished edits. Undo and redo apply to draft edits. Only the hero has inline content editing: other sections are toggled/reordered here, and products and bundles are edited in the existing admin. Announcements cannot be reordered.
- **Logos and announcements:** wordmark and icon uploads accept PNG, WebP or JPG up to 3 MiB. Files are saved immediately on upload, but the live site uses them only after publishing the draft. Restoring the original logo is also a draft change. Resetting preview data restores the original logos without deleting uploaded files. Announcements allow up to 160 characters each and a 3–30 second rotation interval (default 6). Rotation pauses on hover or keyboard focus and respects reduced-motion preferences; visitors can also select an announcement manually. The first enabled message is the fallback when reduced motion is requested.
- **Reset:** Admin → Settings → **Reset preview data**, or an authenticated `POST /api/reset`. This restores the seed catalog, historical stock, original homepage settings and no orders/customers/messages. It does not affect Shopify. **Back up first when using a live store.**

## Deploy on Render

[render.yaml](render.yaml) is a starting configuration for **one paid Render web service with a persistent disk**. Render’s free web instances have ephemeral filesystems and can spin down, so they are not suitable for keeping this store’s orders.

1. Put this project in a private Git repository and create a Render Blueprint from it. The Blueprint uses [Dockerfile](Dockerfile), a Starter plan, one instance, the Oregon region, a 1 GB disk mounted at `/var/data`, and manual deploys. Check current plan pricing and availability in Render before ordering. Change the region if needed.
2. Run `npm run admin:password` locally. When Render asks for the two secret values, enter the generated `FORGE_ADMIN_PASSWORD_HASH` and `FORGE_SESSION_SECRET`. Keep the username `admin` or update `FORGE_ADMIN_USER` too. Do not commit the generated values.
3. Deploy and wait for `/api/health` to return `{"ok":true,...}`. Render provides HTTPS at the service URL. Check the storefront, sign in at `/admin`, change a setting, reload, and confirm it survives a redeploy. The disk holds the JSON database and logo uploads; a deploy replaces the app but not that disk.
4. To use your own domain, add it in Render and follow its DNS instructions. Set the store’s contact email and confirm policy copy before launch. **No hosting account, domain, or deployment is included in this workspace.**

The container runs as the non-root `node` user and binds to `0.0.0.0:$PORT`. Keep **one instance** while using the JSON store: concurrent writers are not coordinated. Render disk services restart during redeploys. The server uses the connection address for rate limits, so if you put a proxy in front of it, configure trusted forwarding and adjust that logic. There is no built-in TLS termination or automatic backup rotation; Render provides HTTPS and disk snapshots on paid services.

### Backups and restore

With the server idle, run `npm run backup -- <destination>` locally, or in the Render service shell with `MERIDIAN_DATA_DIR=/var/data`. The backup copies the database and logo uploads into a timestamped folder; keep backups somewhere other than the disk. To restore, stop the service, replace `/var/data/store.json` and `/var/data/uploads/` with the backup, then restart. Render’s disk snapshots are a separate recovery option. Resetting the store is destructive and does not remove uploaded files.

## Data and verification boundaries

| Data | Source / status |
| --- | --- |
| Product titles, prices, options, descriptions, instructions, ingredients, images | Public Shopify products feed and original product media from [forgehaircare.store](https://forgehaircare.store/products.json?limit=250), captured December 24, 2026. Saved in [forge-catalog.json](data/forge-catalog.json). |
| Stock seed: spray 5, powder 9, clay 7 | Historical quantities from the owner brief, saved in [forge-inventory.json](data/forge-inventory.json). **Not verified live inventory.** Bundle availability is calculated from components. SKU values were not available in the public feed. |
| Policies, contact details, brand assets, original layout | Captured from the live storefront and theme. The preview is a new implementation, not a pixel-identical Shopify theme clone. Shipping and refund copy is condensed/paraphrased from the December 22, 2026 policy pages; verify final legal copy before launch. |
| Affiliates | Owner brief only; eligibility and payout terms unverified. |
| XMAS10 | Public Instagram promotion through December 25 at 11:59pm ET, cannot be combined. **Not implemented** as a checkout code. |
| Reviews | None invented. No review data was found on the original storefront. |

Original live storefront: https://forgehaircare.store (the spelling `forgeharcare.store` does not resolve). **The original Shopify store was not modified.**

## Live checkout integrations

Live checkout requires `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `EASYPOST_API_KEY`, `RESEND_API_KEY`, and **Stripe enabled in Admin → Integrations**. Without all of those, the storefront stays in preview mode and checkout remains simulated. The default public URL is `https://forgehaircare.store`; `FORGE_PUBLIC_URL`, `FORGE_EMAIL_FROM`, and `FORGE_REPLY_TO` override the receipt origin and email sender/reply-to. See [.env.example](.env.example) and [render.yaml](render.yaml). Keep the server at **one instance**, and use a private repository: the JSON store has no multi-instance locking.

- **Checkout:** the server revalidates the cart, discount and stock, requests a USPS Ground Advantage quote from EasyPost, and creates a Stripe Checkout Session for the exact order snapshot. The browser redirects to Stripe; no card details reach Forge. The order is reserved and awaits payment until Stripe confirms the session amount, currency, mode and order ID. A paid order updates customer totals, discount usage and affiliate commission once. **Reservations do not expire automatically.** The storefront keeps its cart until payment is confirmed.
- **Shipping estimates:** the default origin is Monroe, CT 06468 (`1 Test Street`), with an 8 × 6 × 4 in carton and 12 oz default per product unit. Individual product shipping weight and carton dimensions can be edited in Admin → Products. These are **estimates to confirm before fulfilling orders**, not measured weights or a guarantee of carrier delivery dates. Only U.S. addresses and USPS Ground Advantage are offered. **No carrier label is purchased**; add tracking in the order after payment.
- **Stripe webhook:** add an endpoint at `https://forgehaircare.store/api/webhooks/stripe` for `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `charge.refunded`, and `charge.refund.updated`. Store its signing secret as `STRIPE_WEBHOOK_SECRET`. The webhook verifies the raw body signature, confirms payment idempotently, and records succeeded refunds. Receipt refresh also reconciles pending payments with Stripe. An order with a pending payment cannot be fulfilled or refunded.
- **Emails:** Resend sends the paid-order receipt and a separate shipping email with tracking. Resend must have a verified sending domain. Failed sends are recorded in the order and can be retried in Admin → Orders; retries use a stable idempotency key. A paid order is not rolled back if an email fails.
- **Refunds and fulfillment:** Admin → Orders → Refund through Stripe requests a refund against the PaymentIntent. The full remaining amount restocks bundle components once when restock is selected; partial refunds do not restock. Stripe webhooks update pending refunds. Fulfillment records tracking and attempts the shipping email. Check the order timeline and email status after each action.
- **Legacy automatic affiliate transfers:** affiliates with an existing connected Stripe account still transfer commission from the platform balance using the order’s Stripe charge as `source_transaction`, with an idempotency key per order. The ledger records the transfer reference. Transfers are retried on receipt refresh or webhook redelivery if they fail; the platform covers Stripe fees and refunds. Refunds do not currently claw back a commission already transferred. New invites use manual Venmo reminders and no longer start Stripe onboarding; connected affiliates can also receive a Venmo reminder, so check the ledger before paying manually. The legacy Connect API routes remain available.
- **Reset:** live Stripe orders block reset with `409` to protect payment history. Back up the store first. The preview reset is still available when no live Stripe orders exist.

Historical Shopify orders and customers were not imported. EasyPost is used for quotes only, not label purchase or automatic fulfillment. The JSON database is a single-process store, not a multi-instance database. The MCP endpoint is private behind the admin session but is not a separate integration API. Shopify remains a separate preview integration.

The storefront is a new dark design using the original FORGE logo, bundled font, product photos and brand voice. It retains the original hero headline and product-first structure, with a new routine quiz, routine steps, featured bundle, FAQ and newsletter. The original Instagram and TikTok links and contact email are preserved; no founder photos or new ingredient claims were added.

## API and tests

The server ([server.mjs](server.mjs)) serves the built site and saves `store.json` in `MERIDIAN_DATA_DIR` (default `data/`). Pricing, cart validation, stock and refunds live in [engine.js](src/engine.js). REST endpoints include `/api/products`, `/api/quote`, `/api/checkout`, `/api/orders`, `/api/orders/:id`, `/api/carts`, `/api/subscribers`, `/api/messages`, `/api/state`, `/api/auth/session`, `/api/auth/login`, `/api/auth/logout`, `/api/order-lookup` and `/api/mcp` (JSON-RPC). `/api/state` returns public data unless signed in; its PUT is an authenticated whole-store write. `POST /api/uploads/logo` accepts raw image bytes and returns a local `/uploads/` URL; the server checks the file signature and size independently of the browser picker.

```powershell
npm test
$env:FORGE_TEST_USER = 'admin'
$env:FORGE_TEST_PASSWORD = '<your preview password>'
node tests/e2e.mjs
node tests/editor.mjs
node tests/production-smoke.mjs
```

- Unit tests cover catalog seed, bundle stock, duplicate mix-and-match, invalid carts, affiliate discounts, shipping threshold, refunds and discount expiry/caps, homepage settings validation, preview isolation and section-order preservation, password hashing, sessions, CSRF, receipts, rate limits and public-data allowlists.
- The commerce browser regression requires the running preview, **resets it**, places a test order, verifies stock/commission, tracking, admin fulfillment/refund, product create/edit, inventory, discount and settings persistence, contact messages, reset and mobile navigation. It signs in when test credentials are provided.
- The editor browser regression requires the running preview and **resets it**. It checks grayscale admin styling, announcement rotation/manual controls/hover/focus/reduced motion, draft preview, undo/redo, explicit publish and reload, section reorder/hide, theme/colors, logo uploads and rejection of invalid/oversize files, and mobile layout.
- Both browser regressions use the installed Chrome executable; adjust that path on another machine. They are separate from `npm test` and are not suitable for a live store because they reset data.
- The production smoke test starts the server in production mode on a temporary port and data directory. It checks fail-closed startup, Secure cookies, CSRF, public-data boundaries, signed receipts, order lookup, private affiliate scoping, Venmo due/payout status, PWA assets, logout and persistence across a restart. It does not reset preview data. The affiliate unit tests use a fake email provider; they do not send a real reminder. Live reminders require email enabled in Admin → Integrations and a configured Resend key.
- Source captures and preview screenshots are in the sibling `research/` folder. The Docker image has not been built on this machine (Docker is not installed); production-mode and persistence checks can be run directly with Node.
