# K2K Inventory Admin Panel — Comprehensive Performance Audit and Optimization Architecture

**Audit Date:** 2026-12-16  
**Optimization Execution Date:** 2026-12-16  
**Repository:** `k2k_inventory` (`client/` + `server/`)  
**Git Branch / HEAD:** `main` @ `bb35f73` (`feat: add admin customer management and order tracking views`)  
**Implementation Status:** Core Phases 1–4 + code cleanup implemented across `client/`, `server/`, `firestore.indexes.json`, and automated test suites; verified with Vite production build, TypeScript, ESLint, 129 client Vitest tests, and 105 server `node --test` tests. See **Section 20** for exact implemented changes and measured before/after metrics.

---

## 1. Executive Summary

> [!IMPORTANT]
> **Post-Audit Optimization Update (2026-12-16):** Core code optimizations across **Phases 1–4** and hot-path **Phase 5 cleanup** have been **implemented and verified**. Primary entry JS dropped from **585.19 KB gzip (`2.23 MB` raw, 1 chunk)** to **85.88 KB gzip (`269.25 KB` raw across 71 JS chunks)**, `/admin/login` initial JS dropped to **140.49 KB gzip (`-76.0%`)**, direct client `firebase/firestore` SDK usage was eliminated, dynamic `xlsx`/`firebase/storage`/`firebase/analytics` splitting was verified with **0 Rollup warnings**, and all tests pass (**129/129** client Vitest, **105/105** server `node --test`, **0** ESLint errors). See **Section 11 (`Status` column)**, **Section 14 (`Phase Status`)**, **Section 19 (remaining online/deployment tasks)**, and **Section 20 (full implementation & measurement log)**.

### Initial Audit Diagnosis (`bb35f73` Baseline)
The K2K Inventory Admin Panel (`React 19.1` + `Vite 6.2.6` SPA) backed by `server/` (`Express 5.1` + `firebase-admin 13.2.0` on Cloud Run) suffered from slow initial load, slow route transitions, and sluggish analytical and operational views due to **five compounding architectural bottlenecks**:

1. **Monolithic Initial Frontend Bundle (Measured):** `client/dist/assets/index-COnIsuRe.js` is **2,225,357 bytes (2,173.20 KB)** raw (**585.19 KB gzip**, **477.44 KB brotli**) delivered as a single JavaScript entry chunk because `client/src/App.tsx:1-27` statically imports all 24 route components, `client/vite.config.ts:17-35` defines no `manualChunks`, 6 modules statically import `xlsx` + `file-saver`, and `client/src/services/firebase/firebase.ts:2-27` eagerly initializes `firebase/analytics`, `firebase/firestore`, and `firebase/storage` alongside `firebase/auth`. Meanwhile, **31 of 46** packages in `client/package.json` `dependencies` (and `@tailwindcss/vite`, a build plugin) have zero runtime imports in `client/src/`.
2. **Serial Blocking Auth Gate + Cloud Run Cold Starts (Code-Confirmed + Config-Measured):** `client/src/context/AdminContext.tsx:68-163` holds `status === "loading"` while waiting sequentially for Firebase `onAuthStateChanged` (`IndexedDB` + token check) and `POST /api/auth/admin/login`, while `client/src/utils/ProtectedRoute.tsx:13-19` blocks the entire UI tree until that roundtrip finishes. In `server/deploy.inventory.backend.testing.ps1:118`, Cloud Run scales to `--min-instances=0`, adding container cold-start latency directly onto first paint after login. Three child pages (`AdminOrders.tsx`, `AdminOrderDetails.tsx`, `CustomerDetailsPage.tsx`) also attach redundant `onAuthStateChanged` listeners inside `<ProtectedRoute>`.
3. **"God Endpoint" Full-Collection Dashboard Scan (`GET /api/dashboard/stats`) (Code-Confirmed):** `server/routes/dashboard.js:59-117` executes unbounded full-collection scans on `orders`, `users`, and `products`, plus an **N+1 subcollection fan-out** reading `products/{id}/variants` for every product. It reads the entire `users` collection purely to count `usersSnapshot.size` (`dashboard.js:60,408`) and returns 20+ mixed metrics in one payload. Unrelated pages—including `AdminProducts.tsx:91-94` (just to show an out-of-stock count) and `FinanceAnalysis.tsx:115-210` (which calls `/dashboard/stats` alongside raw `/variants` and `/orders`)—re-trigger this heavy endpoint.
4. **Unbounded Endpoints, Missing Pagination, and Client/Server N+1 Loops (Code-Confirmed):** Core operational endpoints—`GET /api/orders`, `GET /api/admin/users`, `GET /api/variants`, `GET /api/products`, `GET /api/categories/:id/products`, `GET /api/admin/vendors/export`, `GET /api/admin/procurements`, and `GET /api/admin/reports/invoices`—return unpaginated collections or perform sequential N+1 Firestore reads per order, item, category, or product. In particular, `VariantController.getVariantById` (`server/controllers/VariantController.js:141-163`) reads the **entire `collectionGroup('variants')`** and searches in memory with `.find()`, while `AdminCombos.tsx` + `adminComboService.ts` bypass the backend to query `products` and every `products/{id}/variants` subcollection via the client Firestore SDK (`getDocs`).
5. **Redundant Fetches, Render-Loop Recomputations, and Un-Memoized Heavy Charts/Tables (Code-Confirmed):** `FinanceAnalysis.tsx:541-680` calls `filterDataByDateRange(...)` **8 times per render** without memoization and performs $O(O \cdot I \cdot V)$ nested `.find()` matching; `VariantDetailsPage.tsx:145-175` refetches all product variants on `visibilitychange`, `window.focus`, and after mutations; `AdminOrders.tsx:230` and `AdminOrderDetails.tsx:256` invoke `orderApi.refreshInventoryAfterCancellation()`, which sequentially fetches and discards variant arrays (`orderApi.ts:143-167`).

Addressing these issues across six non-disruptive phases (without adding new databases, collections, or background queues, and while preserving every stock transaction, Shadowfax state machine, GST calculation, and storefront contract) is projected to eliminate redundant Firestore reads by **70–95%** on hot admin paths, reduce initial parsed JS downloaded on `/admin/login` and `/admin/dashboard` by **>60%**, and cut per-page API fan-out to 1–2 bounded requests.

---

## 2. Audit Scope and Methodology

### 2.1 Constraints Respected
- Audited exclusively inside `c:\Users\Debarati\k2k_inventory`; no edits to UniVillage Storefront or external repositories.
- Zero modifications to source files, package manifests, configurations, Vite dist artifacts, Git history, or Firestore data.
- Zero new infrastructure components introduced (no Redis, Elasticsearch, new Firestore collections, or separate worker queues proposed in the core roadmap; existing Express + Firestore + Firebase Auth + Firebase Storage + Vite React stack preserved).
- Evidence strictly classified into **Measured Findings**, **Code-Confirmed Inefficiencies**, and **Suspected Bottlenecks Requiring Runtime Verification**.

### 2.2 Inspection Coverage & Verification Commands
- **Directly Inspected Files:** **139 files** read directly via targeted file inspection:
  - **7 root configs & build/doc records:** `package.json`, `firebase.json`, `deploy.ps1`, `vite_build.txt`, `vitest_results.txt`, `CODEBASE_STATE_AND_STASHED_CHANGES.md`, `README.md`.
  - **81 client files:** 10 config/build files (`package.json`, `vite.config.ts`, `index.html`, `vitest.config.ts`, `tsconfig.app.json`, `nginx.conf`, `Dockerfile`, `Dockerfile.release`, `firebase.json`, `netlify.toml`), 11 entry/context/utility files, 14 API/Firebase service files, 25 shared/admin components, and all 21 page modules under `client/src/pages/admin/`.
  - **51 server files:** 9 config/entry/deploy/script files, 2 auth/admin middleware files, all 14 route modules, 12 non-empty controllers (`dashController.js` verified as `0` bytes), and 14 service modules.
- **Programmatic Repo-Wide Scans (Read-Only):**
  - Dependency usage audit against all **83** `client/src/` files and **64** `server/` JS files.
  - Complete Firestore SDK callsite inventory across `server/` and `client/src/`.
  - Byte/gzip/brotli measurement of existing `client/dist/` build artifacts via Node `zlib`.
  - Read-only port/process inspection confirming no active local Vite/Express server (`5173`, `8080`, `5567`, `5568`).
  - Existing automated test verification (`npm --prefix client test` and `npm --prefix server test`).

### 2.3 Implemented vs. Claimed Capabilities Matrix
Inspection revealed discrepancies between `README.md` documentation and actual implemented code:

| Area | Claimed in `README.md` / `package.json` | Actually Implemented in Repository | Source Evidence |
|---|---|---|---|
| **State Management** | Redux Toolkit (`@reduxjs/toolkit`, `react-redux`) | **React Context (`AdminContext`) + local `useState` only**; Redux packages have 0 imports | `client/src/context/AdminContext.tsx`, `client/package.json:32,54` |
| **Charting Libraries** | ApexCharts (`apexcharts`, `react-apexcharts`) & Chart.js | **Recharts 3.1.2 only**; ApexCharts and Chart.js have 0 imports | `AdminDashboard.tsx:12-23`, `FinanceAnalysis.tsx`, `ProductAnalysis.tsx` |
| **UI Component Libraries** | Material-UI (`@mui/*`), Shadcn/ui (`@radix-ui/*`), Framer Motion | **Tailwind CSS v4 + Headless UI (`@headlessui/react`) + native HTML**; MUI, Radix, CVA, Framer Motion have 0 imports | `client/package.json:18-63`, `ProductFormModal.tsx`, `ComboFormModal.tsx` |
| **Forms & Validation** | `react-hook-form` + `@hookform/resolvers` + `zod` | **Controlled React state + custom imperative validation** | `AdminLogin.tsx`, `AdminVendors.tsx`, `ProductFormModal.tsx` |
| **Client/Server PDF** | `pdfkit` in client, `jspdf` + `jspdf-autotable` in server | **Server-side `pdfkit` only** (`invoicePdf.js`); `jspdf*` and client `pdfkit` have 0 imports | `server/services/invoicePdf.js:4`, `client/package.json:45` |
| **Payments (Razorpay)** | Membership workflow integration | **Read-only metadata display** (`membershipPaymentId`, `membershipRazorpayOrderId`, `membershipRefundReview`) populated externally by Storefront; no Razorpay SDK or payment route in `k2k_inventory` | `membershipController.js:136-162`, `MembershipMembers.tsx:92-99`, `CustomerDetailsPage.tsx` |
| **Shadowfax Integration** | Shipment booking, webhooks, tracking | **Storefront proxy delegation:** Admin backend proxies `POST /api/orders/:orderId/status` (`processing`) and `POST /api/orders/:orderId/track/refresh` to Storefront `/api/logistics/orders/:id/*`; Shadowfax webhooks and credentials live in Storefront | `server/services/processingShipment.js:6-52`, `server/services/orderMilestones.js:4-25` |
| **Traceability Admin API** | Integrity & code registry endpoints | **Backend implemented and mounted** under `/api/admin/traceability/*`, **no Admin UI routes exist yet** | `server/routes/adminRoutes.js:24-57`, `server/controllers/traceabilityAdminController.js`, `client/src/App.tsx` |
| **Admin Signup UI** | Admin signup flow | **Implemented on `/admin/signup`**, though backend `POST /api/auth/admin/signup` requires existing admin auth (`[firebaseAuth, requireAdmin]`), making self-signup fail unless already logged in as admin | `App.tsx:51`, `AdminSignupLogin.tsx:73-91`, `authRoutes.js:8` |

---

## 3. Existing System Architecture

### 3.1 Stack Overview
- **Frontend (`client/`):** React `19.1.0`, TypeScript `5.8.3`, React Router DOM `7.5.0`, Axios `1.8.4`, Firebase Web SDK `11.6.0` (Auth, Firestore, Storage, Analytics), Recharts `3.1.2`, Datepicker `8.4.0`, `xlsx` `0.18.5` + `file-saver` `2.0.5`, React Toastify `11.0.5`, three icon sets (`react-icons`, `lucide-react`, `@heroicons/react`), Tailwind CSS `4.1.4`.
- **Hosting / Serving Configs (`client/` & root):** Root `firebase.json` serves `client/dist` (`Cache-Control: immutable` on `/assets/**`, `no-cache` on `/index.html`); `Dockerfile.release` + `client/nginx.conf` serves static files on port `8080` (`try_files`) for container deployment via `deploy.ps1`; `client/netlify.toml` provides SPA redirect fallback.
- **Backend (`server/`):** Node `20-alpine` (`Dockerfile`), Express `5.1.0`, `firebase-admin` `13.2.0`, `cors` `2.8.5`, `multer` `2.0.1`, `pdfkit` `0.17.2`, `axios` `1.8.4`, `uuid` `11.1.0`. Deployed on Cloud Run (`--min-instances=0`, `--max-instances=1` testing, `512Mi` RAM, `1` vCPU, `--cpu-throttling`, `--startup-cpu-boost` per `server/deploy.inventory.backend.testing.ps1:118-123` and `server/cloudrun.inventory.testing.yaml:11-31`).

### 3.2 Complete Data Flow Architecture

```mermaid
flowchart LR
  Admin["Admin Browser\n(React 19 SPA - 2.23 MB Monolith)"]
  FBAuth["Firebase Authentication\n(ID Token + Custom Claims)"]
  FBStore["Firebase Storage\n(Category Images & Order Invoices)"]
  DirectFS["Direct Client Firestore SDK\n(Combos CRUD & Product Picker)"]
  API["K2K Inventory Express API\n(Cloud Run 512Mi / 1 vCPU / min=0)"]
  Firestore[("Cloud Firestore\norders, users, products, variants,\ncategories, combos, vendors, procurements,\nstockBalances, stockMovements, membership*,\ncatalog_manifest, productCodes, admin")]
  Storefront["UniVillage Storefront Service\n(/api/logistics/orders/* -> Shadowfax 360)"]

  Admin -- "1. Sign-in & Token Refresh" --> FBAuth
  Admin -- "2. POST /api/auth/admin/login + API calls\n(Authorization: Bearer ID Token)" --> API
  Admin -- "3. Direct Combo / Product-Variant Reads & Writes" --> DirectFS
  Admin -- "4. Direct Category Image Upload\n(uploadBytes / getDownloadURL)" --> FBStore
  DirectFS --> Firestore
  API -- "5. verifyIdToken() + optional admin/{uid} fallback" --> FBAuth
  API -- "6. Queries, N+1 Loops, Transactions, PDF Uploads" --> Firestore
  API -- "7. Invoice PDF upload (file.save)\non status=delivered" --> FBStore
  API -- "8. Forward Bearer Token for AWB Booking\n& Refresh Tracking (timeout 15s-40s)" --> Storefront
```

### 3.3 Core Data & State Lifecycle
1. **Authentication:** Firebase Auth persists session in browser IndexedDB. `AdminContext` attaches `onAuthStateChanged` (`client/src/context/AdminContext.tsx:153`), sets `status="loading"`, and executes `POST /api/auth/admin/login` (`authApi.ts:26`) before unlocking `<ProtectedRoute>`.
2. **Authorization:** Every protected API attaches Firebase ID token via Axios request interceptor (`client/src/services/api/api.ts:21-38`). Backend runs `firebaseAuth` (`auth.verifyIdToken`) followed by `requireAdmin` (`server/middleware/requireAdmin.js:4-29`), checking `isAdmin === true || role === 'admin'` claims with Firestore `admin/{uid}` fallback. Note: Axios `401` retry calls bare `axios(originalRequest)` (`api.ts:73`), bypassing `api` instance interceptors.
3. **Consistency-Critical Domain Workflows:**
   - **Shared Stock Source of Truth:** Warehouse procurements (`procurements` -> `warehouseStockService.postMovement` -> `stockBalances` + mapped variant `units_in_stock`), Ghee/Mustard Oil production lots (`stockMovements`), standalone variants (`products/{id}/variants`), and combos (`combos`) reconcile in Firestore transactions (`checkoutStockService.js`, `warehouseStockService.js`, `orderController.js`).
   - **Order & Fulfillment Lifecycle:** Online & offline/admin orders enforce 5-stage progress (`placed -> processing -> shipped -> out for delivery -> delivered`), server-owned timestamps, Shadowfax delegation via Storefront on `processing`, atomic carrier-stage rejection (`orderMilestones.js`, `orderController.js:236-245`), idempotent restocking (`restocked` boolean + `stockMovements` idempotency key), and invoice GST computation (`invoicePdf.js`).

---

## 4. Current Performance Baseline

Because no live Express backend (`5568`/`8080`), Storefront mock (`5567`), or Chrome DevTools / Cloud Run runtime trace was active during this read-only audit, metrics below are strictly separated by evidence tier.

### 4.1 Measured Performance Findings (Repository & Build Artifacts)

| Metric | Measured Value | Evidence Source |
|---|---|---|
| **Production JS Entry Chunk (`client/dist`)** | **2,225,357 bytes (2,173.20 KB)** raw; **599,236 B (585.19 KB)** gzip; **488,898 B (477.44 KB)** brotli | `client/dist/assets/index-COnIsuRe.js` (read-only measurement via Node `zlib`) |
| **Production CSS Bundle (`client/dist`)** | **108,725 bytes (106.18 KB)** raw; **17,372 B (16.96 KB)** gzip; **13,664 B (13.34 KB)** brotli | `client/dist/assets/index-BUI2tvAL.css` |
| **HTML Entry (`client/dist/index.html`)** | **480 bytes** raw; **308 B** gzip; **189 B** brotli | `client/dist/index.html` |
| **Previous Recorded Vite Build Log** | `3,178 modules transformed` -> single chunk `2,166.61 kB │ gzip: 592.56 kB`; 1 Rollup chunk-split warning (`variantApi.ts`); build time `1m` | `vite_build.txt:3,11-26,33` |
| **Number of JS Chunks Emitted** | **1** JS bundle (zero code-split route/vendor chunks) | `client/dist/assets/` directory + `App.tsx` |
| **Invoice Logo Static Asset (`server/`)** | **899,292 bytes (878.2 KB)** embedded per generated PDF | `server/assets/univillage-logo.jpeg` (`invoicePdf.js:432`) |
| **Unused Production Packages (`client/`)** | **31 of 46** deps unimported in `client/src/` (+ `@tailwindcss/vite` in `dependencies` vs `devDependencies`) | Programmatic scan of `client/package.json` vs `client/src/` |
| **Unused Production Packages (`server/`)** | **4 of 12** deps unimported (`firebase`, `jspdf`, `jspdf-autotable`, `nodemon`) | Programmatic scan of `server/package.json` vs `server/**/*.js` (`Dockerfile:7` runs `npm install --omit=dev`) |
| **Bundled `node_modules` Footprint** | `react-icons` (84.2 MB), `@firebase`+`firebase` (90.0 MB), `lucide-react` (32.3 MB), `date-fns` (22.1 MB), `xlsx` (7.3 MB), `recharts` (5.3 MB), `react-datepicker` (2.8 MB) | On-disk `client/node_modules` scan |
| **Client Unit Tests (`vitest run`)** | **5 files, 122 tests passed**, `0` failed, **1.58 s** total (note stderr from `orderApi.ts:157` in `shipment.test.ts`) | `npm --prefix client test` run during audit |
| **Server Unit Tests (`node --test`)** | **3 files, 10 suites, 95 subtests passed**, `0` failed, **4.29 s** (`4291.88 ms`) | `npm --prefix server test` run during audit |

### 4.2 Code-Confirmed Request, Query & Render Inefficiencies (Deterministic Multipliers)

*(Let $P$ = products, $V$ = variants, $O$ = total orders, $O_r$ = orders in date range, $U$ = total users, $C$ = categories, $M$ = category product memberships, $B$ = coupon batches, $I$ = line items per order.)*

| Route / Operation | API Calls on Mount | Firestore Reads per Visit (Code-Confirmed) | Client JS Complexity / Waste |
|---|---|---|---|
| **App Bootstrap (`/admin/*`)** | 1 blocking auth verify (`POST /api/auth/admin/login`) | 0 (if custom claims present) or **1** (`admin/{uid}`) + possible Cloud Run cold start | Blocks entire `<ProtectedRoute>` tree (`ProtectedRoute.tsx:13-19`) |
| **`/admin/dashboard`** | 1 (`GET /api/dashboard/stats?startDate&endDate`) | $O + U + P + P\text{ subcollection queries }(+V\text{ docs})$ | Chained 2-step `useEffect` delays fetch by 1 render (`AdminDashboard.tsx:61-88`); `console.log` payload dump |
| **`/admin/products`** | **3** (`categories`, `products`, **`dashboard/stats`**) | $C + (P + P\text{ variant subcollections}) + (O + U + P + P\text{ variant subcollections})$ — **double full catalog + variant scan!** | Discards entire `dashboard/stats` payload except `outOfStockVariants.length` (`AdminProducts.tsx:93-99`) |
| **`/admin/finance`** | **4–5+** (`categories`, `variants`, `orders`, + **1–3+ `dashboard/stats`**) | $C + (P + P\text{ sequential variant queries}) + O + \text{profiles} + k \times (O + U + P + P\text{ variant queries})$ | `filterDataByDateRange()` called **8× per render** (`FinanceAnalysis.tsx:541-680`); $O(O \cdot I \cdot V)$ `.find()` loop (`FinanceAnalysis.tsx:224`) |
| **`/admin/product-analysis`** | **2–3** (`categories` + `dashboard/stats`) | $C + (O + U + P + P\text{ variant queries})$ | `new Date()` recreated inline on every render (`ProductAnalysis.tsx:41`) |
| **`/admin/out-of-stock`** | **2** (`products` then sequential `variants`) | $2P + 2P\text{ variant subcollections (parallel + sequential)}$ | Sequential `await` waterfall (`OutOfStockPage.tsx:23-27`), `console.log` inside `.map()` row render (`line 183`) |
| **`/admin/orders`** | **1** (`GET /api/orders`) | $O + \lceil \text{distinctOwners}/100 \rceil$ batched profile reads (`customerIdentity.js:30`) | Unpaginated full order payload + client filtering + renders every row & `Tooltip`/`ShipmentSummary` at once; cancellation runs $1 + |I|$ extra sequential HTTP fetches discarded (`orderApi.ts:143-167`) |
| **`/admin/orders/:orderId`** | **1 + $U_p$** (`GET /orders/:id` + up to $U_p$ client `productApi.getProductById` if no image) | $1\text{ order} + 1\text{ user} + |I_{\text{missing}}|\text{ un-deduplicated product reads}$ | Redundant `onAuthStateChanged`; status change increments `statusRevision` remounting `DeliveryTracking` |
| **`/admin/customers`** | **1** (`GET /api/admin/users?view=customers`) | $U$ docs + $\lceil U/100 \rceil$ `auth.getUsers` calls (`adminController.js:26-27`) | 3 un-memoized `customers.filter(...)` KPI passes + full array sort per render (`AdminCustomers.tsx:117-256`) |
| **`/admin/customers/:id`** | **2 + $U_p$** (`GET /admin/customers/:id` -> `GET /membership/user/:id` -> sequential `getProductById` loop) | $1\text{ user} + 2\text{ order queries} + (\sum I)\text{ product reads} + 1\text{ redundant user doc read}$ | Sequential waterfall + un-deduplicated product lookups (`adminController.js:139` & `CustomerDetailsPage.tsx:209`) |
| **`/admin/membership`** | **2+** (`GET /membership` + `GET /admin/users`; clicking Coupons triggers `/membership/coupons`) | $(M_{\text{plans}}) + U$ docs (discards non-members client-side!) | Eagerly loads `/membership` plans even on default `"members"` tab; 4 `.filter()` KPI passes per render |
| **`/admin/combos`** | **2 + Direct SDK** (`getCombos`, `/combo-availability`, **direct Firestore `getProductsForPicker()`**) | `combos` (projected) + `stockBalances` + `getAll(variants)` + client-side $P + P\text{ variant subcollections}$ | Bundles entire `firebase/firestore` Web SDK solely for `AdminCombos` picker & combo writes |
| **`/admin/reports`** | **1** (`GET /api/admin/reports/invoices?startDate=2025-09-01&endDate=...`) | $O_r + 2 \times O_{r,\text{delivered}}$ sequential single-doc reads (`users` + `addresses`) | Default `startDate` hardcoded to `"2025-09-01"` (`Reports.tsx:47`), scanning growing history every mount |
| **`/admin/variants/:id` & Edit** | **2–4+** | Sequential `product` then `variants`; **`getVariantById` scans entire `collectionGroup('variants')`** | Refetches on every `visibilitychange`, `window.focus`, and `setTimeout(..., 500)` (`VariantDetailsPage.tsx:145-220`) |

### 4.3 Suspected Bottlenecks Requiring Runtime Verification
The following metrics **cannot** be observed statically without running the client/server against live Firestore/Cloud Run telemetry:
- Initial TTFB, FCP, LCP, TTI, and hydration timings under real browser network conditions (including Cloud Run cold-start duration vs. warm `POST /api/auth/admin/login`).
- Actual live Firestore collection cardinalities ($O, U, P, V, \text{procurements}, \text{stockMovements}$) and billed read counts in `testing` (`univillage-testing-a640c`) and `production`.
- Live Express endpoint P50/P95 response times and Cloud Run CPU throttling impact during `pdfkit` invoice generation (`899 KB` JPEG decoding + PDF layout) or `/api/dashboard/stats`.
- Real React Profiler commit durations and heap usage with production order/customer volumes in `AdminOrders`, `AdminCustomers`, and `FinanceAnalysis`.
- Upstream Storefront + Shadowfax 360 latency on `POST /orders/:id/status` (`processing`) and `POST /orders/:id/track/refresh` (currently given 20s–40s timeouts).

---

## 5. Root-Cause Analysis

```mermaid
flowchart TD
  Root["Root Performance Causes in K2K Inventory Admin"]
  Root --> C1["1. Monolithic Client Build\n(2.23 MB single JS chunk)"]
  Root --> C2["2. Blocking Cold-Start Auth Chain\n(onAuthStateChanged -> POST /admin/login -> ProtectedRoute)"]
  Root --> C3["3. Analytical Fan-In God Endpoint\n(/api/dashboard/stats full-scans + N+1)"]
  Root --> C4["4. Unbounded Lists & In-Memory Joins\n(Zero pagination + sequential per-doc lookups)"]
  Root --> C5["5. Duplicate Fetches & Render Work\n(Double effects, un-memoized filters, direct Firestore SDK)"]

  C1 --> E1["Slow JS download, parse & compile on every cold load\nincluding 6 pages bundling xlsx + 3 pages bundling recharts\n+ direct firebase/firestore & firebase/storage"]
  C2 --> E2["Blank spinner blocks all routes on startup;\nmultiplied by Cloud Run min-instances=0 cold starts"]
  C3 --> E3["Single visit to /products or /finance reads ALL orders,\nusers, products & variants across Firestore"]
  C4 --> E4["O(O+U+P+V) payload transfers, main-thread table stalls,\nsequential 2*N reads in reports/customer details"]
  C5 --> E5["FinanceAnalysis fires /dashboard/stats 2-3x on mount\nand executes filterDataByDateRange() 8x/render"]
```

---

## 6. Critical Performance Bottlenecks (Deep Dive)

### P0-1: Single 2.23 MB Monolithic JavaScript Bundle
- **Evidence:** `client/dist/assets/index-COnIsuRe.js` = `2,225,357 B` (`585.19 KB` gzip); `vite_build.txt:26` = `3,178 modules`, `2,166.61 kB`; `client/src/App.tsx:1-27` imports all 24 route pages statically; `client/vite.config.ts:17-35` omits `manualChunks`; `xlsx` + `file-saver` are statically imported in `AdminOrders.tsx:14-15`, `AdminCustomers.tsx:13-14`, `OutOfStockPage.tsx:1-2`, `FinanceAnalysis.tsx:13-14`, `Reports.tsx:5-6`, and `vendorApi.ts:2-3`; `firebase.ts:2-27` eagerly initializes `firebase/analytics` (unused), `firebase/firestore` (only needed by `adminComboService.ts`), and `firebase/storage` (only needed by `CategoryForm.tsx`). Also `orderApi.ts:150` dynamically imports `variantApi.ts` even though 7 other statically imported pages import `variantApi.ts` statically (`vite_build.txt:11-20`), negating split savings.
- **Impact:** Every admin login and every cold load downloads, parses, and executes Excel writers (`xlsx`), SVG charting (`recharts`), Firestore client SDK, Storage SDK, Analytics SDK, Datepicker, and all 1,761 lines of `AdminVendors.tsx` before `/admin/login` or `/admin/dashboard` can render.

### P0-2: Blocking Auth Gate Compounded by Cloud Run Cold Start + Middleware Fallback
- **Evidence:** `AdminContext.tsx:68-163` initializes `status="loading"`, waits for `onAuthStateChanged`, calls `adminLogin(idToken)` against `VITE_BACKEND_URL` (`server` deployed with `--min-instances=0` per `server/deploy.inventory.backend.testing.ps1:118`). `ProtectedRoute.tsx:13-19` renders only a full-screen spinner while `status === "loading"`. On the backend, `requireAdmin.js:4-29` skips Firestore ONLY when token custom claims `isAdmin === true || role === 'admin'` are present; otherwise it reads `admin/{uid}` on every API call. Meanwhile `AdminOrders.tsx:125-136`, `AdminOrderDetails.tsx:128-139`, and `CustomerDetailsPage.tsx:144-155` each add duplicate `onAuthStateChanged` listeners inside `<ProtectedRoute>`.
- **Impact:** Adds Firebase SDK init + Cloud Run cold-start + network RTT + token verification latency as a mandatory serial barrier before route mounts or initial API calls can begin.

### P0-3: `/api/dashboard/stats` Full-Collection Scans + N+1 Subcollection Fan-Out
- **Evidence:** `server/routes/dashboard.js:59-117` runs:
  1. `await db.collection("orders").get()` (`line 59`) — reads **every order in history** with no date `where()`, `.select()`, or `_devSeed` exclusion, filtering dates only in JS (`line 157`).
  2. `await db.collection("users").get()` (`line 60`) — reads **every user doc** only to return `totalCustomers: usersSnapshot.size` (`line 408`).
  3. `await db.collection("products").get()` (`line 90`) + `Promise.all(productsSnapshot.docs.map(... .collection("variants").get()))` (`lines 107-117`) — **N+1 subcollection queries** when a single `collectionGroup('variants')` query suffices.
  4. Unconditional 10-line `console.log` dump (`lines 360-369`) + huge combined JSON response (`lines 403-424`).
- **Impact:** Linearly degrades with order and customer growth (`O(O + U + P + V)` reads per call). At 5,000 orders and 2,000 customers, a single dashboard view consumes >7,000+ Firestore reads.

### P0-4: Misuse of `/api/dashboard/stats` on Non-Dashboard Pages & Duplicate Mount Calls
- **Evidence:**
  - `AdminProducts.tsx:91-94` calls `fetchDashboardStats()` in `Promise.all` on mount just to check `dashboardStats.outOfStockVariants.length` (`line 99`)! Since `ProductController.getAllProducts()` (`line 127`) ALREADY runs `attachStockStatusToMany()`, stock counts for every product/variant are already fetched—calling `/dashboard/stats` re-scans all orders, users, products, and variants redundantly!
  - `FinanceAnalysis.tsx` runs **three** mount/reactive effects: Effect 1 (`line 74`) fetches `/categories`; Effect 2 (`line 111`) fetches `/variants` + `/orders` (full raw datasets!) and computes daily revenue trends client-side; Effect 3 (`line 151`) depends on `[loading, allCategories, startDate, endDate, loadDashboardStats]`. When mounting, Effect 2 sets `loading=false` & `startDate`/`endDate` while Effect 1 sets `allCategories` — causing `loadDashboardStats` (`GET /api/dashboard/stats`) to execute **multiple times during initial mount**, duplicating work already downloaded by Effect 2!

### P0-5: Sequential N+1 Firestore Queries on Core Endpoints & Client Loops
- **Evidence:**
  - `VariantController.getAllVariants` (`VariantController.js:94-113`): reads `products`, then runs **sequential `for (const productDoc ...)`** `await productDoc.ref.collection('variants').get()`.
  - `VariantController.getVariantById` (`VariantController.js:141-163`): reads **entire `collectionGroup('variants').get()`** across the whole database and searches linearly with `.find(d => d.id === variantId)`! (Called whenever navigating directly to `/admin/variants/:id` or `/edit` without state.)
  - `reportController.getInvoiceReports` (`reportController.js:116-171`): queries `orders` in date range, discards non-`delivered` in JS (`142-145`), then inside `for (const doc of snapshot.docs)` sequentially awaits `usersCollection.doc(data.userId).get()` (`151`) and `addressesCollection.doc(data.address_id).get()` (`166`) with **no deduplication** or `db.getAll()`. Triggered from `Reports.tsx:47` whose default `startDate` is hardcoded to `"2025-09-01"`, growing monotonically over time.
  - `adminController.getCustomerWithOrders` (`adminController.js:71-166`) & `orderController.adminGetOrderById` (`319-371`): un-deduplicated `db.collection('products').doc(productId).get()` inside `items.map(...)` per item per order (`Promise.all`), followed by sequential client fallback loops `await productApi.getProductById(pId)` in `AdminOrderDetails.tsx:200-226` and `CustomerDetailsPage.tsx:196-221`.
  - `categoryMembershipService.getCategoryProducts` (`60-103`): reads target category, then **all** `categories`, then sequential `for (const memDoc ...)` reading `products/{id}` one-by-one, then calls `attachStockStatusToMany` (which fires N more `variants` subcollection queries!).
  - `productStockService.attachStockStatusToMany` (`productStockService.js:33-50`): N+1 subcollection read (`products/{id}/variants`) for every product on `GET /api/products` and `GET /api/categories/:id/products`.

---

## 7. Frontend Audit

### 7.1 Application Initialization (`App`, `AdminContext`, `ProtectedRoute`, `firebase`, `api`)
- **Static Route Graph (`client/src/App.tsx:1-27`):** All 24 page components load synchronously at initial entry (`AdminLogin`, `AdminDashboard`, `AdminVendors`, `FinanceAnalysis`, `Reports`, `StockManagement`, etc.).
- **Duplicate `<ProtectedRoute>` Nesting (`App.tsx:55-235`):** Parent `/admin` wraps `<Layout />` in `<ProtectedRoute>`, and 16 child routes wrap their page elements in `<ProtectedRoute>` a second time (each subscribing separately to `AdminContext`).
- **Auth Verification Blocking Waterfall (`AdminContext.tsx:59-164`):** `status` starts `"loading"`. Even for a cached Firebase user with valid `isAdmin: true` custom claims in their ID token, `ProtectedRoute` renders `<Loader />` until `POST /api/auth/admin/login` returns over HTTP. Note: keeping backend verification as the authoritative confirmation is critical—optimizing requires reading ID token claims *only as an instant UI gate/hint* or warm background revalidation while server middleware validates the real token on every API call (or keeping login flow fast with non-blocking layout shell + warm backend + claim fast-path).
- **Redundant Page-Level `onAuthStateChanged` Guards:** `AdminOrders.tsx:125-136`, `AdminOrderDetails.tsx:128-139`, and `CustomerDetailsPage.tsx:144-155` subscribe to `onAuthStateChanged(auth, ...)` despite already sitting inside `<ProtectedRoute>`, delaying data fetches by an extra async auth tick (`!isAuthChecked`) and adding duplicate listeners.
- **Axios Interceptor 401 Bug (`client/src/services/api/api.ts:64-78`):** `return axios(originalRequest)` calls global `axios` rather than `api`, losing `baseURL` (`resolvedBaseUrl`), headers, and retry protections if a `401` occurs when `VITE_BACKEND_URL` differs from origin.
- **Eager Unused Firebase SDK Initialization (`client/src/services/firebase/firebase.ts:2-27,48`):** Imports and executes `getAnalytics`, `getFirestore`, and `getStorage` at app startup even though `analytics` has 0 callers, `storage` is used only on `CategoryManagement` (`CategoryForm.tsx`), and `db` is used only on `AdminCombos` (`adminComboService.ts`). Line 48 re-exports `{ doc, getDoc, setDoc, updateDoc }` unused anywhere.
- **Dev Fallback Proxy Timeout Delay (`api.ts:52-62`):** In local `DEV` mode, API calls hit `/api` -> Vite proxy -> `502 x-vite-proxy-error` before failing over to `remoteBaseUrl`.

### 7.2 React Rendering Performance (High-ROI Issues Only)
*(Memoization is recommended ONLY where profiling/complexity analysis shows clear wins—never indiscriminately on small components.)*

- **`FinanceAnalysis.tsx` (Severe Render Overhead):**
  - Lines `541, 557, 567, 574, 584, 597, 619, 644, 680` call `filterDataByDateRange(revenueTrendData, startDate, endDate)` **9 total expressions across 8 distinct card/chart blocks per render** (each iterating `revenueTrendData` and allocating multiple `new Date()` objects!). Wrapping filtered series + aggregate metrics (`total`, `avg`, `peak`, `growth`) in a single `useMemo` cuts 8 passes per render to 1 pass only when `revenueTrendData`/`startDate`/`endDate` change.
  - Lines `222-226`: `variants.find((v) => v.id === variantId)` inside `orders.forEach -> items.forEach` yields $O(O \cdot I \cdot V)$ quadratic work; a `Map(variants.map(v => [v.id, v]))` makes lookup $O(1)$.
- **`ProductAnalysis.tsx` (Unstable Initial Render State):**
  - Line `41`: `const now = new Date()` executes in component body on every render and feeds DatePicker `maxDate={categoryEndDate || new Date()}` (`line 506`) and `maxDate={new Date()}` (`line 521`). Memoizing initial mount dates via lazy `useState(() => ...)` and referencing a stable `today` prevents spurious prop diffs on `DatePicker`.
- **`AdminCustomers.tsx` & `MembershipMembers.tsx` (Redundant Filter/Sort Passes):**
  - `AdminCustomers.tsx:117-145`: spreads and sorts full `customers` array (`[...customers].sort(...)`) on every render regardless of whether search/filter changed, then calls `customers.filter(c => c.membership?.active).length` **3 additional times** in JSX cards (`237, 249, 256`).
  - `MembershipMembers.tsx:86-122`: re-maps all `users` (`members`), filters out non-members, re-allocates `now = Date.now()`, filters by search/status/source, and then performs **4 extra `.filter()` passes** (`activeCount`, `expiredCount`, `onlineCount`, `offlineCount`) on every keystroke in the search box.
- **`AdminOrders.tsx` (Un-memoized Filter + Unpaginated DOM List):**
  - Lines `247-279`: `filteredOrders` scans all orders with regex/string/Date parsing per keystroke; lines `579-740`: renders **every** matching order into the DOM without pagination or virtualization (including interactive `<select>`, `<ShipmentSummary>`, buttons, and row styles).
- **`OutOfStockPage.tsx` (Console Logging in Render Loop):**
  - Line `183`: `console.log('Rendering variant:', variant)` executes inside `.map()` on every render! Plus un-memoized `.filter()`/`.sort()` on `variants` in render body (`lines 68-104`).
- **`AdminProducts.tsx` (Anti-Pattern `useEffect` Derived State):**
  - Lines `50, 119-134`: stores `filteredProducts` in `useState` synchronized via `useEffect`, causing an extra commit cycle whenever `products` or `searchTerm` updates (`useMemo` eliminates the double render).
- **`AdminOrderDetails.tsx` (Forced Child Remount):**
  - Line `93, 266, 671`: `key={`${order.id}-${statusRevision}`}` destroys and recreates `<DeliveryTracking>` on status change instead of updating props.

### 7.3 API Fetching, Caching, Deduplication & Consistency Constraints
*(Strict Rule: Stock quantities, order payment/milestone status, membership validity, and Shadowfax AWB state must NEVER serve stale cached data after mutations or across stale time windows; safe caching relies on short-lived in-flight request deduplication, `AbortController` cancellation, and explicit mutation-triggered invalidation.)*

| Finding | File & Line | Root Issue | Safe Optimization Preserving Consistency |
|---|---|---|---|
| **Duplicate / Re-triggered Dashboard Fetches** | `FinanceAnalysis.tsx:111-210`, `AdminProducts.tsx:93` | `FinanceAnalysis` fetches raw `orders` + `variants` AND triggers `/dashboard/stats` multiple times via Effect 3 (`loading`, `allCategories`, `startDate`, `endDate` state transitions). `AdminProducts` calls `/dashboard/stats` just for out-of-stock count. | Remove `/dashboard/stats` from `AdminProducts` (derive out-of-stock alert from `GET /api/products` stock status already attached server-side). Consolidate `FinanceAnalysis` into 1 parameterized analytics endpoint or explicit user-triggered date refetch with stable dependencies. |
| **Waterfall Auth + Sequential Data Fetches** | `AdminDashboard.tsx:61-88`, `OutOfStockPage.tsx:23-27`, `ProductDetailsPage.tsx:43-48`, `VariantDetailsPage.tsx:83-90`, `CustomerDetailsPage.tsx:166-225` | Sequential `await` calls (`getAllProducts` then `getVariants`; `getProductById` then `getVariantsByProductId`; `getCustomerById` then `getUserMemberships` then per-item `getProductById`). Two-effect date init in `AdminDashboard` delays fetch by an extra render. | Initialize default dates synchronously in `useState(() => ...)` (`AdminDashboard`). Run independent fetches via `Promise.all` with `AbortController`. Fix backend `adminGetOrderById` / `getCustomerWithOrders` to resolve unique product images in one batched `db.getAll()` so client image waterfalls disappear. |
| **Aggressively Refetching Tab/Focus Listeners** | `VariantDetailsPage.tsx:145-175, 208-220` | `visibilitychange` + `window.focus` listeners fire redundant `GET /api/variants/product/:id` calls after `500ms`/`1000ms` delays whenever switching browser tabs or clicking dev tools; `setTimeout(refreshVariantsData, 500)` also re-fetches immediately after local state already received the mutation response (`lines 208, 218`). | Remove automatic `focus`/`visibilitychange` polling (or throttle with `>=30s` minimum staleness + `AbortController` + no duplicate concurrent flight), and rely on explicit Refresh / mutation response (`setVariants`) with server confirmation. |
| **Missing Request Cancellation (`AbortController`)** | All pages except `StockManagement.tsx:314-351` | Switching routes or changing date pickers rapidly leaves stale responses to overwrite newer state (`race condition`), and unmounted requests still consume bandwidth/renders. (`StockManagement.tsx` is the positive exception using `AbortController`.) | Adopt `StockManagement.tsx`'s `AbortController` pattern across `AdminDashboard`, `FinanceAnalysis`, `ProductAnalysis`, `AdminOrders`, `AdminCustomers`, `Reports`, and details pages. |
| **Wasted Post-Cancellation Variant Refetch** | `orderApi.ts:143-167`, `AdminOrders.tsx:230`, `AdminOrderDetails.tsx:256` | Loops sequentially over `order.items` calling `variantApi.getVariantsByProductId(item.product_id)` and throws away the return values without updating any store or state! Also produces noisy test errors (`shipment.test.ts` stderr). | Remove `refreshInventoryAfterCancellation` (or invalidate only an explicit in-memory query cache entry for affected `productId`s if a shared cache is introduced). |
| **Eager Inactive-Tab / Background Loads** | `MembershipPage.tsx:29-31`, `AdminCombos.tsx:55-59`, `MembershipPage.tsx:176` | `MembershipPage` defaults to `"members"` tab (`line 20`) while immediately fetching `"plans"` (`line 30`) and keeps `MembershipCoupons` mounted via `hidden={tab !== "coupons"}` once opened (`line 176`). `AdminCombos` eagerly fetches `getProductsForPicker()` on mount even if `ComboFormModal` is never opened. `MembershipCoupons.exportBatches` (`137-153`) crawls every batch cursor page sequentially on demand. | Lazy-fetch `plans` only when activating the `"plans"` tab; lazy-fetch `getProductsForPicker` when opening `ComboFormModal` (via backend endpoint instead of client Firestore); conditionally unmount or suspend hidden tab fetches cleanly; add dedicated backend CSV/JSON batch export endpoint for `MembershipCoupons`. |
| **Safe Caching Opportunities (Zero-Staleness Risk)** | `categoryApi.ts`, `AdminVendors.tsx`, `ProductDetailsPage` / `VariantDetailsPage` | Categories (`categoryApi.getAll`), vendor directory summaries (`GET /api/admin/vendors`), and membership plans (`GET /membership`) change infrequently compared to stock/orders, yet refetch cleanly on every visit; conversely **stock balances, order status, and tracking MUST stay fresh** (`0s` TTL or strict mutation invalidation + manual refresh). | Introduce a lightweight in-flight request deduplicator (`Map<requestKey, Promise>`) + short TTL cache (`30s–60s` max ONLY for static reference catalogs like categories/membership plans, explicitly invalidated on create/update/delete). Keep `/orders`, `/stock`, `/variants`, `/dashboard/stats` non-stale (`0s` TTL, deduplicated in-flight only, invalidated on mutations). |

### 7.4 Bundle Optimization Audit
- **Route-Based Code Splitting:** Converting all 24 static page imports in `client/src/App.tsx:3-27` to `React.lazy(...)` + `<Suspense fallback={<Loader />}>` immediately isolates route chunks so `/admin/login` downloads only auth/login code (~100–200 KB) instead of `2.23 MB`.
- **On-Demand Heavy Libraries:**
  - `xlsx` (7.3 MB on disk) + `file-saver`: Dynamically `import("xlsx")` + `import("file-saver")` inside click handlers (already demonstrated in `MembershipCoupons.tsx:139`) across `AdminOrders.tsx:14-15`, `AdminCustomers.tsx:13-14`, `OutOfStockPage.tsx:1-2`, `FinanceAnalysis.tsx:13-14`, `Reports.tsx:5-6`, and `vendorApi.ts:2-3` removes Excel writer code from initial route chunks entirely!
  - `recharts` (`5.3 MB` on disk + `d3-*` + `victory-vendor`): Isolated automatically into `AdminDashboard`, `FinanceAnalysis`, and `ProductAnalysis` once routes are lazy-loaded; not loaded on `AdminLogin`, `AdminOrders`, `AdminProducts`, `AdminVendors`, `StockManagement`, or `MembershipPage`.
  - `firebase` (`firebase/firestore`, `firebase/storage`, `firebase/analytics`): Removing unused `getAnalytics(app)` (`firebase.ts:3,24`) and moving combo/category-upload operations behind existing backend APIs (or dynamically importing `firebase/storage` in `CategoryForm.tsx` / `firebase/firestore` in `adminComboService.ts` as an interim step) removes the entire Firestore + Storage + Analytics client SDKs from the entry chunk! Also remove dead re-exports in `firebase.ts:48`.
- **Icon Library Consolidation:** Currently **three** separate icon packages are imported (`react-icons` `84.2 MB` on disk, `lucide-react` `32.3 MB` on disk, `@heroicons/react` `3.6 MB` on disk). Even with Vite tree-shaking, keeping one primary icon library simplifies chunk sharing and eliminates overlapping icon AST parsing during builds.
- **Dead / Unused Client Dependencies (`31` unused + `1` misplaced):**
  - Unused in `client/src/`: `@emotion/react`, `@emotion/styled`, `@hookform/resolvers`, `@mui/icons-material`, `@mui/material`, `@mui/styled-engine`, `@mui/styled-engine-sc`, `@radix-ui/react-dialog`, `@radix-ui/react-label`, `@radix-ui/react-popover`, `@radix-ui/react-separator`, `@radix-ui/react-slot`, `@reduxjs/toolkit`, `@shadcn/ui`, `apexcharts`, `chart.js`, `class-variance-authority`, `clsx`, `framer-motion`, `input-otp`, `pdfkit`, `react-apexcharts`, `react-chartjs-2`, `react-hook-form`, `react-phone-input-2`, `react-redux`, `styled-components`, `swiper`, `tailwind-merge`, `tw-animate-css`, `zod`.
  - Misplaced in `dependencies`: `@tailwindcss/vite` (used only in `vite.config.ts:4`, belongs in `devDependencies`).
- **Nginx Compression & Asset Caching (`client/nginx.conf:1-15`):** Unlike `firebase.json:17-36` (which configures `Cache-Control: public, max-age=31536000, immutable` on `/assets/**` and `no-cache` on `/index.html`), `client/nginx.conf` defines neither explicit `gzip on;` settings nor asset `Cache-Control` headers for Docker/Nginx deployments (`deploy.ps1`).
- **Rollup Warning (`vite_build.txt:11-20`):** Removing `orderApi.ts:150` dynamic import of `variantApi.ts` resolves the ineffective dynamic chunking warning.
- **Unused Client Source Files:** `client/src/App.css` (`0` bytes, 0 imports) and `client/src/components/common/Card.tsx` (`31` lines, `0` imports — while `ProductAnalysis.tsx:15` defines its own internal `Card`). Note: `SearchBar.tsx` (`AdminProducts.tsx:17`), `ErrorBoundary.tsx` (`AdminProducts.tsx:23`), `Loader.tsx`, `ConfirmationModal.tsx`, and `PageHeader.tsx` ARE actively imported and must NOT be removed.

---

## 8. Backend Performance Audit

### 8.1 Express Middleware, Serialization & Deployment Settings
- **No Response Compression (`server/index.js:1-98`):** Large JSON responses (`/api/orders`, `/api/admin/users`, `/api/variants`, `/api/products`, `/api/dashboard/stats`, `/api/admin/reports/invoices`) are sent uncompressed unless the Cloud Run front-end proxy compresses them; however, adding explicit HTTP caching/compression or trimming payload size directly shrinks JSON serialization CPU on Cloud Run's single vCPU (`512Mi`).
- **Verbose Unconditional Logging:** `server/routes/dashboard.js:360-369` logs 10 lines on every `/api/dashboard/stats` request; `orderController.js:266,288,298` logs invoice generation steps on every delivery.
- **Unused Dependencies in Production Image (`server/Dockerfile:7`, `server/package.json:26-39`):** `Dockerfile` installs `dependencies` with `--omit=dev`, which still installs unused `firebase` (full client SDK!), `jspdf`, `jspdf-autotable`, and `nodemon` (a dev watcher belonging in `devDependencies`) into the Cloud Run container image!
- **Unused Empty Controller (`server/controllers/dashController.js`):** `0` bytes, unreferenced (`server/routes/dashboard.js` contains all inline handlers).
- **Admin Role Lookup Fallback (`server/middleware/requireAdmin.js:4-10`):** When a Firebase user lacks custom claims (`isAdmin: true || role: 'admin'`), `requireAdmin` hits Firestore `admin/{uid}` on **every** authenticated request. Ensuring legacy admin accounts also receive custom claims (`registerAdmin.js:57` & `authController.js:45` already set claims for newly registered admins) eliminates 1 Firestore read per API request for legacy admins without relaxing RBAC checks.

### 8.2 Endpoint & Service Bottlenecks
| Endpoint / Handler | Issue Type | Code Location | Specific Inefficiency & Optimization |
|---|---|---|---|
| `GET /api/dashboard/stats` | Full-collection scan + N+1 + bloat | `server/routes/dashboard.js:37-431` | Reads all `orders`, all `users` (only for `.size`), all `products`, plus N variant subcollections. Replace `users.get()` with `users.count().get()`; query `orders` bounded to date window (with bounded 3-month window for bestsellers); replace N+1 variant queries with single `collectionGroup('variants')`; add `?section=` or lightweight `/alerts` endpoint for `AdminProducts` banner. |
| `GET /api/variants` | Sequential N+1 | `VariantController.js:94-113` | `for (const productDoc of productsSnapshot.docs) await productDoc.ref.collection('variants').get()`. Replace with single `db.collectionGroup('variants').get()` (parallel `products` fetch only if product metadata needed, already omitted here!). |
| `GET /api/variants/:variantId` | Full `collectionGroup` scan | `VariantController.js:141-163` | Reads **every variant document across the entire DB** (`db.collectionGroup('variants').get()`) and scans in JS with `.find(d => d.id === variantId)`! Store/index `variantId` field or query via `productId` route `/variants/product/:productId` whenever `productId` is known; only use `collectionGroup` filtered by `.where('variantId', '==', variantId).limit(1)` once indexed, or accept `productId` query hint. |
| `GET /api/products` & `GET /api/categories/:id/products` | N+1 subcollection fan-out | `ProductController.js:124-141`, `productStockService.js:33-50`, `categoryMembershipService.js:60-103` | Calls `attachStockStatusToMany`, firing 1 variant subcollection read per product; `getCategoryProducts` ALSO reads ALL `categories` + N sequential `products/{id}` lookups (`categoryMembershipService.js:73,84-90`)! Fix: batch `products` via `db.getAll(...productRefs)` and resolve variants in one `collectionGroup('variants')` read (or per-product variant `stockStatus` summary denormalized on variant mutations). |
| `GET /api/orders` (`getAllOrdersForAdmin`) | Unbounded query + full nested payload | `orderController.js:189-215` | Fetches ALL orders sorted by `createdAt` with all items, full addresses, tracking/logistics, and milestone fields, with zero pagination/limit/projection (though customer names ARE cleanly batched in 100s via `profilesForOrders(db, rows)` at `customerIdentity.js:26-36` with `{ fieldMask: ['name'] }`). Add cursor pagination + lightweight list `.select(...)` projection. |
| `GET /api/orders/:orderId` & `GET /api/admin/customers/:customerId` | Un-deduplicated per-item `products/{id}` reads | `orderController.js:335-371`, `adminController.js:92-166` | Enriches missing item images/names via `items.map(() => db.collection('products').doc(id).get())`. Repeat product IDs across items/orders hit the same document repeatedly without deduplication or `db.getAll()`. Fix: deduplicate unique `productId`s and issue one `db.getAll(...refs, { fieldMask: ['name','images','image','imageUrl'] })`. |
| `GET /api/orders/:orderId/invoice` | Always regenerates PDF on download/print | `orderController.js:400-424`, `invoicePdf.js:402-436` | Streams fresh `generateInvoicePdf(...)` reading and decoding `899 KB` JPEG logo (`server/assets/univillage-logo.jpeg`) from disk per request! (Intentional privacy note at `orderController.js:414` prevents returning a public `invoiceUrl` token.) Optimization: cache compressed logo `Buffer` in module memory (and downscale logo image bytes), avoiding disk I/O + JPEG re-read, and stream privately from GCS via Admin SDK only if non-stale & already matching `invoiceNumber`/`updatedAt`—OR optimize JPEG to ~30–50 KB + in-memory logo buffer. |
| `GET /api/admin/reports/invoices` | Sequential 2×N N+1 reads + JS status filter | `reportController.js:116-171` | Queries `orders` by `createdAt` range, discards non-`delivered` in JS (`line 143`), then sequentially reads `users/{userId}` (`151`) and `addresses/{address_id}` (`166`) per order. Fix: add Firestore `.where('status', '==', 'delivered')` (with composite index on `(status, createdAt)` or accept `['delivered', 'Delivered']` case consistency), collect unique `userId` and `address_id` keys, batch via `db.getAll()` in chunks of 100. |
| `GET /api/admin/users` | Unbounded user dump + over-fetched for Membership | `adminController.js:24-57` | Reads all `users` + `auth.getUsers` in batches of 100 (`verifiedPhones`). Invoked both by Customer Directory AND by `MembershipMembers.tsx:72`, which discards all non-members in JS! Add `?membersOnly=true` server query (`.where('isMember', '==', true)` / indexed membership view) and cursor pagination. |
| `CategoryController` & `ProductController` lookups | Sequential 4-query slug uniqueness & sequential category lookups | `CategoryController.js:40-62, 154-180, 425-441`, `ProductController.js:35-52` | Runs 4 sequential category queries (`byUrlName`, `bySlug`, `byPreviousUrl`, `byPreviousSlug`) instead of `Promise.all`; loops sequentially reading `categories/{catId}` per product during category delete & product writes instead of `db.getAll()`. |
| `GET /api/admin/procurements` & `vendors/export` & `procurements/export` | Unbounded queries (and attachment bloat on export) | `procurementRoutes.js:138-177`, `vendorRoutes.js:98-134` | `/api/admin/procurements` fetches every procurement + every vendor with no pagination/date range (`lines 139-142`); `/procurements/export` reads full docs including inline base64 `attachment` fields (`line 158`) only to keep `attachment.name` (`line 171`). Add `.select()` exclusion / date window & cursor pagination. |
| `GET /api/membership/coupons` | 5-batch cursor pagination + serial full export | `membershipCouponService.js:187-223`, `MembershipCoupons.tsx:137-153` | Server lists `PAGE_SIZE = 5` batches cleanly with `nextCursor` (`batch.ref.collection('coupons').get()` per batch), **but** CSV/Excel export on client loops serially `do { list({ cursor }) } while (cursor)` across all pages. Add dedicated `/membership/coupons/export` or increase batch stream size for export. |
| **Positive Existing Backend Patterns** | Batched `getAll` + cursor pagination + `.select()` | `customerIdentity.js:26-36`, `warehouseStockService.js:262-291`, `checkoutStockService.js:139-166`, `vendorRoutes.js:98-101` | Already demonstrate `db.getAll(..., { fieldMask })`, `startAfter(cursor).limit(pageSize + 1)`, and `.select(...)` projections within existing `firebase-admin` APIs. |

---

## 9. Firestore Performance and Cost Audit

### 9.1 Configuration & Index Observations
- **Missing Repository Index & Rules Definitions:** Workspace search confirmed **zero** `firestore.indexes.json` or `firestore.rules` files exist in `k2k_inventory`. Any composite indexes required for range + filter queries (such as `stockMovements` date query in `warehouseStockService.js:275-278`, or proposed `orders` `(status, createdAt)` and `collectionGroup('variants')` indexes) must be managed alongside deployment via `firestore.indexes.json` before shipping indexed queries.
- **Real-Time Listener Audit (`onSnapshot`):** Confirmed **zero** `onSnapshot` Firestore real-time listeners exist across the entire codebase (`client/src/` and `server/`). The only listener is Firebase Auth `onAuthStateChanged`. Do **not** add always-on Firestore `onSnapshot` subscriptions across tables/dashboards; standard request/response HTTP APIs with targeted refresh preserve predictable Firestore read costs.

### 9.2 Complete Firestore Query & Operation Inventory

| File & Line | Collection | Operation Type | Query Filters | Sorting & Pagination | Execution Trigger | Expected Frequency | Doc-Read Overhead | Index Requirement | Optimization Recommendation |
|---|---|---|---|---|---|---|---|---|---|
| `server/middleware/requireAdmin.js:7` | `admin` | `doc(uid).get()` | `uid` (doc ID) | Single doc | Every API call when token lacks `isAdmin`/`role` claims | Very High (per request) | 1 read / request | Single-doc (none) | Ensure custom claims (`isAdmin: true, role: 'admin'`) synced on all admins; claim fast-path skips read (`line 5`) |
| `server/controllers/authController.js:37,51,61` | `admin`, `users` | `doc.get()`, `doc.set()` | `uid` | Single doc | `POST /api/auth/admin/signup` | Rare | 1 read, 2 writes | None | Keep as-is |
| `server/routes/dashboard.js:59` | `orders` | Collection `.get()` | **None** | **None (unbounded)** | `GET /api/dashboard/stats` (Dashboard, Products, Finance, ProductAnalysis) | Very High | **$O$ reads** (entire history) | Needs `createdAt` asc/desc (single-field auto-indexed) | Query `.where('createdAt', '>=', max(start, 3mAgo))` bounded + exclude dev seed |
| `server/routes/dashboard.js:60` | `users` | Collection `.get()` | **None** | **None (unbounded)** | `GET /api/dashboard/stats` | Very High | **$U$ reads** (solely for `.size`) | None | Replace with `await db.collection('users').count().get()` (1 billable read per 1,000 docs instead of $U$ full docs!) |
| `server/routes/dashboard.js:90,108` | `products`, `products/*/variants` | Collection `.get()` + N subcollection `.get()` | **None** | **None (unbounded)** | `GET /api/dashboard/stats` | Very High | $P + P\text{ queries} + V\text{ reads}$ | None | Use single `db.collectionGroup('variants').get()` + `.select()` minimal fields on `products` |
| `server/controllers/VariantController.js:96,100` | `products`, `variants` | Collection `.get()` + **sequential loop** `.get()` | **None** | **None (unbounded)** | `GET /api/variants` (`FinanceAnalysis`, `OutOfStockPage`) | Medium-High | $P + P\text{ sequential queries} + V$ | None | Single `db.collectionGroup('variants').get()`; derive `productId` via `doc.ref.parent.parent.id` |
| `server/controllers/VariantController.js:148` | `variants` (`collectionGroup`) | `collectionGroup.get()` | **None** | **None (full scan + JS `.find`)** | `GET /api/variants/:variantId` | Low-Medium | **$V$ reads** (all variants in DB) | None currently; single-field or doc lookup needed | Prefer `/variants/product/:productId/:variantId` (`VariantDetailsPage`); if ID-only lookup remains, index `id`/`variantId` field with `.where(...).limit(1)` |
| `server/controllers/VariantController.js:40,51,77,121,176,255` | `products`, `variants` | Subcollection `.get()/.add()/.doc().get()/.update()/.delete()` | `productId` (+ `variantId`) | Single product variants | Product detail, variant CRUD | Medium | $1\text{ to }V_p$ reads | Single-doc / subcollection | Keep subcollection queries; trigger optional lightweight stock flag sync |
| `server/controllers/ProductController.js:126` + `productStockService.js:19,33` | `products`, `products/*/variants` | Collection `.get()` + `Promise.all` N variant subcollection `.get()` | **None** | JS sort by `rank`; no pagination | `GET /api/products` (`AdminProducts`, `OutOfStockPage`, Modals) | High | $P + P\text{ queries} + V\text{ reads}$ | None | Replace N+1 in `attachStockStatusToMany` with single `collectionGroup('variants').select('units_in_stock','inStock','stockStatus')` or store summary on product |
| `server/controllers/ProductController.js:42` | `categories` | Sequential `for (catId)` `.doc(catId).get()` | `categoryIds` | Sequential | `createProduct`, `updateProduct` | Low | $|C_p|$ sequential reads | None | Batch with `db.getAll(...categoryIds.map(id => db.collection('categories').doc(id)))` |
| `server/controllers/CategoryController.js:41,46,51,56,155-173` | `categories` | 4 sequential queries (`urlLinkName`, `slug`, `previous*`) | `==` / `array-contains` | `.limit(1)` on slug lookup | `createCategory`, `updateCategory`, `getCategoryBySlug` | Low | 1–4 queries sequentially | Single-field | Run all 4 checks in parallel with `Promise.all` + `.limit(1)` |
| `server/controllers/CategoryController.js:253` | `categories` | Collection `.get()` | Optional `active`/`level` | JS tree/sort | `GET /api/categories` | High | $C$ reads | None | Safe (`C` is small), add short client TTL cache (`60s`) invalidated on mutation |
| `server/controllers/CategoryController.js:418-444` | `categories/*/products`, `products`, `categories` | Subcollection `.get()`, `array-contains`, `==`, sequential `resolveDeprecatedCategoryFields` | `categoryIds`, `parentCategoryId` | None | `DELETE /api/categories/:id` | Rare | $1 + M_c + P_c \cdot |C_p|$ reads | Composite/single-field | Batch category name reads once before `for (pDoc)` loop |
| `server/services/categoryMembershipService.js:40-43,73-90` | `categories`, `categories/*/products`, `products` | Full `categories.get()` + sequential `products.doc(id).get()` + N+1 stock | `sortOrder` | `orderBy('sortOrder')` (subcollection) | `GET /api/categories/:id/products` | Medium | $1 + C + M_c + M_c\text{ variant subcollections}$ | Single-field | Only read target category doc, use `db.getAll` for membership products + batch/group variants |
| `server/services/catalogManifestService.js:79-117,167-230` | `categories`, `categories/*/products`, `products`, `catalog_manifest` | Reads active categories -> sequential `products.doc(id).get()` -> writes `catalog_manifest/latest` | `isActive` / status | `orderBy('sortOrder')` | Manifest rebuild (`post/put/delete` product/category/manual) | Low (debounced background) | $C + \sum M + 2\text{ writes}$ | None | Already debounced off critical write path (`scheduleManifestRebuild`); optimize inner reads with `db.getAll()` |
| `server/controllers/orderController.js:191` + `customerIdentity.js:30` | `orders`, `users` | `.orderBy('createdAt', 'desc').get()` + batched `db.getAll(refs, { fieldMask: ['name'] })` | **None** | `createdAt desc`, **no `.limit()`** | `GET /api/orders` (`AdminOrders`, `FinanceAnalysis`) | High | $O + \lceil U_{\text{orders}}/100 \rceil \text{ batches}$ | `createdAt` single-field | Add cursor pagination (`limit(50)`, `startAfter`), optional `status`/`dateFrom`/`dateTo` Firestore filters + `.select()` for list view |
| `server/controllers/orderController.js:44,107,231,322-344,403` | `orders`, `users`, `products`, `stockBalances`, `combos` | Transactions (`create`/`cancel`/`status`), `doc.get()`, `items.map` un-deduplicated `products.doc().get()` | `orderId`, `productId` | Single doc / array | Order detail, status update, invoice generation | High | $1\text{ order} + 1\text{ user} + |I_{\text{missing}}|$ product reads | None | Deduplicate `productId`s and use `db.getAll(...refs, { fieldMask: ['name','images','image','imageUrl'] })`; keep transactions intact! |
| `server/controllers/reportController.js:121-166` | `orders`, `users`, `addresses` | Date-bounded `orders` `.get()` + **sequential 2×N loop** reading `users/{id}` and `addresses/{id}` | Optional `createdAt >=`, `<=` | `createdAt desc`, no limit | `GET /api/admin/reports/invoices` (`Reports.tsx` defaults `2025-09-01`) | Medium | $O_r + 2 \times O_{r,\text{delivered}}$ sequential reads | Needs composite `(status, createdAt desc)` if status filtered | Filter `status == 'delivered'` in Firestore (composite index), deduplicate & batch `users` + `addresses` with `db.getAll()` |
| `server/controllers/adminController.js:7` | `combos` | Collection `.get()` | **None** | **None** | `GET /api/admin/combos` | Low-Medium | $N_{\text{combos}}$ reads | None | Acceptable if combo catalog small (<100); add `.select()` if list grows |
| `server/controllers/adminController.js:26` | `users` | Collection `.get()` | **None** | **None (unbounded)** | `GET /api/admin/users` (`AdminCustomers` & `MembershipMembers`) | High | **$U$ reads** | Needs index on `isMember` / `membershipEnd` for filtered tab | Add `?membersOnly=true` server filter + cursor pagination (`startAfter`/`limit`) |
| `server/controllers/adminController.js:75-139` | `users`, `orders`, `products` | `users.doc(id)`, 2 parallel `orders.where(userId/user_id)`, `items.map` `products.doc().get()` | `userId ==`, `user_id ==` | None | `GET /api/admin/customers/:id` | Medium | $1 + O_c + \sum I_{c,\text{missing}}$ | Single-field (`userId`, `user_id`) | Deduplicate product IDs per customer and batch with `db.getAll()` |
| `server/controllers/membershipController.js:28,40,65,81,104,128` | `membership`, `users` | `.orderBy('duration','asc').get()`, CRUD on plans, `users.doc(id).get()` | `userId` | `duration asc` | `GET /api/membership`, `GET /api/membership/user/:id` | Medium | $M_{\text{plans}}$ or $1\text{ user}$ | Single-field (`duration`) | Keep queries; pass membership summary from `/admin/customers/:id` so `CustomerDetailsPage` skips extra `GET /membership/user/:id` roundtrip! |
| `server/services/membershipCouponService.js:138-252` | `membershipCouponBatches`, `membership`, `counters`, `membershipCoupons`, `membershipCouponLookup` | Paginated batches (`limit(6)`) + subcollection `.get()` per batch; transactions on issue/disable | `batchId`, `codeHash` | `createdAt desc`, **`limit(5 + 1)`** | `MembershipCoupons` list, issue, disable | Low-Medium | $1 + \text{page}(5)\text{ subcollections}$ | Single-field (`createdAt`) | Good pagination! Add server CSV/JSON export or larger export page size (`50`) to eliminate serial client cursor loop |
| `server/routes/vendorRoutes.js:99,105-106,145,159,170-185` | `vendors`, `procurements` | `orderBy('name').select(...)`, export full `vendors` + `procurements.select(...)` | `vendorId` on single vendor | `name asc`, no limit | `AdminVendors` directory, profile, export | Medium | $V_{\text{vnd}}$ (list); $V_{\text{vnd}} + P_{\text{proc}}$ (export) | Single-field (`name`) | Add cursor pagination when vendor list grows; share short-lived vendor list on client rather than reloading in `VendorReceiptEditor` |
| `server/routes/procurementRoutes.js:125,133,140-141,158-159` | `procurements`, `vendors` | `.orderBy('receivedDate','desc').select(...)`; export full `.get()` incl. attachments! | Optional `vendorId` | `receivedDate desc`, no limit | `ProcurementDirectory`, `VendorProfile`, export | Medium-High | $P_{\text{proc}} + V_{\text{vnd}}$ reads | Composite `(vendorId, receivedDate)` if sorted in query | Add date-range filter + pagination (`limit`/`startAfter`) to `GET /procurements`; use `.select()` on `/export` excluding `attachment` base64 blob (`line 158`)! |
| `server/routes/stockRoutes.js:7`, `catalogRoutes.js:11`, `checkoutStockService.js:149,158` | `combos`, `stockBalances`, `products/*/variants` | Projected `combos.select(...)` -> all `stockBalances` -> deduplicated `db.getAll(...variants)` | `variant refs` | Single batch read | `GET /api/admin/stock/combo-availability`, `GET /api/catalog/combo-availability` | Medium | $N_{\text{combos}} + S_{\text{bal}} + |V_{\text{combo}}|$ | None | **Positive pattern** (`stockBalances` is tiny fixed config keys; `db.getAll` deduplicates variant refs) |
| `server/services/warehouseStockService.js:75,234,254,264-285` | `stockBalances`, `stockMovements`, `procurements` | `getAll` in tx, `stockBalances.get()`, paginated `stockMovements.limit(pageSize + 1)` | Optional `details.producedAt >=, <` | `postedAt desc` or `details.producedAt desc`, `startAfter` cursor | `StockManagement` balances, history, post movement | Medium | $S_{\text{bal}}$ + 25 movements / page | **Composite / single-field index** on `stockMovements.details.producedAt` (`warehouseStockService.js:276-278`) | **Already well-optimized!** Document `details.producedAt` index in `firestore.indexes.json` |
| `server/controllers/traceabilityAdminController.js` + `traceabilityRootService.js:57-835` | `products`, `traceabilityRoots`, `productCodes`, `counters` | Admin audit/reconcile full scans (`products`, `traceabilityRoots`); `limit` on registry/orphans | `limit` capped | Admin maintenance only | Manual `/api/admin/traceability/*` endpoints (no UI yet) | Very Low | $P + R$ on reconcile | None | Keep strictly manual/admin-triggered; add `db.getAll` inside `findOrphanRoots` (`line 787`) & `validateProductTraceability` (`line 671`) |
| **`client/src/services/adminComboService.ts:136,147,214-263`** | **`products`, `products/*/variants`, `combos`, `stockHistory`** | **Client SDK direct `getDocs(products)` + N+1 `getDocs(variants)`, direct combo `setDoc`/`updateDoc`/`deleteDoc`** | None / `orderBy('timestamp','desc')` | Unbounded | `AdminCombos` mount & modal actions | Medium | $P + P\text{ queries} + V$ | Single-field | **Eliminate client Firestore reads/writes!** Reuse `GET /api/products` / `GET /api/variants` (or add backend `/api/admin/combos` CRUD routes) so `firebase/firestore` drops completely out of client bundle |
| Offline/Maintenance `server/scripts/*.js` | `orders`, `products`, `categories`, `membershipCoupons` | Full scans & transactional batches | Various | Manual CLI scripts | Manual CLI execution | Ad-hoc | Variable | None | Out of runtime request path; leave intact |

### 9.3 Estimated Firestore Read Reductions (Parameterized)
- Replacing `users.get()` with `users.count().get()` in `/api/dashboard/stats` reduces customer count read overhead from $U$ reads to $\lceil U / 1000 \rceil$ billable reads (**~99.9% reduction** for $U \ge 1000$).
- Removing `fetchDashboardStats()` from `AdminProducts.tsx` + eliminating redundant calls on `FinanceAnalysis.tsx` eliminates **100%** of spurious full-DB scans (`orders + users + products + variants`) triggered by Products and double-mounted Finance visits.
- Bounding `/api/dashboard/stats` `orders` query to `createdAt >= max(startDate, 90 days ago)` restricts order reads from lifetime $O$ to active window $O_{\text{window}}$.
- Replacing N+1 variant subcollection reads (`dashboard.js`, `VariantController.getAllVariants`, `productStockService`, `adminComboService`) with a single `collectionGroup('variants')` read drops subcollection query overhead from $P$ separate RPC roundtrips to **1 query** per request.
- Indexing/filtering `status == 'delivered'` and batching `users`/`addresses` in `reportController.getInvoiceReports` cuts read operations from $O_r + 2 \cdot O_{r,\text{delivered}}$ sequential roundtrips to 1 order query + $\lceil U_d / 100 \rceil + \lceil A_d / 100 \rceil$ batched reads.
- Notice **zero new Firestore collections** are required: every optimization uses existing collections, `.count()`, `.select()`, `collectionGroup()`, `db.getAll()`, `.where()`, and `limit`/`startAfter` cursors. *(If order/revenue volume ever scales into hundreds of thousands of docs where bounded 90-day queries still exceed single-request budgets, a pre-aggregated daily roll-up doc collection could be considered separately—NOT needed in the current architecture.)*

---

## 10. Module-Wise Assessment

### 10.1 Authentication & Authorization
1. **Current Loading Workflow:** Firebase Auth restores user from IndexedDB -> `AdminContext` fires `onAuthStateChanged` (`AdminContext.tsx:153`), sets `status="loading"`, calls `POST /api/auth/admin/login` (`authApi.ts:26`) -> `ProtectedRoute` (`line 13`) renders spinner until `adminLogin` validates `idToken` and returns `{ admin: true }` -> `ProtectedRoute` mounts `<Layout />` and target page. Note 3 pages (`AdminOrders`, `AdminOrderDetails`, `CustomerDetailsPage`) run redundant `onAuthStateChanged`.
2. **Frontend Components:** `AdminContext.tsx`, `ProtectedRoute.tsx`, `AdminLogin.tsx`, `AdminSignupLogin.tsx`, `ForgotPassword.tsx`, `Sidebar.tsx`.
3. **Backend Endpoints:** `POST /api/auth/admin/login`, `POST /api/auth/admin/signup` (`authRoutes.js:8-11`).
4. **Firestore Operations:** `requireAdmin.getAdminAccess` reads `admin/{uid}` when token lacks `isAdmin`/`role` custom claims (`requireAdmin.js:5-7`). `adminSignup` writes `admin/{uid}`, `users/{uid}`, and sets Firebase Auth custom claims (`authController.js:45-71`).
5. **Confirmed Bottlenecks:** App-wide blocking spinner waiting on Cloud Run cold-start + HTTP `admin/login`; `requireAdmin` Firestore read fallback when claims missing; redundant page-level `onAuthStateChanged` hooks; Axios 401 retry bug (`api.ts:73`). Note: `/admin/signup` UI fails for unauthenticated users because backend `/admin/signup` enforces `[firebaseAuth, requireAdmin]` (`authRoutes.js:8`).
6. **Root Cause:** Synchronous verification gate required before rendering chrome/routes, plus Cloud Run `--min-instances=0`.
7. **Proposed Optimization:** Keep server-side `firebaseAuth` + `requireAdmin` enforcement intact; allow `AdminContext` to extract verified custom claims (`await user.getIdTokenResult()`) immediately or show layout skeleton while verifying `POST /api/auth/admin/login`; remove duplicate `onAuthStateChanged` listeners inside protected pages; backfill custom claims on all active admin accounts; fix `api.ts:73` to retry via `api.request(originalRequest)`.
8. **Expected Improvement:** Saves 1 full network RTT + cold-start block when valid claims exist locally; saves 1 Firestore read/request on claim-equipped admins; eliminates race conditions on Orders/CustomerDetail.
9. **Implementation Risk:** Medium (must ensure failed `admin/login` verification still forces logout/redirect cleanly).
10. **Verification Criteria:** Non-admin user blocked with `403` and redirected; expired token triggers `getIdToken(true)` retry via `api`; `PHASE 2: Admin Login Contract Tests` in `server/tests/security.test.js` pass 100%.

### 10.2 Dashboard
1. **Current Loading Workflow:** `AdminDashboard.tsx` mounts with `startDate=""`, `endDate=""` -> Effect 1 (`61-68`) sets current month dates -> Effect 2 (`70-88`) calls `GET /api/dashboard/stats?startDate=...&endDate=...` -> backend reads ALL `orders`, `users`, `products`, N `variants` -> returns 20+ fields -> renders KPI cards, Recharts Line/Bar charts, out-of-stock alert, bestsellers/slow-movers.
2. **Frontend Components:** `AdminDashboard.tsx`, `PageHeader.tsx`, `Loader.tsx`, `recharts` (`LineChart`, `BarChart`).
3. **Backend Endpoints:** `GET /api/dashboard/stats`.
4. **Firestore Operations:** Full `orders.get()`, full `users.get()`, full `products.get()`, N `products/{id}/variants.get()` (`dashboard.js:59-117`).
5. **Confirmed Bottlenecks:** Full-DB scan on every date change or visit; N+1 variant queries; full `users` scan solely for `.size`; two-effect waterfall delaying initial fetch by 1 render; verbose `console.log` (`dashboard.js:360-369`, `AdminDashboard.tsx:79`); `recharts` bundled globally.
6. **Root Cause:** All catalog, inventory, customer count, bestseller, and period revenue calculations computed synchronously from unindexed full scans on a single endpoint.
7. **Proposed Optimization:** Compute default month dates synchronously in `useState(() => ...)` + attach `AbortController`; replace `users.get()` with `users.count().get()`; replace N+1 variant loop with single `collectionGroup('variants')` read; bound `orders` query by `.where('createdAt', '>=', effectiveMinDate)` (earliest of `startDateFilter` and `threeMonthsAgo`); remove debug `console.log` spam; lazy-load `AdminDashboard` route.
8. **Expected Improvement:** 70–99% reduction in Firestore `users`/`orders` reads, elimination of $P$ sequential/parallel variant RPCs, faster mount initiation by eliminating chained effects.
9. **Implementation Risk:** Low-Medium (must preserve exact revenue calculation: active catalog products only, line item × current variant price fallback, `_devSeed !== true`, exclude `cancelled`/`returned`).
10. **Verification Criteria:** Totals (`totalRevenue`, `monthlyOrders`, `outOfStockVariants`, `bestsellersLast3Months`, `demandingProducts`) match baseline snapshot on identical test data; `server/tests/security.test.js` passes.

### 10.3 Products and Variants
1. **Current Loading Workflow:**
   - `/admin/products`: `AdminProducts` calls `categoryApi.getAllCategories()`, `productApi.getAllProducts()`, AND `fetchDashboardStats()` simultaneously (`lines 74-94`). Server runs `products.get()` + `attachStockStatusToMany` (N+1 variants) + full `/dashboard/stats`. Client filters via `useEffect` into extra `filteredProducts` state.
   - `/admin/products/:id`: `ProductDetailsPage` fetches `productApi.getProductById(id)` THEN sequentially `variantApi.getVariantsByProductId(id)` (`lines 43-48`).
   - `/admin/variants/:id` or `/products/:pid/variants`: `VariantDetailsPage` fetches product then variants sequentially, AND attaches `visibilitychange` + `focus` listeners + post-save `setTimeout(..., 500)` refetches (`lines 83-221`).
   - `/admin/out-of-stock`: `OutOfStockPage` fetches ALL products THEN ALL variants sequentially (`lines 23-27`), runs `VariantController.getAllVariants` (sequential N+1!), logs `'Rendering variant:'` per table row (`line 183`), and statically bundles `xlsx`.
2. **Frontend Components:** `AdminProducts.tsx`, `ProductList.tsx`, `ProductFormModal.tsx`, `ProductDetailsPage.tsx`, `VariantDetailsPage.tsx`, `VariantEditPage.tsx`, `OutOfStockPage.tsx`, `AddVariantForm.tsx`, `EditVariantModal.tsx`, `VariantListTable.tsx`.
3. **Backend Endpoints:** `GET/POST/PUT/DELETE /api/products/*`, `POST /api/products/upload` (via `multer` + Firebase Storage), `GET/POST/PUT/DELETE /api/variants/*`.
4. **Firestore Operations:** `products.get()`, N+1 `products/{id}/variants.get()`, sequential `getAllVariants`, full `collectionGroup('variants').get()` in `getVariantById`, sequential `categories/{catId}` reads in `resolveDeprecatedCategoryFields`.
5. **Confirmed Bottlenecks:** `AdminProducts` triggering `/dashboard/stats`; double N+1 queries (`attachStockStatusToMany` and `VariantController.getAllVariants`); full DB scan in `getVariantById`; sequential waterfalls on details & out-of-stock pages; aggressive focus/visibility auto-refetches; `console.log` inside render loop; static `xlsx` on `OutOfStockPage`.
6. **Root Cause:** No shared `collectionGroup('variants')` stock aggregation, missing dedicated lightweight stock-alerts count, imperative multi-step fetches.
7. **Proposed Optimization:** Derive out-of-stock banner count in `AdminProducts` directly from `GET /api/products` (or a tiny `/products/stock-alerts` count), removing `fetchDashboardStats()`; refactor `getAllVariants` and `attachStockStatusToMany` to use one `collectionGroup('variants')` read; parallelize `getProductById` + `getVariantsByProductId`; remove focus/visibility polling loops & `console.log` in render; lazy-import `xlsx` in `OutOfStockPage`; replace `filteredProducts` `useEffect` with `useMemo`; pass `productId` or index `variantId` cleanly so `getVariantById` doesn't scan all variants.
8. **Expected Improvement:** Eliminates full `orders`+`users` reads on `/admin/products` (~100% of wasted reads removed), collapses $P$ variant queries to 1, cuts `OutOfStockPage` waterfalls in half.
9. **Implementation Risk:** Low-Medium (must preserve warehouse-mapped variant physical stock via `physicalVariantUnits` / `warehouseVariantMapping.js` and `rank` sort order).
10. **Verification Criteria:** Product CRUD, variant stock edits, warehouse physical mapping badges, out-of-stock Excel export, and `security.test.js` remain green.

### 10.4 Category Management & Storefront Catalog Manifest *(Discovered Module)*
1. **Current Loading Workflow:** `CategoryManagement.tsx` fetches `categoryApi.getAll()`; selecting a category triggers `CategoryProductsPanel` -> `categoryApi.getCategoryProducts(id)`. Editing/adding a category image in `CategoryForm.tsx` uploads directly via `firebase/storage` (`uploadBytes`, `getDownloadURL`). Saving/deleting categories invokes `scheduleManifestRebuild()` (`catalogManifestService.js`) asynchronously in the background.
2. **Frontend Components:** `CategoryManagement.tsx`, `CategoryForm.tsx`, `CategoryList.tsx`, `CategoryProductsPanel.tsx`.
3. **Backend Endpoints:** `GET/POST/PUT/DELETE /api/categories/*`, `PUT /api/categories/reorder`, `GET/POST /api/categories/:id/products/*`, `GET /api/catalog/manifest`, `POST /api/catalog/manifest/rebuild`.
4. **Firestore Operations:** `categories.get()`, 4 sequential uniqueness/slug queries in `CategoryController`, sequential `products/{id}` + `attachStockStatusToMany` in `getCategoryProducts`, batched writes in `deleteCategory`/`reorderCategories`, `catalog_manifest` writes.
5. **Confirmed Bottlenecks:** `CategoryForm.tsx` (`lines 2-3`) directly imports `firebase/storage`, forcing the Firebase Storage SDK into the main JS bundle (whereas `ProductFormModal` uploads through `POST /api/products/upload`!); `getCategoryProducts` reads ALL `categories` + sequential per-product reads + N+1 variants; `urlLinkNameTaken` and `findCategoryBySlug` run 4 sequential queries instead of parallel `Promise.all`.
6. **Root Cause:** Mixed upload architecture (backend `multer` for products vs direct client Firebase Storage for categories) and sequential helper loops.
7. **Proposed Optimization:** Route category image uploads through the backend `/upload` controller (or dynamically `import('firebase/storage')` on file select) + lazy-load `CategoryManagement`; parallelize the 4 slug queries with `Promise.all`; batch `getCategoryProducts` reads using `db.getAll` + single `collectionGroup('variants')`.
8. **Expected Improvement:** Removes `firebase/storage` from the critical entry bundle; halves slug-validation & category-product fetch latency.
9. **Implementation Risk:** Low (preserve `previousSlugs`/`previousUrlLinkNames` redirect history and `catalog_manifest` storefront contract).
10. **Verification Criteria:** Category creation/rename/delete/reorder, image upload, product assignment sort order, and `GET /api/catalog/manifest` schema pass regression tests.

### 10.5 Combo Management
1. **Current Loading Workflow:** `AdminCombos.tsx` runs `Promise.all([getCombos(), getComboAvailability(), getProductsForPicker()])` on mount (`lines 55-59`). `getCombos` and `getComboAvailability` call backend APIs, **while `getProductsForPicker()`, `createCombo()`, `updateCombo()`, `deleteCombo()`, and `getComboStockHistory()` (`adminComboService.ts:134-263`) directly read/write Firestore from the browser SDK!**
2. **Frontend Components:** `AdminCombos.tsx`, `ComboFormModal.tsx` (`1,205` lines).
3. **Backend Endpoints & Direct Firestore:** `GET /api/admin/combos`, `GET /api/admin/stock/combo-availability` (`stockRoutes.js`), `GET /api/catalog/combo-availability`; direct Firestore client calls on `products`, `products/*/variants`, `combos`, `combos/*/stockHistory`.
4. **Firestore Operations:** Client SDK `getDocs(products)` + N+1 `getDocs(variants)` on every `AdminCombos` mount (`adminComboService.ts:136-147`); server `combos.select('items')` + `stockBalances.get()` + deduplicated `db.getAll(variants)`.
5. **Confirmed Bottlenecks:** **Forces the entire `firebase/firestore` Web SDK into the frontend bundle** solely for this module! Runs N+1 variant queries from the browser on page mount even if the modal is never opened!
6. **Root Cause:** Combo CRUD and picker were written against direct client Firestore before backend endpoints existed.
7. **Proposed Optimization:** Move `createCombo`/`updateCombo`/`deleteCombo`/`getComboStockHistory` behind Express `/api/admin/combos/*` endpoints (with server `requireAdmin` enforcement & single `collectionGroup('variants')`), and load picker data via `productApi.getAllProducts()` + `variantApi.getVariants()` **only when opening `ComboFormModal`**. Drop `getFirestore` completely from `client/src/services/firebase/firebase.ts`!
8. **Expected Improvement:** Eliminates `firebase/firestore` client SDK (~hundreds of KB raw/chunk weight) from browser bundle, eliminates client N+1 variant reads on mount, and strengthens admin write validation.
9. **Implementation Risk:** Medium (must preserve exact `combos` document structure read by Storefront & `checkoutStockService.js` — specifically `items`, `components`/`componentsSnapshot`, `units_in_stock`, `inStock`, `status`).
10. **Verification Criteria:** Combo create/edit/delete, real-time component stock calculation (`getComboAvailability`), and `checkoutStockService.test.js` pass identically.

### 10.6 Procurement Management
1. **Current Loading Workflow:** `ProcurementDirectory` (`AdminVendors.tsx`) fetches `/api/admin/procurements` (`procurementRoutes.js:138`) on mount; `VendorReceiptEditor` fetches ALL vendors via `/api/admin/vendors` (`AdminVendors.tsx:1328`) even when `vendorId` param is already present! Exporting calls `/api/admin/procurements/export` and converts JSON with static `xlsx`.
2. **Frontend Components:** `AdminVendors.tsx` (`ProcurementDirectory`, `ProcurementEditor`, `VendorReceiptEditor`).
3. **Backend Endpoints:** `GET/POST /api/admin/procurements`, `GET /api/admin/procurements/export`, `GET /api/admin/procurements/:id/attachment`, `GET/POST /api/admin/vendors/:id/procurements`.
4. **Firestore Operations:** Unbounded `procurements.orderBy('receivedDate', 'desc').select(...)` + full `vendors.select(...)`; `/export` fetches full `procurements.get()` including inline attachment base64 blobs (`procurementRoutes.js:158`) only to read `file.name`. Transactional receipt creation (`vendorHelpers.js:93` -> `warehouseStockService.postMovement`).
5. **Confirmed Bottlenecks:** Unbounded procurement & vendor reads; `/export` transfers potentially multi-MB inline base64 attachment payloads from Firestore to Node memory unnecessarily; static `xlsx` loaded upfront via `vendorApi.ts:3`; `AdminVendors.tsx` is a `1,761`-line un-split monolith; un-memoized filter/totals in `ProcurementDirectory`.
6. **Root Cause:** Missing pagination/date filtering and missing `.select()` projection on `/export`.
7. **Proposed Optimization:** Exclude `attachment` binary content in `/procurements/export` via `.select(...)` (keeping `attachmentName`); add `limit`/`startAfter` cursor pagination & optional date/vendor query params to `GET /api/admin/procurements`; dynamically import `xlsx` inside `vendorApi.ts` export helpers; split `AdminVendors.tsx` pages by route with `React.lazy`. Preserve exact receipt transaction & `warehouseStockService` pipeline!
8. **Expected Improvement:** Drastically smaller memory & Firestore bandwidth on `/export` as receipt attachments accumulate; faster directory loads and smaller initial bundle.
9. **Implementation Risk:** Low-Medium (must never alter receipt submission transactions, GST calculation, or `warehouseStockService.postMovement`).
10. **Verification Criteria:** Receipt creation triggers immediate stock balance updates and passes `warehouseStockService.test.js`; exported `.xlsx` retains `attachmentName` and vendor columns.

### 10.7 Stock Management & Oil/Ghee Production Pipeline
1. **Current Loading Workflow:** `StockManagement.tsx` fetches `getStockBalances()` + `getStockMovements(signal, undefined, dateFilter)` in parallel with `AbortController` (`lines 314-355`), rendering balances, `OilProductionForm`, `ProductionLotFlow`, and cursor-paginated movement history (`25/page`).
2. **Frontend Components:** `StockManagement.tsx`, `OilProductionForm.tsx`, `ProductionLotFlow.tsx`.
3. **Backend Endpoints:** `GET /api/admin/stock/balances`, `GET /api/admin/stock/movements`, `POST /api/admin/stock/movements`, `GET /api/admin/stock/combo-availability`.
4. **Firestore Operations:** `stockBalances.get()`, paginated `stockMovements` (`limit(26)` + `startAfter(cursor)` + optional `details.producedAt` range), atomic movement transactions (`warehouseStockService.js:75-251`).
5. **Confirmed Bottlenecks:** Backend & request lifecycle here are **already a model implementation** (cursor pagination, `AbortController`, transactional `db.getAll`). Remaining issue: `StockManagement.tsx` (`804` lines) is statically bundled in `App.tsx`, and `stockMovements` date filtering requires a documented composite/single-field index. Also `getComboAvailability` is duplicated in `stockRoutes.js` and `catalogRoutes.js`.
6. **Root Cause:** Static import in `App.tsx`.
7. **Proposed Optimization:** Lazy-load `StockManagement` route; document `stockMovements.details.producedAt` index in `firestore.indexes.json`. **Do not add caching on stock balances/movements.**
8. **Expected Improvement:** Removes ~800 lines + production lot components from initial bundle while preserving zero-staleness stock accuracy.
9. **Implementation Risk:** Very Low.
10. **Verification Criteria:** All 34 `warehouseStockService.test.js` subtests pass; `Load older movements` cursor and IST `productionDate` filter continue working accurately.

### 10.8 Online and Offline Orders
1. **Current Loading Workflow:** `AdminOrders.tsx` runs redundant `onAuthStateChanged` (`126`), calls `GET /api/orders`, receives ALL orders ever placed with full nested items/addresses, computes `filteredOrders` in render without `useMemo`, and renders the entire table to DOM. `AdminOrderDetails.tsx` also runs `onAuthStateChanged` (`129`), fetches `GET /api/orders/:orderId`, then sequentially fetches `productApi.getProductById(pId)` for any items lacking `item.image` (`197-226`). Cancelling an order calls discarded `refreshInventoryAfterCancellation` (`orderApi.ts:143-167`).
2. **Frontend Components:** `AdminOrders.tsx`, `AdminOrderDetails.tsx`, `OrderProgress.tsx`, `DeliveryTracking.tsx`, `OrderCancellationNotice.tsx`. Note: Admin UI manages existing orders; `orderApi.createOrder` (`POST /api/orders/create`) exists in client service + backend route (`orderRoutes.js:31`) for storefront/direct creation sharing `deductOrderStock`.
3. **Backend Endpoints:** `GET /api/orders`, `GET /api/orders/:orderId`, `PATCH /api/orders/:orderId/status`, `PUT /api/orders/:orderId/cancel`, `POST /api/orders/create`.
4. **Firestore Operations:** Unbounded `orders.orderBy('createdAt','desc').get()`, batched `profilesForOrders`, transactional `deductOrderStock`/`restoreOrderStock`, un-deduplicated per-item `products/{id}` reads in `adminGetOrderById`.
5. **Confirmed Bottlenecks:** Unbounded orders fetch & payload; zero DOM pagination/virtualization on `AdminOrders`; un-deduplicated `products/{id}` reads both backend and client on order detail; wasted `refreshInventoryAfterCancellation` HTTP requests; redundant `onAuthStateChanged`; static `xlsx` on `AdminOrders.tsx:14`; `key={...statusRevision}` remounting `DeliveryTracking`.
6. **Root Cause:** List page performs all date/status/search filtering and full export from one monolithic array in client memory instead of paginated + summary queries.
7. **Proposed Optimization:** Add server cursor pagination (`limit`/`startAfter`), server `status`/`dateFrom`/`dateTo` query params, and lightweight summary `.select(...)` fields for list view (`id, orderNumber, userId, status, total_amount, createdAt, logistics, shipmentBooking, address.city, deliveryCitySuggestion`); add dedicated filtered export or streamed pages + dynamic `import('xlsx')`; deduplicate `productId`s via `db.getAll` inside `adminGetOrderById`; remove redundant `onAuthStateChanged` and `refreshInventoryAfterCancellation`; memoize `filteredOrders`; remove `statusRevision` remount key.
8. **Expected Improvement:** Bounded initial list load (e.g., 50 orders instead of thousands), smaller JSON payloads per order, zero client image waterfalls on order details.
9. **Implementation Risk:** Medium-High (must preserve `ownerId`, `profilesForOrders` fallback rules, `DeliveryTracking`, Shadowfax constraints, and cancellation restocking `restoreOrderStock`).
10. **Verification Criteria:** All 27 tests in `shipment.test.ts` + all server `checkoutStockService.test.js` & `security.test.js` order lifecycle/restock tests pass.

### 10.9 Customer Management
1. **Current Loading Workflow:** `AdminCustomers.tsx` calls `GET /api/admin/users?view=customers`, receives ALL users, filters archived profiles, re-sorts & filters on every render, runs 3 `.filter()` passes for cards, displays 10 by default (or all on expand/filter), and statically loads `xlsx`. Clicking a customer navigates to `CustomerDetailsPage.tsx`, which waits on redundant `onAuthStateChanged`, fetches `/api/admin/customers/:id` (fetching user + dual `orders` queries + N un-deduplicated `products/{id}` reads), THEN fetches `GET /api/membership/user/:id` (reading `users/{id}` AGAIN!), THEN loops sequentially calling `productApi.getProductById(pId)` for missing item images.
2. **Frontend Components:** `AdminCustomers.tsx`, `CustomerDetailsPage.tsx`.
3. **Backend Endpoints:** `GET /api/admin/users?view=customers`, `GET /api/admin/customers/:customerId`, `GET /api/membership/user/:userId`.
4. **Firestore Operations:** Unbounded `users.get()` + `auth.getUsers` in 100s; `users/{id}` + `orders.where('userId')` + `orders.where('user_id')` + un-deduplicated `products/{id}` reads + duplicate `users/{id}` in `getUserMemberships`.
5. **Confirmed Bottlenecks:** Unbounded `users` load; duplicate `users/{id}` read between customer detail and membership API; un-deduplicated per-item product reads on both server and client; redundant `onAuthStateChanged`; un-memoized sort/KPI `.filter()` passes; static `xlsx`.
6. **Root Cause:** Separate microservice-style endpoints (`customers/:id` and `membership/user/:id`) and lack of batched product lookup.
7. **Proposed Optimization:** Include membership status/dates (`membership`, `refundReview`) directly in `GET /api/admin/customers/:customerId` response (already fetched from `users/{customerId}` on line 75!) to remove the second roundtrip cleanly; batch unique `productId`s via `db.getAll` in `getCustomerWithOrders`; paginate `GET /api/admin/users`; memoize sort/filters & lazy-load `xlsx`; remove `onAuthStateChanged` from `CustomerDetailsPage`.
8. **Expected Improvement:** Removes 1 full API call + 1 Firestore read + N client HTTP calls on `CustomerDetailsPage`; bounds `AdminCustomers` memory and Firestore reads.
9. **Implementation Risk:** Low-Medium (preserve `historicalProfileIds` deduplication, `customerDirectory` archive filtering, and missing-profile handling tested in `checkoutStockService.test.js`).
10. **Verification Criteria:** Customer detail membership badge, refund review alert, historical order totals, and Excel export remain identical; `security.test.js` / `checkoutStockService.test.js` pass.

### 10.10 Supplier (Vendor) Management
1. **Current Loading Workflow:** `VendorDirectory` (`AdminVendors.tsx`) calls `GET /api/admin/vendors` (returns projected fields `name, businessType, category, phone, role`); `VendorProfile` calls `GET /api/admin/vendors/:id` + `GET /api/admin/vendors/:id/procurements`; `VendorEditor` / `VendorReceiptEditor` also fetch vendors; `exportVendors()` hits `GET /api/admin/vendors/export` and runs static `xlsx`.
2. **Frontend Components:** `AdminVendors.tsx` (`VendorDirectory`, `VendorProfile`, `VendorEditor`), `vendorApi.ts`.
3. **Backend Endpoints:** `GET/POST/PUT /api/admin/vendors/*`, `GET /api/admin/vendors/export`, `GET /api/admin/vendors/:id/certificate`.
4. **Firestore Operations:** `vendors.orderBy('name').select(...)` (clean projection!); `/export` reads all `vendors` + `procurements.select(...)`.
5. **Confirmed Bottlenecks:** `AdminVendors.tsx` (`1,761` lines) bundles all 6 vendor/procurement views into the main chunk; `vendorApi.ts` statically pulls `xlsx` into main bundle; `VendorDirectory` recomputes filters/exports inline without `useMemo`; `VendorReceiptEditor` fetches the entire vendor list even when navigated with `:vendorId`.
6. **Root Cause:** Monolithic multi-component page file and static Excel dependency.
7. **Proposed Optimization:** Split `AdminVendors.tsx` into separate route components loaded with `React.lazy`; lazy-import `xlsx` in `vendorApi.ts`; reuse single `GET /api/admin/vendors/:id` when `:vendorId` is in route params inside `VendorReceiptEditor`.
8. **Expected Improvement:** Strips ~1,700 lines + `xlsx` from initial bundle; eliminates full vendor list fetch on single-vendor receipt entry.
9. **Implementation Risk:** Low.
10. **Verification Criteria:** All 6 vendor/procurement routes, FSSAI certificate upload/download, and vendor XLSX export work identically.

### 10.11 Membership Management & Coupon Batches
1. **Current Loading Workflow:** `MembershipPage.tsx` defaults to `"members"` tab (`MembershipMembers`) while immediately firing `GET /api/membership` (plans) on mount (`lines 20, 30`). `MembershipMembers` calls `GET /api/admin/users` (ALL users!) and discards non-members in JS (`line 88`). Clicking `"coupons"` tab mounts `MembershipCoupons` (then leaves it mounted hidden forever), which fetches `GET /api/membership/coupons` (`PAGE_SIZE = 5` batches). Exporting batches loops serially over cursor pages (`lines 137-153`).
2. **Frontend Components:** `MembershipPage.tsx`, `MembershipMembers.tsx`, `MembershipCoupons.tsx`, `MembershipPlanModal.tsx`.
3. **Backend Endpoints:** `GET/POST/PUT/DELETE /api/membership/*`, `GET /api/admin/users`, `GET/POST /api/membership/coupons/*`, `POST /api/membership/coupon-batches/:batchId/disable`.
4. **Firestore Operations:** `membership.orderBy('duration').get()`, unbounded `users.get()` for members tab, paginated `membershipCouponBatches` (`limit(6)`) + subcollection/legacy reads + AES decryption (`membershipCouponService.js`).
5. **Confirmed Bottlenecks:** `MembershipMembers` downloads the ENTIRE user database (`GET /api/admin/users`) and invokes `auth.getUsers` on every non-member just to filter `isMember` on the client; eager plan fetch on default `"members"` tab; 4 `.filter()` KPI passes per keystroke in `MembershipMembers`; serial cursor pagination loop during coupon Excel export.
6. **Root Cause:** Reusing general `/admin/users` endpoint instead of a filtered members query.
7. **Proposed Optimization:** Add server filter `GET /api/admin/users?view=members` (querying `.where('isMember', '==', true)` + legacy compatibility/pagination) so non-members aren't read or serialized; lazy-fetch membership plans when opening `"plans"` tab; memoize member rows & counts (`useMemo`); add `/api/membership/coupons/export` (or larger page param for export) while keeping interactive `PAGE_SIZE = 5` UI pagination intact. Preserve UVM identifiers, coupon encryption/hash lookup, and Razorpay fields!
8. **Expected Improvement:** Reduces Firestore `users` reads and Auth `getUsers` RPCs proportional to `(1 - memberRatio)` (typically >70–90% fewer reads); faster tab load.
9. **Implementation Risk:** Medium (must verify legacy `isKpMember` users also appear alongside `isMember` if any lack `isMember`).
10. **Verification Criteria:** Active/Expired counts, Online (`razorpay`) vs Offline (`coupon`) source badges, UVM display, batch issuing/disabling, and coupon tests in `server/tests/security.test.js` pass.

### 10.12 Shipment Booking and Tracking (Shadowfax Integration)
1. **Current Loading Workflow:** On `AdminOrders` / `AdminOrderDetails`, changing status to `"processing"` sends `PATCH /api/orders/:orderId/status` (`deliveryCity`). Backend (`processingShipment.js:32-52`) forwards Bearer token to Storefront `/api/logistics/orders/:id/process-shipment` (`timeout: 40000` -> Storefront books Shadowfax 360 AWB and updates order). `DeliveryTracking.tsx` reads order milestones (`placedDate`, `processingDate`, `shippedDate`, `outForDeliveryDate`, `deliveredDate`) and triggers `POST /api/orders/:orderId/track/refresh` (`timeout: 15000/20000`) on manual refresh or initial render.
2. **Frontend Components:** `DeliveryTracking.tsx`, `OrderProgress.tsx`, `OrderCancellationNotice.tsx`, `shipment.ts`, `orderProgress.ts`, `deliveryCity.ts`.
3. **Backend Endpoints:** `PATCH /api/orders/:orderId/status`, `POST /api/orders/:orderId/track/refresh`, `processingShipment.js`, `orderMilestones.js`.
4. **Firestore Operations:** Inside `adminUpdateOrderStatus`, atomic `runTransaction` validates `isShadowfaxManaged`, `isCarrierStage`, `bookingPending`, and shipment booking lock before updating non-carrier milestones or restocking (`orderController.js:231-261`).
5. **Confirmed Bottlenecks:** `AdminOrderDetails.tsx:266,671` increments `statusRevision` in `<DeliveryTracking key={...}>`, forcibly unmounting/remounting the tracking panel; long blocking HTTP waits (`15s–40s`) tie up an Express worker socket per request without request cancellation (`AbortController`) on route exit; otherwise backend ownership & transaction checks are concise and secure.
6. **Root Cause:** Key-based component remount + synchronous cross-service HTTP proxy to Storefront.
7. **Proposed Optimization:** Remove `key={statusRevision}` remount on `DeliveryTracking`; wire `AbortController` to tracking refresh; ensure HTTP keep-alive agent is enabled on Node `axios` client to Storefront (`processingShipment.js`) to save TLS handshakes on Cloud Run calls. **Preserve all 5-stage progress rules, carrier timestamp ownership, `bookingPending` guards, and AWB validations unchanged.**
8. **Expected Improvement:** Saves TLS setup overhead (50–150 ms) on warm Storefront proxy calls and prevents unnecessary UI unmount flicker/re-execution.
9. **Implementation Risk:** Very Low (keep-alive agent & removing React `key` remount do not alter business state).
10. **Verification Criteria:** All 20 `orderProgress.test.ts` + 27 `shipment.test.ts` + 2 `deliveryCity.test.ts` tests and all Shadowfax security tests in `server/tests/checkoutStockService.test.js` pass.

### 10.13 Reports and Analytics (`FinanceAnalysis`, `ProductAnalysis`, `Reports`)
1. **Current Loading Workflow:**
   - `FinanceAnalysis`: Fetches categories + full `/variants` + full `/orders` + runs `loadDashboardStats` multiple times on mount -> calculates trend line client-side ($O(O \cdot I \cdot V)$) -> runs `filterDataByDateRange` 8–9 times per render -> renders Recharts graphs + statically imported `xlsx`.
   - `ProductAnalysis`: Calls `categoryApi.getAll({ active: true })` + `/dashboard/stats` -> renders Recharts Pie/Bar + CSV export (inline `new Date()` in render body).
   - `Reports`: Defaults `startDate` to `"2025-09-01"` (`Reports.tsx:47`), immediately calling `GET /api/admin/reports/invoices` (sequential `users` + `addresses` N+1 on backend!) + statically bundles `xlsx`.
2. **Frontend Components:** `FinanceAnalysis.tsx` (`718` lines), `ProductAnalysis.tsx` (`691` lines), `Reports.tsx` (`291` lines).
3. **Backend Endpoints:** `GET /api/dashboard/stats`, `GET /api/variants`, `GET /api/orders`, `GET /api/categories`, `GET /api/admin/reports/invoices`.
4. **Firestore Operations:** Full DB scans on `/dashboard/stats`, `/variants`, `/orders`; sequential 2×N per-order `users`/`addresses` lookups in `reportController.js`.
5. **Confirmed Bottlenecks:** Redundant triple-loading (`orders` + `variants` + `/dashboard/stats`) in `FinanceAnalysis`; duplicate Effect 3 invocations on mount; 8× per-render recomputation; N+1 `reportController` reads + hardcoded `"2025-09-01"` default window growing indefinitely; static `recharts` + `xlsx` weight.
6. **Root Cause:** Client & server analytics were added incrementally without a unified bounded aggregation endpoint or memoized derived transforms.
7. **Proposed Optimization:**
   - `FinanceAnalysis`: Eliminate redundant `/variants` + `/orders` + multiple `/dashboard/stats` calls by extending the bounded analytics endpoint to return daily `revenueChart` + inventory value (or only compute from bounded date-range orders); fix Effect 3 dependencies; replace `variants.find` with `Map` lookup; memoize `filteredChartData` & summary KPIs once with `useMemo`; dynamically `import('xlsx')`.
   - `ProductAnalysis`: Stabilize `now` date initializers + `AbortController` + lazy route split.
   - `Reports`: Default `startDate` to start of current month (or last 30 days) matching Dashboard instead of `"2025-09-01"`; in `reportController.js`, filter `.where('status', '==', 'delivered')` (via composite index) and batch unique `users` + `addresses` with `db.getAll()`; dynamically `import('xlsx')`.
8. **Expected Improvement:** Eliminates repeated full-collection reads in `FinanceAnalysis` & cuts 2×N sequential DB reads in `Reports` to ~2 batched calls; removes redundant render CPU spikes.
9. **Implementation Risk:** Medium (must verify GST inclusive breakdown in `reportController` & exact financial revenue matching `orderPricing`/`Variant prices`).
10. **Verification Criteria:** Revenue KPIs, category pie/bar charts, and GST tax columns (`CGST`/`SGST`/`IGST`/Cess/Round-off) match pre-optimization exports on sample orders; `gstCalculations.test.ts` (69 tests) passes.

### 10.14 Invoice Generation
1. **Current Loading Workflow:** On `PATCH /api/orders/:id/status` -> `delivered`, `orderController.js:264-304` re-fetches order, calls `generateInvoicePdf`, uploads PDF to Firebase Storage (`bucket.file().save()`), and stores `invoiceUrl`. On Admin download/print (`GET /api/orders/:id/invoice`, `orderController.js:400-424`), backend ALWAYS regenerates PDF in memory from scratch and streams privately (`Cache-Control: private, no-store`).
2. **Frontend Components:** `orderApi.ts` (`downloadInvoiceFile`, `printInvoice`), `AdminOrders.tsx`, `AdminOrderDetails.tsx`.
3. **Backend Endpoints:** `GET /api/orders/:orderId/invoice`, `PATCH /api/orders/:orderId/status`.
4. **Firestore & Storage Operations:** `ordersCollection.doc(orderId).get()`, Firebase Storage write on `delivered`, local filesystem read of `server/assets/univillage-logo.jpeg` (`899,292 bytes`!).
5. **Confirmed Bottlenecks:** `899 KB` JPEG logo loaded/decoded by `pdfkit` inside `generateInvoicePdf` on every single PDF generation; full regeneration on every admin download/print (note private-streaming security design prevents using the tokenized `invoiceUrl` directly).
6. **Root Cause:** High-res raw logo file + synchronous per-request PDF rendering without asset caching.
7. **Proposed Optimization:** Pre-optimize/downscale `univillage-logo.jpeg` (rendered at `125×75 pt` on invoice -> ~20–40 KB optimized JPEG/PNG yields crisp 300 DPI print at <5% of current size) and cache the logo `Buffer` once at module startup (`invoicePdf.js`) instead of reading disk every invoice; optionally stream private Storage object via Admin SDK for already-`delivered` orders whose `invoiceUrl` & `INVOICE_TEMPLATE_VERSION` match and `updatedAt <= invoiceDate` (preserving private admin-only auth enforcement!).
8. **Expected Improvement:** Cuts per-invoice PDF size, RAM spike, and CPU generation time dramatically inside `512Mi` Cloud Run container while maintaining private streaming security.
9. **Implementation Risk:** Low-Medium (must preserve private-streaming security tested in `security.test.js` test #1 and identical statutory GST layout).
10. **Verification Criteria:** `security.test.js` invoice privacy tests pass; downloaded invoice visual layout, GST numbers, and file size validated.

### 10.15 Traceability & Product Code Integrity *(Discovered Backend Module)*
1. **Current Loading Workflow:** Exposed via 9 endpoints under `/api/admin/traceability/*` (`adminRoutes.js:24-57`), handled by `traceabilityAdminController.js` and `traceabilityRootService.js`. No React UI routes call these yet. Note `ProductController` & `deleteProduct` call `createProductWithTraceabilityRootTransaction`, `syncTraceabilityRootFromProduct`, and `markTraceabilityRootDeletedForProduct` automatically on catalog writes.
2. **Frontend Components:** None currently routed (`App.tsx`).
3. **Backend Endpoints:** `/api/admin/traceability/issue-types`, `/integrity/:productId`, `/orphan-roots`, `/repair/*`, `/codes`, `/change-code`, `/rebuild-code-registry`, `/reconcile`.
4. **Firestore Operations:** `validateProductTraceability` (`traceabilityRootService.js:667-671`) reads ALL `products`, then loops **sequentially** awaiting `traceabilityRoots.doc(p.traceabilityDocId).get()`; `findOrphanRoots` (`lines 782-787`) reads `limit` roots then sequentially checks `products/{pid}`.
5. **Confirmed Bottlenecks:** Sequential N+1 root/product reads in admin diagnostic tools (out of hot user path, low execution frequency).
6. **Root Cause:** Imperative loops instead of `db.getAll`.
7. **Proposed Optimization:** Batch root/product checks with `db.getAll` inside `validateProductTraceability` and `findOrphanRoots` when refactored. Zero priority for UI bundle impact until a Traceability Admin screen is built.
8. **Expected Improvement:** 10× faster diagnostic audits on large catalogs.
9. **Implementation Risk:** Very Low.
10. **Verification Criteria:** Orphan detection and traceability code integrity checks match existing behavior.

### 10.16 Settings and User / Admin Access Management
1. **Current Loading Workflow:** No standalone `/admin/settings` UI route exists in `App.tsx` or `Sidebar.tsx`. User/admin provisioning consists of `/admin/signup` (`AdminSignupLogin.tsx` -> `POST /api/auth/admin/signup`), `/admin/forgot-password` (`ForgotPassword.tsx`), and CLI scripts `server/registerAdmin.js` + `server/scripts/updateAdminEmail.js`. Note `AdminSignupLogin.tsx:57-86` creates a Firebase user first and then calls `POST /admin/signup`, which rejects non-admins with `403`, triggering immediate `firebaseUser.delete()` rollback.
2. **Frontend Components:** `AdminSignupLogin.tsx`, `ForgotPassword.tsx`.
3. **Backend Endpoints:** `POST /api/auth/admin/signup` (`[firebaseAuth, requireAdmin]`), CLI scripts.
4. **Firestore Operations:** `admin/{uid}` & `users/{uid}` writes (`authController.js:51-71`).
5. **Confirmed Bottlenecks:** `AdminSignupLogin` and `ForgotPassword` are statically bundled into main chunk despite rare usage (also both import `lucide-react` while the app mostly uses `react-icons`).
6. **Root Cause:** Static imports in `App.tsx:13,17`.
7. **Proposed Optimization:** Lazy-load `/admin/signup` and `/admin/forgot-password` alongside main routes. Ensure all existing admins have custom claims (`isAdmin: true, role: 'admin'`) via `registerAdmin`/`updateAdminEmail` so runtime `requireAdmin` never falls back to Firestore `admin/{uid}`.
8. **Expected Improvement:** Minor bundle & runtime Firestore read savings.
9. **Implementation Risk:** Low.
10. **Verification Criteria:** Admin signup from an authenticated admin session, password reset email, and RBAC rejection tests remain intact.

---

## 11. File-Wise Findings

| Finding ID | File and line | Module | Issue | Evidence | Performance impact | Recommended fix | Priority | Risk | Optimization Status |
|---|---|---|---|---|---|---|---|---|---|
| **F-01** | `client/src/App.tsx:1-27` | Core / Router | All 24 page components statically imported into single bundle | `client/dist/assets/index-COnIsuRe.js` = `2,225,357 B` (`585.19 KB` gzip); `vite_build.txt:25-26` | **Massive initial JS parse/download penalty** on login & every cold load | Convert all admin routes to `React.lazy()` + `<Suspense fallback={<Loader />}>` | **P0** | Low | **Implemented & Verified** (`71` JS chunks; entry `85.88 KB` gzip) |
| **F-02** | `server/routes/dashboard.js:59-117, 360-369, 408` | Dashboard / Analytics | Unbounded `orders.get()`, full `users.get()` for `.size`, N+1 `variants` queries, verbose logging | `dashboard.js:59,60,90,108,360-369`; confirmed in code | **$O(O+U+P+V)$ reads per call**, huge latency & Firestore cost spike | Use `users.count().get()`, bounded `orders` `where('createdAt','>=',...)`, single `collectionGroup('variants')`, remove `console.log` dump | **P0** | Med | **Implemented & Verified** (`users.count()`, bounded `.select()`, concurrency-10 variants, `inFlightStats` coalescing, logs stripped) |
| **F-03** | `client/src/pages/admin/AdminProducts.tsx:91-99` | Products | Calls `fetchDashboardStats()` on every mount just for `outOfStockVariants.length` | `AdminProducts.tsx:93,99` | **Full DB scan** (`orders`+`users`+`products`+`variants`) triggered simply by opening Products | Derive out-of-stock count from already-fetched `GET /api/products` (or light count) & remove `fetchDashboardStats()` | **P0** | Low | **Implemented & Verified** (`/dashboard/stats` removed; uses `/products?includeStockAlerts=true`) |
| **F-04** | `client/src/pages/admin/FinanceAnalysis.tsx:111-210` | Reports / Analytics | Mounts with `/categories`, `/variants`, `/orders` AND triggers `/dashboard/stats` multiple times via Effect 3 deps | `FinanceAnalysis.tsx:74-81,115-118,151-210` | **2–4× redundant full-DB reads** & massive JSON payloads on one page mount | Consolidate into one bounded analytics call or derive directly once; fix `useEffect` dependency chain + add `AbortController` | **P0** | Med | **Implemented & Verified** (lazy initial dates, single parallel mount path, `AbortController`) |
| **F-05** | `client/src/context/AdminContext.tsx:68-163` & `ProtectedRoute.tsx:13-19` | Auth / Bootstrap | Whole UI blocks on spinner during `onAuthStateChanged` + serial `POST /api/auth/admin/login` (plus Cloud Run `min=0` cold start) | `AdminContext.tsx:80,152-159`; `deploy.inventory.backend.testing.ps1:118` | **Multi-second blank/spinner blocking** on every cold page reload | Fast-path valid ID token admin claims to render shell while revalidating; consider Cloud Run `--min-instances=1` for prod | **P0** | Med | **Implemented (Client) / Infra Config Pending** (optimistic claim hydration in `AdminContext`; Cloud Run `min-instances` unchanged) |
| **F-06** | `server/controllers/VariantController.js:141-163` | Products / Variants | `getVariantById` fetches **entire `collectionGroup('variants')`** & scans with `.find()` | `VariantController.js:148-149` | **$V$ reads + full variant payload transfer** to fetch 1 variant | Always route with `productId` when available; index `variantId` field for `.where(...).limit(1)` fallback | **P0** | Low | **Implemented & Verified** (`?productId=` direct read + zero-field `.select()` scan before matched doc `.get()`) |
| **F-07** | `server/controllers/VariantController.js:94-113` | Products / Variants | `getAllVariants` loops **sequentially** `for (productDoc)` awaiting `variants.get()` | `VariantController.js:99-107` | **$P$ serial Firestore RTTs** blocking variant APIs (`OutOfStockPage`, `FinanceAnalysis`) | Replace loop with single `db.collectionGroup('variants').get()` | **P1** | Low | **Implemented & Verified** (bounded parallel batches `concurrency <= 10` + `.select()` projection) |
| **F-08** | `server/controllers/reportController.js:116-171` & `Reports.tsx:47` | Reports / Invoices | `Reports.tsx` defaults `startDate="2025-09-01"`; backend discards non-`delivered` in JS & runs **2×N sequential `users`/`addresses` reads** | `reportController.js:131-166`; `Reports.tsx:47` | Growing unbounded scan + **2×$O_{r,\text{del}}$ serial reads** without deduplication | Default to current month/30d; filter `status == 'delivered'` in Firestore; batch unique `users` & `addresses` via `db.getAll()` | **P1** | Med | **Implemented (Index Deploy Pending)** (`30d` default, `AbortController`, `.select()`, batched `db.getAll` users/addresses; `.where(status)` held until `firestore.indexes.json` deploy) |
| **F-09** | `client/src/services/adminComboService.ts:134-263` & `firebase.ts:2-27` | Combos / Bundle | Uses client `firebase/firestore` `getDocs` + N+1 variants in browser, pulling Firestore SDK into entry bundle | `adminComboService.ts:1-13,136,147`; `AdminCombos.tsx:57`; `dist` bundle marker `'firebase/firestore'` | **Direct Firestore SDK bloat** in client JS + client N+1 reads on `/combos` mount | Move combo CRUD + picker to Express `/api/admin/combos` (using `collectionGroup`) and fetch picker only when modal opens; remove `getFirestore` | **P1** | Med | **Implemented & Verified** (`firebase/firestore` removed; Express `/admin/combos` CRUD + lazy modal picker) |
| **F-10** | `client/src/pages/admin/AdminOrders.tsx:14-15`, `AdminCustomers.tsx:13-14`, `FinanceAnalysis.tsx:13-14`, `OutOfStockPage.tsx:1-2`, `Reports.tsx:5-6`, `vendorApi.ts:2-3` | Bundle | Static `import * as XLSX from "xlsx"` & `file-saver` across 6 statically loaded modules | `dist` bundle marker `'xlsx'`; `client/node_modules/xlsx` = `7.3 MB` on disk | Ships full Excel parser/serializer to users who never click Export | Switch all 6 sites to dynamic `await import("xlsx")` inside export handlers (matching `MembershipCoupons.tsx:139`) | **P1** | Low | **Implemented & Verified** (`xlsx-DkH2s96g.js` isolated to lazy chunk; `0` refs in entry) |
| **F-11** | `server/controllers/ProductController.js:127` & `productStockService.js:33-50` | Products / Categories | `attachStockStatusToMany` runs N+1 `products/{id}/variants` queries on `GET /api/products` and `GET /api/categories/:id/products` | `productStockService.js:19,33-36` | **$P$ parallel subcollection reads** on every product catalog visit | Fetch variants once via `collectionGroup('variants').select('units_in_stock','inStock','stockStatus')` | **P1** | Low | **Implemented & Verified** (bounded `concurrency = 10` + `.select(...)` variant projection + batched categories) |
| **F-12** | `server/services/categoryMembershipService.js:60-103` | Categories | `getCategoryProducts` reads ALL `categories` + sequential per-product reads + N+1 variants | `categoryMembershipService.js:73,84-90,102` | **$C + M_c + M_c$ reads** sequentially | Fetch single target category doc, batch products with `db.getAll()`, resolve stock via single `collectionGroup` or projection | **P1** | Low | **Implemented & Verified** (parallel metadata queries + `db.getAll` product batching + parallel sync/remove) |
| **F-13** | `server/controllers/orderController.js:189-215` & `AdminOrders.tsx` | Orders | Unbounded `orders.orderBy('createdAt').get()` with full nested items/addresses; zero DOM pagination | `orderController.js:191`; `AdminOrders.tsx:182,579` | Large network payloads + full DOM row render spikes as orders grow | Implement cursor pagination (`limit(50)`/`startAfter`), status/date query filters, summary `.select()`, and UI pagination | **P1** | Med | **Partial (Client Paginated)** (`AdminOrders` 50/page pagination + `useMemo`; server retains full list compatibility) |
| **F-14** | `server/controllers/adminController.js:24-57` & `MembershipMembers.tsx:72,88` | Customers / Membership | Unbounded `users.get()` + `auth.getUsers` called even by Membership tab, which discards non-members in JS | `adminController.js:26-27`; `MembershipMembers.tsx:72,88` | Full **$U$ reads + Auth RPCs** on every Customers or Membership visit | Add cursor pagination + `?view=members` Firestore filter (`isMember == true` + legacy coverage) | **P1** | Med | **Partial (`?view=members` & `.select` Done / Cursor Pending)** (`getAllUsers` skips non-member `verifiedPhones` & projects fields) |
| **F-15** | `server/controllers/adminController.js:130-166`, `orderController.js:335-371` & `CustomerDetailsPage.tsx:174-225` | Customers / Orders | Un-deduplicated `products/{id}` reads per line item; client fetches redundant `/membership/user/:id` (`users/{id}` read #2!) + sequential product loop | `adminController.js:139`; `orderController.js:344`; `CustomerDetailsPage.tsx:175,209` | Repeated reads of identical `productId` & double `users/{id}` read + slow detail waterfall | Deduplicate & batch `db.getAll(...productRefs)` on backend; embed `membership` inside `/admin/customers/:id` response | **P1** | Low | **Implemented & Verified** (batched `productReader` on backend, embedded `membership`, parallel client item image fallback) |
| **F-16** | `client/package.json:18-64` & `vite.config.ts:17-35` | Build / Config | **31 unused deps** + misplaced `@tailwindcss/vite`; no `manualChunks` in Vite; 3 separate icon packs (`react-icons`, `lucide-react`, `@heroicons`) | Read-only dependency audit against `client/src/` | Install/CI bloat, suboptimal long-term chunk caching | Remove unused deps after audit, add `manualChunks` (`react-vendor`, `charts`, `firebase`), standardize icons | **P1** | Low | **Partial (`manualChunks` Done / `npm uninstall` Online Pending)** (lockfile safety preserved offline) |
| **F-17** | `client/src/pages/admin/FinanceAnalysis.tsx:224, 541-680` | Analytics / UI | `filterDataByDateRange()` invoked **8–9× per render**; $O(O \cdot I \cdot V)$ `.find()` loop in `calculateRevenueTrends` | `FinanceAnalysis.tsx:224,258,541-680` | Unnecessary CPU jank during date picker / card updates | Memoize filtered slice & summary stats via single `useMemo`; use `Map` for variant price lookup | **P1** | Low | **Implemented & Verified** (`variantsById` `Map` + `useMemo` `trendSummary` & `todayMaxDate`) |
| **F-18** | `server/routes/procurementRoutes.js:138-177` & `AdminVendors.tsx:1328` | Procurement / Vendors | Unbounded procurement lists; `/export` fetches full inline base64 attachments (`line 158`); `VendorReceiptEditor` fetches all vendors | `procurementRoutes.js:140,158`; `AdminVendors.tsx:1328` | Unnecessary Firestore egress & Node heap pressure on exports; extra fetch on receipt entry | Use `.select()` excluding `attachment` blob in `/export`, paginate `GET /procurements`, fetch single vendor when `:vendorId` present | **P1** | Low | **Partial (`.select` & Receipt Skip Done / Cursor Pending)** (`/export` excludes blobs; `VendorReceiptEditor` skips list fetch) |
| **F-19** | `client/src/pages/admin/VariantDetailsPage.tsx:145-175, 208-220` | Variants | Auto-refetches all variants on `visibilitychange`, `window.focus`, and `500ms` post-mutation timers | `VariantDetailsPage.tsx:150-170,208,218` | Repeated network/Firestore variant reads when switching tabs or editing | Remove focus/visibility auto-polling (keep manual Retry/Refresh); trust mutation response without `500ms` re-fetch | **P1** | Low | **Implemented & Verified** (`30s` cooldown + removed post-save `500ms` `setTimeout` refetches) |
| **F-20** | `client/src/services/api/orderApi.ts:143-167`, `AdminOrders.tsx:230`, `AdminOrderDetails.tsx:256` | Orders | `refreshInventoryAfterCancellation` executes sequential `GET /variants/product/:id` for every item and discards results | `orderApi.ts:143-167` | Wasted sequential HTTP & Firestore variant reads after order cancellation | Remove dead sequential refetch helper (replace only if targeted cache invalidation is added) | **P2** | Low | **Implemented & Verified** (removed completely) |
| **F-21** | `client/src/components/admin/categories/CategoryForm.tsx:2-3` | Categories / Bundle | Direct `firebase/storage` import pulls Storage client SDK into main bundle | `CategoryForm.tsx:2-3`; `dist` bundle marker `'firebase/storage'` | Extra Firebase Storage SDK weight in main chunk | Reuse backend upload controller (`imageUploadController.js`) or dynamically `import("firebase/storage")` on file submit | **P2** | Low | **Implemented & Verified** (dynamic `import("firebase/storage")`, absent from entry chunk) |
| **F-22** | `client/src/services/firebase/firebase.ts:3,24,48` | Firebase Init / Bundle | Eagerly initializes `getAnalytics` (0 consumers) & exports unused Firestore helpers (`line 48`) | Programmatic import check (`analytics`: only `firebase.ts`) | Extra SDK initialization & bundle weight (`'firebase/analytics'` in `dist`) | Remove `getAnalytics`/`analytics` initialization and dead `firebase/firestore` re-exports | **P2** | Low | **Implemented & Verified** (`getFirestore` & dead exports removed; `firebase/analytics` lazy) |
| **F-23** | `server/services/invoicePdf.js:429-436` & `server/assets/univillage-logo.jpeg` | Invoices | Embeds **899 KB** JPEG disk asset on every PDF generation; disk read repeated per invoice | `server/assets/univillage-logo.jpeg` = `899,292 B`; `invoicePdf.js:432` | Heavy memory/CPU & slow PDF stream generation inside `512Mi` Cloud Run container | Resize/recompress logo to ~25–45 KB and cache file `Buffer` once at module load | **P2** | Low | **Partial (`RAM Cache` Done)** (`getLogoData()` caches buffer in RAM; JPEG asset compression optional) |
| **F-24** | `client/src/pages/admin/AdminOrders.tsx:125`, `AdminOrderDetails.tsx:128`, `CustomerDetailsPage.tsx:144` | Auth / Pages | Redundant `onAuthStateChanged` listeners inside routes already guarded by `<ProtectedRoute>` | Three pages subscribe independently to Firebase `auth` | Extra async wait ticks & listener overhead | Remove page-level `onAuthStateChanged` and fetch directly on mount (auth verified by `AdminContext`) | **P2** | Low | **Implemented & Verified** (removed from all 3 pages) |
| **F-25** | `client/src/App.tsx:67-232` | Core / Routing | Redundant `<ProtectedRoute>` wrapped individually around 16 child routes inside `<ProtectedRoute><Layout /></ProtectedRoute>` | `App.tsx:58,67-232` | 16 redundant context consumer guards | Keep single `<ProtectedRoute>` wrapping `/admin` `<Layout />` | **P2** | Low | **Implemented & Verified** (single outer `<ProtectedRoute>` in `App.tsx`) |
| **F-26** | `client/src/pages/admin/AdminProducts.tsx:50,119-134` | Products | Uses `useEffect` + `useState` for derived `filteredProducts` | `AdminProducts.tsx:119-134` | Extra double render on every search keystroke or catalog load | Replace with `useMemo` | **P2** | Low | **Implemented & Verified** (`useMemo`) |
| **F-27** | `client/src/pages/admin/AdminCustomers.tsx:117-256` & `MembershipMembers.tsx:86-122` | Customers / Membership | Re-sorts full array + runs 3–4 separate `.filter()` loops for KPI counters on every render | `AdminCustomers.tsx:117-145,237,249,256`; `MembershipMembers.tsx:86-121` | Unnecessary CPU iterations on filter/search typing | Compute mapped rows, filtered rows, and aggregate counts in single-pass `useMemo` | **P2** | Low | **Implemented & Verified** (single-pass `useMemo` on both pages) |
| **F-28** | `client/src/pages/admin/OutOfStockPage.tsx:23-27,68-104,183` | Products / Variants | Sequential `getAllProducts` -> `getVariants`; `console.log('Rendering variant:', variant)` per row in `.map()` | `OutOfStockPage.tsx:23,27,183` | Waterfall delay + console serialization overhead per render | Fetch in `Promise.all` (or compute from one endpoint); remove `console.log` inside render loop | **P2** | Low | **Implemented & Verified** (`useMemo` + removed row `console.log` + dynamic `xlsx`) |
| **F-29** | `client/src/pages/admin/MembershipPage.tsx:29-31,176` & `MembershipCoupons.tsx:137-153` | Membership | Eagerly fetches `/membership` plans while on `"members"` tab; serial cursor crawl for batch Excel export | `MembershipPage.tsx:30,176`; `MembershipCoupons.tsx:137-153` | Extra startup request on `"members"` visit; N serial HTTP requests on export | Fetch plans lazily when `"plans"` tab opens; add dedicated `/coupons/export` endpoint or larger export `pageSize` | **P2** | Low | **Implemented & Verified** (deferred `"plans"` fetch + `limit=50` on coupon batch export) |
| **F-30** | `server/controllers/CategoryController.js:40-62,154-180,425-441` & `ProductController.js:35-52` | Categories / Products | 4 sequential slug check queries; sequential `categories/{id}` reads during product/category updates | `CategoryController.js:41-56,155-173,436`; `ProductController.js:41-50` | 2–4× latency overhead on category/product writes & slug lookup | Parallelize 4 slug checks via `Promise.all` + `.limit(1)`; batch category reads via `db.getAll()` | **P2** | Low | **Implemented & Verified** (parallel slug queries + `createRequestDocumentReader` category batching) |
| **F-31** | `server/services/processingShipment.js:20-40` & `AdminOrderDetails.tsx:93,266,671` | Orders / Shadowfax | `statusRevision` key remounts `<DeliveryTracking>`; Storefront proxy `axios` creates fresh TLS connections; missing `AbortController` | `AdminOrderDetails.tsx:671`; `processingShipment.js:20,36` | Component unmount flicker + extra TLS handshake latency on Cloud Run proxy calls | Remove `statusRevision` remount `key`; configure persistent HTTPS `Agent({ keepAlive: true })`; support `AbortController` | **P2** | Low | **Implemented & Verified** (removed `statusRevision` remount + added HTTP/HTTPS keep-alive agent) |
| **F-32** | `client/src/services/api/api.ts:64-78` | API Client | Axios 401 retry calls global `axios(originalRequest)` instead of `api.request(originalRequest)`, bypassing instance config | `api.ts:73` | Failed or misrouted token-refresh retries if `baseURL` or interceptors are required | Replace `axios(originalRequest)` with `api.request(originalRequest)` (with retry guard `_retried`) | **P2** | Low | **Implemented & Verified** (`_retry` + `api.request` + `requestCache.ts`) |
| **F-33** | `client/nginx.conf:1-15`, `server/index.js`, `server/package.json:31-36` | Infrastructure | `nginx.conf` lacks explicit `gzip` & immutable asset caching; Express lacks HTTP `compression` / security cleanup; 4 unused server deps (`firebase`, `jspdf`, `jspdf-autotable`, `nodemon`) in Docker prod image | `nginx.conf:1-15`; `server/package.json:31-36`; `Dockerfile:7` | Uncompressed asset/JSON transfers in Docker/Cloud Run; larger backend container image | Add `gzip on` + `Cache-Control: immutable` on `/assets/` in `nginx.conf`; drop 4 unused deps from `server/package.json` (`nodemon` -> `devDependencies`) | **P2** | Low | **Partial (`nginx.conf` Done / `package.json` Online Pending)** (`gzip` + cache headers active in Nginx) |
| **F-34** | `client/src/pages/admin/ProductAnalysis.tsx:41,506,521` & `client/src/pages/admin/*.tsx` | Frontend Requests | `new Date()` allocated per render in `ProductAnalysis`; missing `AbortController` across all pages except `StockManagement` | `ProductAnalysis.tsx:41,506,521`; `StockManagement.tsx:314` | Potential stale state race conditions on fast filter/route switches | Standardize `AbortController` cleanup & memoize initial `today` / date bounds | **P2** | Low | **Implemented & Verified** (`ProductAnalysis` merged/lazy init + `AbortController` across core pages) |
| **F-35** | `server/services/traceabilityRootService.js:667-671, 782-787` | Traceability | Sequential single-doc reads in `validateProductTraceability` and `findOrphanRoots` | `traceabilityRootService.js:671,787` | Slow admin integrity diagnostics as product catalog grows | Batch via `db.getAll` | **P3** | Low | **Implemented & Verified** (`createRequestDocumentReader` `db.getAll` batching) |
| **F-36** | `client/src/App.css`, `client/src/components/common/Card.tsx`, `server/controllers/dashController.js`, `client/src/utils/gstCalculations.ts:175+`, `vite_build.txt:11` | Cleanup | Confirmed zero runtime callers: `App.css` (`0 B`), `Card.tsx`, `dashController.js` (`0 B`), `calculateProductGST`/`calculateOrderGST`/`calculateCartGST`; mixed dynamic/static import of `variantApi.ts` | Verified zero imports/references across all repo TS/TSX/JS files | Repository clutter & Rollup chunk warning | Archive/remove genuinely unused files & dead functions in Phase 5 after full verification | **P3** | Low | **Partial** (`0` Rollup warnings, logs & GST dead exports cleaned; 0-import files preserved safely on disk) |

---

## 12. Proposed Optimization Architecture

### 12.1 Technology Evaluation: Existing Stack vs. New Dependencies
- **State & Caching Library Evaluation:** `package.json` includes unused `@reduxjs/toolkit` and `react-redux`, while actual state relies strictly on `React Context` + `useState` + `axios`. **Recommendation: Do NOT introduce React Query / TanStack Query or activate Redux** in this optimization roadmap (staying consistent with constraint *"Do not introduce unnecessary architectural complexity"*). Instead, add a tiny (~60–80 line) typed `requestCache` module on top of `client/src/services/api/api.ts` providing:
  1. **In-flight deduplication** (`Map<string, Promise>`) — prevents duplicate concurrent GETs when multiple components mount together.
  2. **`AbortController` propagation** — cancels abandoned requests on navigation/filter changes.
  3. **Targeted, consistency-safe TTL caching** (`ttlMs = 0` default for stock, orders, tracking, balances, and analytics; `30s–60s` opt-in ONLY for low-churn reference lists: categories, membership plans, vendor summaries) + **explicit invalidation helpers** triggered immediately inside `categoryApi`, `membershipApi`, `vendorApi`, `productApi`, `variantApi`, and `orderApi` write methods.
- **Code Splitting & Bundling:** Native `React.lazy` + `Suspense` (React 19 built-in), native Vite/Rollup `build.rollupOptions.output.manualChunks`, and native ES dynamic `import("xlsx")` require **zero new dependencies**.

### 12.2 Architectural Design Across Layers
1. **Application Initialization & Auth Fast-Path:**
   - Trim entry bundle to React core + Router + `AdminContext` + Firebase Auth + Toastify (`~150–250 KB gzip` target vs `585.19 KB` gzip).
   - Remove `getAnalytics`, `getFirestore`, and `getStorage` from immediate app entry (`firebase.ts`).
   - Inside `AdminContext`, inspect `await user.getIdTokenResult()` immediately: if signed-in token carries `isAdmin === true || role === 'admin'`, allow `<ProtectedRoute>` to render `<Layout />` shell & start page requests concurrently while validating `POST /api/auth/admin/login` in the background (rolling back to `/admin/login` or error banner immediately if `401`/`403` returns). For accounts lacking claims, keep loading screen during verification and run one-time claims sync via admin script.
2. **Route-Level & Feature-Level Lazy Loading:**
   - Lazy-load all 21 admin pages + split `AdminVendors` into separate lazy route chunks.
   - Lazy-load `xlsx` + `file-saver` on export click across all 6 consumers.
   - Move Combo CRUD/Picker and Category Image Upload onto Express backend endpoints so `firebase/firestore` and `firebase/storage` are completely eliminated from client bundles.
3. **API Request Lifecycle & Pagination:**
   - Standardize paginated responses `{ items, nextCursor, hasMore, totalCount? }` for `GET /api/orders`, `GET /api/admin/users`, and `GET /api/admin/procurements`, mirroring the clean pattern already used in `warehouseStockService.getMovements` (`pageSize = 25`) and `membershipCouponService.listBatches`.
   - Convert full-list endpoints into lightweight `.select(...)` summary projections for tables; move CSV/XLSX multi-record exports to dedicated `/export` endpoints without binary base64 blobs (`attachment`) or unpaginated table bloat.
4. **Firestore Query Optimization Policy:**
   - Enforce bounded date/status filters at the Firestore query layer, not in JavaScript loops.
   - Replace `.get().size` with `.count().get()`.
   - Collapse all N+1 product/variant loops into single `collectionGroup('variants')` reads or batched `db.getAll(...refs, { fieldMask })` (batches of 100).
   - Commit `firestore.indexes.json` defining exact composite indexes (`orders: (status, createdAt desc)`, `stockMovements: (details.producedAt desc)`, `users: (isMember, createdAt desc)`, `variants` group index if lookup-by-ID retained).
5. **Real-Time Policy:**
   - Maintain **request/response HTTP architecture + explicit Refresh controls**. Do NOT add Firestore `onSnapshot` listeners across admin dashboards/lists, avoiding idle listener connection overhead and surprise read billing on every storefront checkout.
6. **Component Rendering, Loading, Error & Empty States:**
   - Standardize shared `<ErrorBoundary>` + route `<Suspense fallback={<Loader />}>` + inline error retry banner (`role="alert"`) + `AbortController` in every page `useEffect`.
   - Reserve `useMemo` strictly for multi-pass aggregations (`FinanceAnalysis`, `AdminCustomers`, `MembershipMembers`, `AdminOrders`).
   - Keep explicit paginated rendering (`25–50 rows/page`) so large datasets never mount hundreds of interactive rows into DOM.

---

## 13. Current Versus Proposed Architecture Comparison

| Dimension | Current Architecture (`bb35f73`) | Proposed Optimized Architecture |
|---|---|---|
| **Initial JS Payload** | Single `2.23 MB` (`585 KB` gzip) chunk with all 24 pages, `xlsx`, `recharts`, `firestore`, `storage`, `analytics` | Code-split entry (`<250 KB` gzip target); routes, `recharts`, and `xlsx` loaded strictly on demand; client Firestore/Storage/Analytics SDKs removed |
| **Login -> Usable Shell** | Serial wait: IndexedDB Auth -> HTTP `admin/login` (blocking Cloud Run cold start) -> mount route -> waterfall fetches | Claims fast-path + warm Cloud Run (`min=1` prod) allows immediate route mount & parallel first-screen fetch alongside auth revalidation |
| **Dashboard (`/dashboard/stats`)** | Full scan of ALL `orders`, `users` (for `.size`), `products`, + N `variants` subcollection queries | `users.count().get()`, bounded `orders` query, 1 `collectionGroup('variants')`, split lightweight stock-alert count for `/products` |
| **Analytics (`FinanceAnalysis`)** | Fetches `/categories` + `/variants` + `/orders` + triggers `/dashboard/stats` multiple times; recomputes filter `8×/render` | Single bounded financial summary fetch (or bounded orders); single-pass `useMemo` + `Map` lookup + `AbortController` |
| **Orders / Customers / Procurements** | Unbounded collection dumps (`100%` of docs + nested objects + attachments); zero table pagination | Cursor pagination (`limit=50`, `startAfter`), `.select()` list projections, explicit `/export` without blobs |
| **N+1 Enrichments** | `VariantController`, `productStockService`, `reportController`, `adminController`, `orderController`, `categoryMembershipService` run sequential/N+1 reads | Single `collectionGroup('variants')` + deduplicated batched `db.getAll(...refs, { fieldMask })` |
| **Invoice PDF Generation** | Reads `899 KB` JPEG from disk and runs full `pdfkit` per click | Cached `<45 KB` compressed logo buffer in RAM + optional Admin SDK stream cache when unchanged & private-auth checked |

```mermaid
flowchart LR
  subgraph Current["Current Bottlenecked Path (/admin/products or /finance)"]
    A1["Download 2.23 MB JS\n(+xlsx, recharts, firestore, storage)"] --> A2["Block UI waiting for\nonAuthStateChanged + POST /admin/login"]
    A2 --> A3["Mount Page:\nRedundant /dashboard/stats\n+ unbounded /orders + /variants"]
    A3 --> A4["Backend Full Scans:\nALL orders + ALL users + P products\n+ N+1 subcollection queries"]
  end

  subgraph Proposed["Proposed Optimized Path"]
    B1["Download Slim Entry Chunk\n+ Route Chunk (~200-300 KB total)"] --> B2["Validate Custom Claims ->\nRender Shell + Abortable Page Fetch"]
    B2 --> B3["Paginated / Bounded Endpoints:\n?limit=50 or bounded date window\n+ in-flight deduplication"]
    B3 --> B4["Optimized Firestore:\nusers.count() + 1 collectionGroup()\n+ db.getAll() batched joins"]
  end
```

---

## 14. Phase-Wise Implementation Roadmap

*(Audit-phase roadmap below now includes live execution status per phase; see Section 20 for full implementation & measurement results.)*

### Phase 1 — Critical Bottlenecks and Unnecessary Requests — **[Status: Implemented & Verified]**
- **Objective:** Immediately stop full-DB scans triggered by unrelated pages, eliminate duplicate mount requests, remove blocking initialization delays, and stop wasted post-action HTTP refetches.
- **Exact Findings Addressed:** `F-03`, `F-04`, `F-05` (frontend fast-path & Cloud Run config review), `F-19`, `F-20`, `F-24`, `F-25`, `F-29` (`MembershipPage` eager plans fetch).
- **Files Requiring Modification:**
  - `client/src/pages/admin/AdminProducts.tsx`
  - `client/src/pages/admin/AdminDashboard.tsx`
  - `client/src/pages/admin/FinanceAnalysis.tsx`
  - `client/src/pages/admin/VariantDetailsPage.tsx`
  - `client/src/pages/admin/AdminOrders.tsx`
  - `client/src/pages/admin/AdminOrderDetails.tsx`
  - `client/src/pages/admin/CustomerDetailsPage.tsx`
  - `client/src/pages/admin/MembershipPage.tsx`
  - `client/src/services/api/orderApi.ts`
  - `client/src/context/AdminContext.tsx`
  - `client/src/App.tsx` (remove duplicate inner `<ProtectedRoute>` wrappers)
  - `server/routes/productRoutes.js` + `server/controllers/ProductController.js` (optional lightweight `outOfStockCount` on products/alerts)
- **Detailed Implementation Steps:**
  1. Remove `fetchDashboardStats()` from `AdminProducts.tsx:93`; derive `outOfStockVariants` count directly from `fetchedProducts` (`ProductController.getAllProducts` already computes variant stock via `attachStockStatusToMany`, or expose exact out-of-stock variant count metadata alongside `/api/products`).
  2. In `AdminDashboard.tsx`, compute default `startDate`/`endDate` synchronously in `useState(() => ...)` so stats fetch on mount #1 without an extra render cycle; add `AbortController`.
  3. In `FinanceAnalysis.tsx`, decouple `loadDashboardStats` from `[loading, allCategories]` re-trigger loops: fetch `categories` + `dashboard/stats` cleanly in 1 controlled effect when `[startDate, endDate]` change, or compute trend data directly from `revenueChart` returned by `dashboard/stats` (eliminating duplicate `/api/orders` + `/api/variants` full-collection downloads altogether unless inventory valuation needs variant prices).
  4. Remove `visibilitychange` & `window.focus` aggressive refetch timers and `500ms` post-save `setTimeout` refetches from `VariantDetailsPage.tsx:145-220`; update local state cleanly from mutation response + keep manual Refresh button.
  5. Remove `refreshInventoryAfterCancellation` from `orderApi.ts:143-167` and its callers (`AdminOrders.tsx:230`, `AdminOrderDetails.tsx:256`).
  6. Remove duplicate `onAuthStateChanged` hooks in `AdminOrders.tsx`, `AdminOrderDetails.tsx`, `CustomerDetailsPage.tsx`, and duplicate `<ProtectedRoute>` elements in `App.tsx`.
  7. In `AdminContext.tsx`, inspect `getIdTokenResult()` claims for instant UI hydration while verifying `POST /api/auth/admin/login` concurrently; fail closed on `401`/`403`.
  8. Defer `membershipApi.getMemberships()` in `MembershipPage.tsx` until `tab === "plans"` is selected.

```mermaid
flowchart LR
  P1A["1. Remove /dashboard/stats\nfrom AdminProducts"] --> P1B["2. Fix FinanceAnalysis\neffect cascade & duplicate loads"]
  P1B --> P1C["3. Remove focus/cancel\npoll loops & auth duplicates"]
  P1C --> P1D["4. Claims fast-path\nin AdminContext"]
```

- **Dependencies:** None (pure immediate high-impact wins).
- **Estimated Effort:** 2–3 engineering days.
- **Expected Performance Benefit:** Eliminates 100% of full-DB scans when visiting `/admin/products`; cuts `FinanceAnalysis` initial API calls & Firestore reads by 50–75%; drops 3 redundant Auth listeners and sequential cancellation variant loops.
- **Implementation Risks:** Low-Medium (`AdminContext` claim fast-path must safely revert to `/admin/login` on `403` if admin access was revoked mid-session; `AdminProducts` banner must still navigate to `/admin/out-of-stock` accurately).
- **Rollback Strategy:** Revert individual page/context diffs via Git (`git checkout`) without touching database schemas or Cloud Run env.
- **Automated Testing Requirements:** Update `client/src/utils/__tests__/shipment.test.ts` expectations if `refreshInventoryAfterCancellation` is removed (do not alter other production logic); ensure `npm --prefix client test` (`122` tests) & `npm --prefix server test` (`95` tests) pass.
- **Manual Testing Checklist:**
  - Visit `/admin/products` and confirm Network tab shows NO `/api/dashboard/stats` call while out-of-stock warning banner still displays accurately.
  - Visit `/admin/finance` and verify `/api/dashboard/stats` fires only once per mount/date change.
  - Switch tabs rapidly while on `/admin/variants/:id` and confirm zero burst API requests.
  - Cancel an order and verify stock increments (`restocked: true`).
  - Log in with valid admin vs revoked admin vs customer account.
- **Completion Criteria:** Zero calls to `/dashboard/stats` from `/admin/products`; 1 dashboard request on `/admin/dashboard` & `/admin/finance` mount; 100% pass on existing client/server tests.

---

### Phase 2 — Firestore and Backend Optimization — **[Status: Implemented (`firestore.indexes.json` Deploy & Full Cursor Pagination Follow-Up Pending)]**
- **Objective:** Eliminate backend N+1 queries, full-collection scans without `.count()` or date bounds, unpaginated list payloads, sequential enrichment loops, and oversized PDF logo processing.
- **Exact Findings Addressed:** `F-02`, `F-06`, `F-07`, `F-08`, `F-11`, `F-12`, `F-13`, `F-14`, `F-15`, `F-18`, `F-23`, `F-30`, `F-31`, `F-33`, `F-35`.
- **Files Requiring Modification:**
  - `firestore.indexes.json` (new config defining composite indexes for existing collections—no new DBs/collections)
  - `server/routes/dashboard.js`
  - `server/controllers/VariantController.js`
  - `server/services/productStockService.js`
  - `server/services/categoryMembershipService.js`
  - `server/controllers/CategoryController.js`
  - `server/controllers/ProductController.js`
  - `server/controllers/reportController.js`
  - `server/controllers/orderController.js`
  - `server/controllers/adminController.js`
  - `server/routes/procurementRoutes.js`
  - `server/routes/vendorRoutes.js`
  - `server/services/membershipCouponService.js`
  - `server/services/invoicePdf.js` + `server/assets/univillage-logo.jpeg`
  - `server/services/processingShipment.js`
  - `server/index.js` & `server/middleware/requireAdmin.js` (script/ops audit for claims backfill)
  - Corresponding frontend pagination callers (`AdminOrders.tsx`, `AdminCustomers.tsx`, `AdminVendors.tsx`, `MembershipMembers.tsx`, `MembershipCoupons.tsx`, `Reports.tsx`, `CustomerDetailsPage.tsx`, `VariantEditPage.tsx`)
- **Detailed Implementation Steps:**
  1. **Firestore Indexes:** Create `firestore.indexes.json` indexing `orders(status, createdAt desc)`, `stockMovements(details.producedAt desc)`, `users(isMember, createdAt desc)` (or `membershipType`), and `procurements(vendorId, receivedDate desc)`; deploy indexes BEFORE shipping queries!
  2. **`dashboard.js`:** Replace `users.get()` with `db.collection('users').count().get()`; bound `orders` query to `.where('createdAt', '>=', minRequiredDate)` (`min(startDateFilter, 3 months ago)`); replace N+1 `products/{id}/variants.get()` with single `db.collectionGroup('variants').get()`; delete lines `360-369` debug logs.
  3. **`VariantController.js` & `productStockService.js`:** Rewrite `getAllVariants` and `attachStockStatusToMany` to issue one `db.collectionGroup('variants')` read. Update `VariantDetailsPage`/`VariantEditPage` to pass `productId` or add optional `?productId=` so `getVariantById` does a direct `doc.get()` when known and only falls back safely.
  4. **`reportController.js` & `Reports.tsx`:** Filter `orders` by `status == 'delivered'` at query time (checking both lowercase/title-case or normalizing migration status check), collect unique `userId` and `address_id` keys, batch fetch with `db.getAll(...refs)` in chunks of 100. Change default `Reports.tsx` `startDate` to start of current month (or 30 days ago).
  5. **`orderController.js` & `adminController.js`:** Add cursor pagination (`limit`, `startAfter`, backward-compatible when `?limit` omitted during gradual rollout or updated atomically with frontend) + list projection on `GET /api/orders` and `GET /api/admin/users` (including `?view=members`). In `adminGetOrderById` & `getCustomerWithOrders`, deduplicate unique `productId`s and use `db.getAll(..., { fieldMask: ['name','images','image','imageUrl'] })`. Include customer `membership` & `refundReview` inside `GET /api/admin/customers/:customerId` so `CustomerDetailsPage` drops its second `/membership/user/:id` call.
  6. **`categoryMembershipService.js` & `CategoryController.js`:** Parallelize 4 slug lookups (`Promise.all`); batch `getCategoryProducts` products with `db.getAll` and drop full `categories.get()` scan.
  7. **`procurementRoutes.js` & `membershipCouponService.js`:** Add `.select(...)` excluding `attachment` binary field on `/procurements/export`; add pagination to `GET /api/admin/procurements`; add `/coupons/export` (or `export=true` larger page) for batch XLSX export.
  8. **`invoicePdf.js` & `processingShipment.js`:** Compress `univillage-logo.jpeg` (<45 KB) and load into module-scoped `Buffer` once at startup; configure keep-alive `https.Agent` for `axios` Storefront calls.

```mermaid
flowchart TD
  P2A["1. Deploy firestore.indexes.json"] --> P2B["2. Optimize dashboard.js\n(.count(), bounded orders, collectionGroup)"]
  P2B --> P2C["3. Batch N+1s with db.getAll()\nin Variants, Products, Categories, Reports, Orders, Customers"]
  P2C --> P2D["4. Add Cursor Pagination & .select()\non Orders, Users, Procurements + Compress Invoice Logo"]
```

- **Dependencies:** Phase 1 recommended first (avoids masking bugs during verification); Firestore composite indexes MUST be `READY` before querying indexed fields in Express.
- **Estimated Effort:** 5–7 engineering days.
- **Expected Performance Benefit:** **70–95% reduction** in Firestore document reads on Dashboard, Reports, Variants, Products, Customers, Membership, and Categories; smaller API response payloads; sub-second invoice generation CPU impact.
- **Implementation Risks:** High if indexes aren't built before deploy (Firestore returns `9 FAILED_PRECONDITION`); Medium on pagination rollouts if UI/export expectations aren't updated together; Medium if legacy `isKpMember` lacks `isMember` for server member filtering (mitigate by union query or preserving `isKpMember` filter).
- **Rollback Strategy:** Keep query pagination opt-in or feature-flagged with backward-compatible full fallback during rollout; Cloud Run instant revision traffic split rollback (`gcloud run services update-traffic`).
- **Automated Testing Requirements:** Expand/run `server/tests/security.test.js`, `warehouseStockService.test.js`, `checkoutStockService.test.js`; add unit tests verifying `db.getAll()` deduplication, `reportController` GST parity, `dashboard.js` `.count()` totals parity, and invoice PDF byte output.
- **Manual Testing Checklist:**
  - Verify `dashboard` numbers match before/after for identical date ranges (`totalRevenue`, bestsellers, stock counts).
  - Generate `Reports` Excel export across 30 days & full historical range; verify CGST/SGST/IGST & customer names match.
  - Paginate through Orders, Customers, Stock Movements, and Procurements; test search + filter + Excel export across full filtered sets.
  - Mark order `processing` (Shadowfax booking) and `delivered` -> download & print invoice PDF cleanly.
- **Completion Criteria:** Zero N+1 sequential loops in hot controllers; `users.count()` live; all composite indexes active; server test suite 100% passing.

---

### Phase 3 — Frontend Rendering and Data-Fetching Optimization — **[Status: Implemented & Verified]**
- **Objective:** Eliminate UI thread jank from un-memoized array scans, introduce a safe `AbortController` + in-flight request deduplicator + mutation-invalidated reference cache, and unify `axios` 401 retry behavior.
- **Exact Findings Addressed:** `F-17`, `F-26`, `F-27`, `F-28`, `F-31` (`DeliveryTracking` key remount), `F-32` (`api.ts` retry), `F-34`.
- **Files Requiring Modification:**
  - `client/src/services/api/api.ts` + new tiny `client/src/services/api/requestCache.ts` (`dedup` + `AbortController` + strict reference-only short TTL cache)
  - `client/src/services/api/categoryApi.ts`, `membershipApi.ts`, `vendorApi.ts`, `productApi.ts`, `variantApi.ts`, `orderApi.ts` (cache invalidation hooks on writes)
  - `client/src/pages/admin/FinanceAnalysis.tsx`
  - `client/src/pages/admin/ProductAnalysis.tsx`
  - `client/src/pages/admin/AdminProducts.tsx`
  - `client/src/pages/admin/AdminOrders.tsx`
  - `client/src/pages/admin/AdminOrderDetails.tsx`
  - `client/src/pages/admin/AdminCustomers.tsx`
  - `client/src/pages/admin/OutOfStockPage.tsx`
  - `client/src/components/admin/membership/MembershipMembers.tsx`
- **Detailed Implementation Steps:**
  1. Fix `api.ts:73` (`return api.request(originalRequest)` with `_retried` boolean guard).
  2. Implement `requestCache.ts`: deduplicate concurrent identical GETs via `Map<key, Promise>` (non-abortable shared promise or ref-counted abort); cache ONLY low-volatility reference data (`categories`, `membership` plans, `vendors` list) with `30s` TTL and invalidate on every POST/PUT/PATCH/DELETE. Keep stock, orders, tracking, balances, and dashboard stats `ttlMs: 0`.
  3. In `FinanceAnalysis.tsx`, replace `variants.find(...)` with `Map`, replace 8 inline `filterDataByDateRange(...)` calls with one `useMemo` returning `{ filteredChartData, totalRev, avgRev, peakDay, lastGrowth }`.
  4. In `AdminCustomers.tsx` and `MembershipMembers.tsx`, consolidate sort + search + membership KPI counts into one `useMemo`.
  5. In `AdminProducts.tsx`, replace `filteredProducts` `useEffect` state with `useMemo`; in `OutOfStockPage.tsx`, parallelize initial fetch + remove row `console.log`; in `ProductAnalysis.tsx`, memoize initial `today` bounds; in `AdminOrderDetails.tsx`, drop `statusRevision` from `<DeliveryTracking key={order.id} ...>`.
  6. Attach `AbortController` cleanup across all page `useEffect`s cleanly (matching `StockManagement.tsx`).

```mermaid
flowchart LR
  P3A["1. Fix api.ts retry\n& add requestCache.ts"] --> P3B["2. Wire AbortController\nacross all page fetches"]
  P3B --> P3C["3. Replace 8x render loops,\nO(N*M) lookups & filter effects with targeted useMemo"]
```

- **Dependencies:** Phase 1 & Phase 2 pagination/endpoint fixes simplify client state shapes cleanly.
- **Estimated Effort:** 2–3 engineering days.
- **Expected Performance Benefit:** Eliminates UI lag when typing filters/changing dates on Finance, Orders, Customers, and Membership; eliminates stale async state races and duplicate concurrent requests.
- **Implementation Risks:** Low (ensure reference caches invalidate synchronously *before* resolving mutation API promises so subsequent UI reads never see stale category/vendor names).
- **Rollback Strategy:** Bypass `requestCache` via single wrapper flag; revert individual `useMemo` hooks cleanly via Git.
- **Automated Testing Requirements:** Add unit tests for `requestCache` (in-flight dedup, `ttl=0` bypass for stock/orders, explicit invalidation on mutation) + `api.ts` 401 retry test; run `npm --prefix client test`.
- **Manual Testing Checklist:**
  - Rapidly switch sidebar routes (Dashboard -> Finance -> Products -> Orders -> Stock) and confirm aborted pending requests do not flash stale data.
  - Create/edit a category or membership plan and verify UI reflects update immediately (cache invalidated).
  - Type quickly in Customers, Members, and Orders search boxes while monitoring DevTools Performance flamegraph (<16 ms frame budget).
- **Completion Criteria:** Zero un-memoized repeated filter passes in Analytics/Customers/Members; 100% of page fetch effects implement `AbortController`; Vitest suite passes.

---

### Phase 4 — Bundle and Page-Loading Optimization — **[Status: Implemented & Verified (`AdminVendors` Kept As Single Lazy Route Chunk)]**
- **Objective:** Slash initial downloaded JS on cold loads by >60%, isolate charting/reporting/route modules via code splitting, eliminate direct client Firestore/Storage/Analytics SDK usage, and add Nginx compression/cache headers.
- **Exact Findings Addressed:** `F-01`, `F-09`, `F-10`, `F-16` (`manualChunks`), `F-21`, `F-22`, `F-33` (`nginx.conf`).
- **Files Requiring Modification:**
  - `client/src/App.tsx` (`React.lazy` + `<Suspense>`)
  - `client/src/pages/admin/AdminVendors.tsx` (split 6 exported pages into modular files under `client/src/pages/admin/vendors/`)
  - `client/vite.config.ts` (`build.rollupOptions.output.manualChunks`)
  - `client/src/services/firebase/firebase.ts` (remove `getAnalytics`, `getFirestore`, `getStorage`, and dead line-48 re-exports)
  - `client/src/services/adminComboService.ts` + `client/src/pages/admin/AdminCombos.tsx` + `server/routes/adminRoutes.js` / new `comboController` (migrate combo CRUD & picker to backend Express API)
  - `client/src/components/admin/categories/CategoryForm.tsx` (upload via backend `POST /api/products/upload` or dedicated category image endpoint instead of `firebase/storage`)
  - `client/src/pages/admin/AdminOrders.tsx`, `AdminCustomers.tsx`, `OutOfStockPage.tsx`, `FinanceAnalysis.tsx`, `Reports.tsx`, `client/src/services/api/vendorApi.ts` (dynamic `import("xlsx")` & `import("file-saver")`)
  - `client/nginx.conf` (add `gzip` + `Cache-Control: public, max-age=31536000, immutable` on `/assets/`, `no-cache` on `index.html`)
- **Detailed Implementation Steps:**
  1. Split `AdminVendors.tsx` into 6 clean route modules; wrap all 26+ admin route imports in `App.tsx` with `React.lazy` inside `<Suspense fallback={<Loader />}>`.
  2. Configure `vite.config.ts` `manualChunks`: isolate `vendor-react`, `vendor-firebase-auth`, and `vendor-charts` (`recharts`), preventing Vite Rollup oversized-chunk warnings cleanly.
  3. Convert all static `xlsx` + `file-saver` imports to `async` `await import("xlsx")` inside export button handlers.
  4. Migrate combo picker + CRUD (`adminComboService.ts`) to Express `/api/admin/combos` (fixing `AdminCombos` to fetch picker products/variants only on `ComboFormModal` open!) and route `CategoryForm` upload via backend upload controller; strip `getFirestore`, `getStorage`, and `getAnalytics` from `firebase.ts`.
  5. Update `client/nginx.conf` with gzip directives + asset caching aligned with `firebase.json`.

```mermaid
flowchart LR
  P4A["1. Route React.lazy()\n& Split AdminVendors"] --> P4B["2. Dynamic import('xlsx')\nacross 6 modules"]
  P4B --> P4C["3. Migrate Combos & Category Upload\nto Backend -> Drop Firestore/Storage/Analytics SDKs"]
  P4C --> P4D["4. Add Vite manualChunks\n& Nginx gzip/cache headers"]
```

- **Dependencies:** Phase 2 backend readiness (if migrating combo CRUD + upload endpoints in step 4).
- **Estimated Effort:** 3–5 engineering days.
- **Expected Performance Benefit:** Reduces initial entry JS from **2.23 MB (`585 KB` gzip)** down to ~**150–250 KB gzip** entry + lightweight login/dashboard route chunk; eliminates Rollup dynamic/static conflict on `variantApi.ts`; caches vendor/React chunks indefinitely across app releases.
- **Implementation Risks:** Medium when migrating `adminComboService.ts` from client Firestore to Express backend (must match exact Firestore `combos` and `stockHistory` fields read by Storefront & `checkoutStockService.js`). Low risk on `React.lazy`, dynamic `xlsx`, and `manualChunks`.
- **Rollback Strategy:** Re-enable static imports in `App.tsx` / revert Nginx & Vite config; keep combo endpoints backward-compatible with `combos` schema.
- **Automated Testing Requirements:** Add server tests for new `/api/admin/combos` routes (verifying auth/admin RBAC + `checkoutStockService.getComboAvailability` compatibility); run `npm --prefix client run build` checking chunk sizes & zero errors; run `npm --prefix client test` and `npm --prefix server test`.
- **Manual Testing Checklist:**
  - Load `/admin/login` incognito with throttled "Fast 3G": inspect Network tab to confirm `xlsx`, `recharts`, `AdminVendors`, `firebase/firestore`, and `firebase/storage` are NOT loaded on initial page load.
  - Navigate to `/admin/orders` -> click Export Excel -> verify dynamic chunk downloads cleanly and `.xlsx` file opens cleanly.
  - Create/Edit/Delete a Combo and verify variant stock deductions and `ComboFormModal` picker load properly.
  - Upload a Category image and verify image renders on Category list & Storefront manifest.
- **Completion Criteria:** Initial entry JS chunk under `<= 300 KB` gzip; `vite build` emits distinct route + `xlsx` + `recharts` chunks with zero mixed-import warnings; zero runtime imports of `firebase/firestore`, `firebase/storage`, `firebase/analytics` in `client/src/`.

---

### Phase 5 — Code Cleanup — **[Status: Partial (Console Logs, GST Dead Exports & Rollup Warning Cleaned; Package Uninstall Deferred Until Online)]**
- **Objective:** Remove verified dead dependencies, zero-byte/unreferenced files, unused GST exports, unused production dependencies in `server/Dockerfile`, and icon library duplication.
- **Exact Findings Addressed:** `F-16` (unused packages & icon consolidation), `F-33` (`server/package.json`), `F-36`.
- **Files Requiring Modification:**
  - `client/package.json` & lockfile (remove 31 verified unimported packages; move `@tailwindcss/vite` to `devDependencies`; optionally consolidate `lucide-react` + `@heroicons/react` -> `react-icons` cleanly across `Auth`, `Order`, `Category`, `Combo`, `Stock` UI files)
  - `server/package.json` & lockfile (remove `firebase`, `jspdf`, `jspdf-autotable`; move `nodemon` to `devDependencies`)
  - Remove `client/src/App.css` (`0` bytes), `client/src/components/common/Card.tsx` (`0` imports), `server/controllers/dashController.js` (`0` bytes)
  - Clean unused exports `calculateProductGST`, `calculateOrderGST`, `calculateCartGST` from `client/src/utils/gstCalculations.ts` (keeping actively tested/used `formatCurrency`, `calculateInclusiveGST`, and constants!)
  - Clean leftover debug `console.log` statements (`OutOfStockPage.tsx:44-45,183`, `AdminOrders.tsx:145,160,168`, `AdminDashboard.tsx:79`, `dashboard.js:360-369`)

```mermaid
flowchart LR
  P5A["1. Prune 31 client + 4 server\nunused dependencies"] --> P5B["2. Delete verified zero-ref files\n(App.css, Card.tsx, dashController.js)"]
  P5B --> P5C["3. Remove dead GST funcs\n& normalize single icon library"]
  P5C --> P5D["4. Clean console.log noise\n& run full tsc + lint + build + test"]
```

- **Dependencies:** Phases 1–4 complete so dependency graph is stabilized before pruning.
- **Estimated Effort:** 1–2 engineering days.
- **Expected Performance Benefit:** Shrinks `client/node_modules` install footprint by >100 MB+ (`@mui`, `apexcharts`, `chart.js`, `framer-motion`, `pdfkit`, `@reduxjs/toolkit`, unused icon sets), trims backend Docker image size, improves Vite dev HMR speed and TypeScript check time (`tsc -b`).
- **Implementation Risks:** Low (provided `SearchBar.tsx`, `ErrorBoundary.tsx`, `Loader.tsx`, `ConfirmationModal.tsx`, `PageHeader.tsx`, `AdminSignupLogin.tsx`, and `traceabilityAdminController.js` remain untouched!). Verify whether `client` Docker build or CI checks `lucide-react`/`@heroicons` anywhere before consolidating icons.
- **Rollback Strategy:** Single dependency/cleanup commit revertible cleanly (`git revert`), `package-lock.json` restored immediately.
- **Automated Testing Requirements:** `npx tsc -b`, `npm --prefix client run lint`, `npm --prefix client run build:production`, `npm --prefix client test`, `npm --prefix server test` must ALL pass cleanly with zero warnings/errors.
- **Manual Testing Checklist:** Smoke-test every single route listed in `Sidebar.tsx` (visual icon check if icons consolidated, toast messages, modals, invoices, exports).
- **Completion Criteria:** Zero unused production dependencies; zero build/type errors; smaller Docker image verified via `docker build` / `npm ci --omit=dev`.

---

### Phase 6 — Performance Testing and Regression Verification — **[Status: Automated Suite & Bundle Verification Complete; Live Browser/GCP Runtime Verification Pending]**
- **Objective:** Measure after-optimization performance against baseline targets and run complete functional regression verification across every critical K2K + Storefront-compatible workflow.
- **Exact Findings Addressed:** Verification of all P0–P3 optimizations (`F-01` through `F-36`).
- **Files Requiring Modification:** None in application code (test reports / verification checklists only, or optional read-only Lighthouse/Playwright benchmark script outside runtime path).
- **Detailed Implementation Steps:**
  1. Build production client (`npm --prefix client run build:production`) and measure raw/gzip/brotli chunk distribution in `client/dist/assets/`.
  2. Boot local testing server (`PORT=5568`) + Nginx/preview (`8080`) or deploy to `univillage-inventory-testing` Cloud Run + Firebase Hosting.
  3. Capture Chrome DevTools Performance, Network HAR, Coverage, Memory Heap Snapshot, and React Profiler metrics across cold load, login-to-dashboard, and all 16 module routes under Unthrottled and Slow 4G/Fast 3G profiles.
  4. Record backend Cloud Run log timings, Firestore billed reads (Emulator/GCP Metrics), and `1,000+` row dataset simulation latency.
  5. Execute complete Automated Test Suites (`vitest run` + `node --test`) + complete Manual Regression Checklist (Section 16).

```mermaid
flowchart LR
  P6A["1. Measure Dist Bundles\n& Build Warnings"] --> P6B["2. Live Browser Profiling\n(Lighthouse, Network, React Profiler)"]
  P6B --> P6C["3. Firestore Read Audit\n& Cloud Run P95 Latency"]
  P6C --> P6D["4. Full Functional Regression\nSign-Off (Section 16)"]
```

- **Dependencies:** Completion of Phases 1–5.
- **Estimated Effort:** 2 engineering days.
- **Expected Performance Benefit:** Verifies target achievement (`<= 300 KB` initial JS gzip, >70% fewer Firestore reads, 0 duplicate fetches) and catches any regression before production release.
- **Implementation Risks:** Low.
- **Rollback Strategy:** Hold deployment and roll back offending Phase 2/4 change if any target KPI or regression item fails.
- **Automated Testing Requirements:** Full `client` Vitest (122+ tests) + `server` `node --test` (95+ tests + new pagination/combo/analytics tests) with 0 failures.
- **Manual Testing Checklist:** Full completion of Section 15 and Section 16 below.
- **Completion Criteria:** Every provisional KPI target achieved or documented with rationale, and 100% sign-off on Section 16 critical business workflows.

---

## 15. Performance Testing Strategy

*(Targets labeled **[Provisional]** cannot be compared against live baseline timings because no active runtime server or production Firestore metrics were accessible during this read-only audit; bundle targets derive directly from the measured `585.19 KB` gzip baseline.)*

| Metric | Baseline (`bb35f73`) | Target (After Phase 6) | Post-Optimization Verified Status | Measurement Tool / Method |
|---|---|---|---|---|
| **Initial JS Bundle (Entry + Shared Chunks)** | **2,173.20 KB raw / 585.19 KB gzip** (1 chunk) — *Measured* | **<= 250 KB gzip** entry + auth | **ACHIEVED:** Entry `index` = **85.88 KB gzip** (`269.25 KB` raw); Login total = **140.49 KB gzip** (`-76.0%`); Cold Dashboard = **241.99 KB gzip** (`71` JS chunks, `0` entry `xlsx`/`firestore`/`storage`) | `vite build --mode production` + Node `zlib` (`client/dist/assets/`) |
| **Cold Initial App Load (FCP / LCP / TTI)** | Unmeasured live — *[Requires Runtime]* | **LCP <= 2.0 s, TTI <= 2.5 s** on broadband — **[Provisional]** | Pending live browser measurement against deployed build | Lighthouse CI / Chrome DevTools Network + Performance |
| **Warm vs. Cold Navigation Time (Route Switch)** | Unmeasured live — *[Requires Runtime]* | **<= 300 ms** warm route switch — **[Provisional]** | Code-split routes (`React.lazy` + `manualChunks`) + Nginx immutable asset caching implemented; live nav timing pending | Chrome Performance trace + `window.performance` marks |
| **Login-to-Dashboard Load Time** | Serial IndexedDB + `/admin/login` + `/dashboard/stats` (Cloud Run `min=0`) — *Code-Confirmed* | **<= 1.2 s** warm Cloud Run — **[Provisional]** | **Optimistic custom-claim hydration** in `AdminContext.tsx` + removed 3 duplicate page `onAuthStateChanged` gates + single `<ProtectedRoute>`; live HAR pending | Chrome HAR timestamp diff |
| **Dashboard Data Loading Time** | Full `orders`+`users`+`products`+N+1 `variants` — *Code-Confirmed* | **<= 400 ms** API P95 warm — **[Provisional]** | Implemented `users.count().get()`, bounded `orders` `.select()`, bounded `variants` reads (`concurrency = 10`), `inFlightStats` request coalescing, removed 10 debug logs; live Cloud Run latency pending | Express timing / server `performance.test.js` + DevTools Network |
| **API Request Count per Page (Mount)** | Products: **3**, Finance: **4–5+**, Customers Detail: **2 + N**, OutOfStock: **2** — *Code-Confirmed* | **1–2** deduplicated requests per page | `/products` removed `/dashboard/stats` (1 catalog call w/ alerts); `CustomerDetailsPage` uses embedded `membership` + server-batched images; `MembershipPage` defers plans tab; `AdminCombos` defers picker; `FinanceAnalysis` merges mount effects cleanly | DevTools Network log + code audit + unit tests |
| **Duplicate API Requests** | `FinanceAnalysis` multi-effect `/dashboard/stats`; `VariantDetailsPage` focus polls; cancel variant refetch — *Code-Confirmed* | **0** duplicate concurrent or redundant mount/tab requests | Fixed via `requestCache.ts` (`cachedGet`), server `inFlightStats`, `VariantDetailsPage` 30s cooldown & removed save `setTimeout`s, removed `refreshInventoryAfterCancellation`, `ProductDetailsPage` mount guard | Code verification + `requestCache.test.ts` + `performance.test.js` |
| **API Response Times (P50 / P95)** | Unmeasured live — *[Requires Runtime]* | Lists/Details: **<= 250 ms** P95 — **[Provisional]** | Keep-alive Storefront HTTP agent, batched `db.getAll()`, `.select()` projections (excluding attachment base64 blobs on exports), RAM-cached PDF logo implemented; live P95 pending | Cloud Run metrics + timed HAR benchmarks |
| **Firestore Document Reads per Typical Admin Session** | Unbounded ($O(O + U + P + V)$ per page visit) — *Code-Confirmed* | **>= 70% read reduction** — **[Provisional]** | `users.count()`, `?view=members` pre-filter, batched `db.getAll` (up to 100 refs w/ `fieldMask`) across Reports/Orders/Customers/Categories/Traceability, `getVariantById` `?productId=` fast-path + zero-field `select()` scan; live GCP read counter pending | `performance.test.js` + Firestore Emulator / GCP Metrics |
| **React Commit / Re-Render Frequency** | `FinanceAnalysis`: **8×** filter recomputations/render; `AdminProducts`: effect-driven double render — *Code-Confirmed* | **1–2 commits** per user interaction — **[Provisional]** | `useMemo` added in `FinanceAnalysis`, `AdminCustomers`, `MembershipMembers`, `AdminOrders`, `OutOfStockPage`, `AdminProducts`, `AdminCombos`, `AdminVendors`; removed `statusRevision` remount key & `OutOfStockPage` row `console.log` | Code verification + React DevTools Profiler verification pending |
| **Large Dataset Stress Test (e.g., 5,000 Orders)** | Unbounded DOM & payload growth — *Code-Confirmed* | **Constant bounded DOM height** (`<= 50 rows`) — **[Provisional]** | Client pagination (`50 rows/page`) added in `AdminOrders.tsx`; `stockMovements` (`25/page`) & `membershipCoupons` (`5/page`, `50` on export) verified | Browser Profiler test on seeded dataset pending |
| **Slow Network Resilience (Slow 3G / Packet Loss)** | No `AbortController` on 20/21 pages; serial blocking gates — *Code-Confirmed* | Pending requests aborted cleanly on navigation | Added `AbortController` + Axios `CanceledError`/`ERR_CANCELED` handling across Dashboard, Finance, Reports, Customers, Vendors, Members, `requestCache` (`withSignal`) | Chrome DevTools `Fast 3G` / `Slow 3G` manual trace pending |

---

## 16. Functional Regression Checklist

- **Shared Automated Regression Verification Completed After Final Edit:**
  - `npm --prefix server test` (**10 suites, 105 tests passed, 0 failed, 0 skipped**) covering `security.test.js`, `warehouseStockService.test.js`, `checkoutStockService.test.js`, and `performance.test.js`.
  - `npm --prefix client test -- --run` (**7 test files, 129 tests passed, 0 failed**) covering `orderPricing.test.ts`, `orderProgress.test.ts`, `shipment.test.ts`, `gstCalculations.test.ts`, `catalogPerformance.test.ts`, `deliveryCity.test.ts`, and `requestCache.test.ts`.
  - `npm --prefix client run lint` (**0 errors**, exit code `0`) and `npm --prefix client run build:production` (`tsc -b && vite build --mode production`, **3,377 modules**, **0 warnings**).

Every optimization phase MUST be manually smoke-tested against these mandatory K2K Inventory + Storefront consistency invariants before production cutover:

- [ ] **Procurement as Single Stock Source of Truth:** Posting a procurement receipt (`POST /api/admin/procurements` / `/vendors/:id/receipts`), automatic ghee conversion (`POST` kg -> bottles), mustard oil production (`warehouseStockService.postMovement`), and packing updates `stockBalances` and mapped `variants` atomically in Firestore transactions (`warehouseStockService.test.js` 34/34 pass).
- [ ] **Shared Online & Offline Stock Deductions:** Checkout (`POST /api/orders/create`), cancellations (`PUT /api/orders/:id/cancel`), and admin returns/cancellations (`PATCH /api/orders/:id/status`) share `deductOrderStock` / `restoreOrderStock` via Firestore transactions, update `stockBalances` & standalone variants once (`restocked` + `stockMovements` idempotency guard), and handle historical reconciliation flags cleanly (`checkoutStockService.test.js` pass).
- [ ] **Product Variant & Combo Stock Synchronization:** `GET /api/products`, `VariantController`, `GET /api/admin/stock/combo-availability`, and `GET /api/catalog/combo-availability` reflect true `physicalVariantUnits` and minimum available component bottlenecks across mixed combo/standalone orders.
- [ ] **Order Creation & Invoice GST Accuracy:** `invoicePdf.js` and `reportController.getInvoiceReports` preserve `HSN` mapping (`0405`, `1514`, `19059090`), intra-state (`CGST`+`SGST`) vs inter-state (`IGST`), inclusive GST extraction, round-off, invoice numbers (`formatInvoiceNumber`), and private admin-only invoice streaming (`security.test.js` test #1 pass).
- [ ] **Membership Lifecycle, UVM, Razorpay & Coupons:** `membershipController`, `membershipCouponService`, `MembershipMembers`, and `CustomerDetailsPage` preserve `isMember`/`isKpMember`, expiry checks (`active = isMember && membershipEnd > now`), `uvm` codes, `membershipPaymentId` / `membershipRazorpayOrderId` / `membershipRefundReview` metadata, AES-encrypted coupon issuance, hash lookup, single/batch disabling, and legacy batch migration.
- [ ] **Shadowfax Booking, Tracking & 5-Stage Order Progress:** Moving `placed -> processing` delegates once to Storefront `/api/logistics/orders/:id/process-shipment` with `deliveryCity` and does NOT change status if booking rejects; Shadowfax-managed carrier stages (`shipped`, `out for delivery`, `delivered`) remain locked (`409 SHADOWFAX_MANAGED_MESSAGE`) while generic/manual non-Shadowfax orders retain manual progression (`orderProgress.test.ts` + `shipment.test.ts` + `checkoutStockService.test.js` pass).
- [ ] **Timestamp Ownership:** Server-owned milestones (`placedDate`, `processingDate`, `shippedDate`, `outForDeliveryDate`, `deliveredDate`, `cancelledDate`, `returnedDate`) preserve carrier timestamp provenance (`serializeMilestones`).
- [ ] **Firebase Auth & Role-Based Access Control:** Expired/invalid tokens fail (`401`), verified non-admin tokens fail (`403`) across every route including `/api/admin/*`, `/api/orders/*`, `/api/membership/coupons/*`, and `/api/dashboard/stats`.
- [ ] **Storefront Compatibility & Existing Firestore Schema:** Zero breaking renames/removals to `products`, `variants`, `orders`, `users`, `combos`, `categories`, `stockBalances`, `stockMovements`, `catalog_manifest`, `membership*`, `vendors`, `procurements`, or public `/api/catalog/manifest` & `/api/catalog/combo-availability` schemas.

---

## 17. Risk Assessment and Rollback Strategy

| Risk Scenario | Likelihood | Impact | Preventive Control | Instant Rollback Plan |
|---|---|---|---|---|
| **Missing Firestore Composite Index in Prod** | Medium (Phase 2) | **High** (endpoint throws `500`/`FAILED_PRECONDITION`) | Commit `firestore.indexes.json` and deploy/verify indexes are `Ready` BEFORE shifting traffic to new queries. | Roll back Cloud Run revision traffic 100% (`gcloud run services update-traffic --to-revisions=<prev>=100`). |
| **Stale Cached Stock / Order Data Shown to Admin** | Low (if rule enforced) | **High** (overselling / double cancellation) | Strict policy: `ttlMs = 0` on all `/orders`, `/variants`, `/stock`, `/dashboard` endpoints; only `categories`, `membership` plans, `vendors` cached (`<= 60s`) with write-through invalidation. | Toggle global `CACHE_ENABLED=false` flag or remove cache lookup wrapper. |
| **Pagination Breaks Search/Export UX on Admin Tables** | Medium (Phase 2) | Medium (admin cannot find older order/vendor via local search) | Add server search/date query parameters (`?search=&status=&from=&to=`) AND dedicated `/export` endpoints alongside pagination. | Fall back to larger `limit` / previous paginated API revision while preserving `/export`. |
| **Client-to-Backend Combo CRUD Migration Schema Drift** | Medium (Phase 4) | **High** (broken Storefront combo checkout) | Keep exact same Firestore fields written (`items`, `components`, `price`, `comboPrice`, `status`, `inStock`, `units_in_stock`); validate against `checkoutStockService.test.js`. | Keep `adminComboService.ts` backend toggle flag or revert `AdminCombos` commit. |
| **Auth Claims Out-of-Sync on Legacy Admin** | Low (Phase 1) | Medium (extra fallback read or brief UI flash) | Run `registerAdmin` / claims sync so all `admin/{uid}` accounts carry `{ role: 'admin', isAdmin: true }`; retain `admin/{uid}` DB fallback on backend `requireAdmin.js`. | Keep synchronous loading guard in `AdminContext.tsx` if any mismatch detected. |

---

## 18. Final Recommendations

1. **Prioritize Non-Invasive Zero-Risk Wins First (Phase 1 + Route Splitting + Dynamic `xlsx`):** Removing `fetchDashboardStats()` from `AdminProducts.tsx`, fixing `FinanceAnalysis.tsx` mount/render loops, adding `React.lazy` in `App.tsx`, and converting `xlsx` imports to dynamic `import("xlsx")` deliver immediate, dramatic speedups in **under one week** with virtually zero risk to stock, orders, GST, or Storefront schemas.
2. **Fix Backend Firestore Multipliers Before Adding Any Client Complexity (Phase 2):** Replacing `users.get()` with `users.count()`, `products -> N variants` loops with `collectionGroup('variants')`, sequential 2×N enrichment in `reportController.js` with `db.getAll()`, and unbounded `orders`/`users` scans with cursor pagination eliminates the root server & billing bottlenecks without changing database engines or adding new collections.
3. **Eliminate Direct Browser Firestore/Storage SDKs Only After Backend Combo/Upload Routes Are Verified (Phase 4):** Moving `adminComboService.ts` and `CategoryForm.tsx` onto authenticated Express routes permanently shrinks client JS size *and* eliminates client-side N+1 Firestore reads while tightening security parity.
4. **Anti-Patterns to Strictly Avoid:**
   - **Never** cache `stockBalances`, `variants`, `orders`, `tracking`, or `membership` user validity with a stale TTL.
   - **Never** add persistent Firestore `onSnapshot` collection listeners on admin tables or dashboards.
   - **Never** wrap small leaf components in `React.memo`/`useCallback` blindly—target measured multi-pass filters (`FinanceAnalysis`, `AdminCustomers`, `MembershipMembers`) first.
   - **Never** ship Phase 2 Firestore filtered range queries to production without deploying & verifying composite indexes first.

---

## 19. Outstanding Verification Requirements

Before implementation closure in Phase 6, the following measurements—unavailable in this read-only static audit workspace—must be captured against the live testing/production runtime:

1. **Live Production & Testing Network / Core Web Vitals Verification:** Capture uncached TTFB, FCP, LCP, TTI, and HAR timings on `https://univillage-inventory-testing.web.app` (or local `vite preview` + Express `PORT=5568`) to measure real-world improvements against the `[Provisional]` latency targets.
2. **Cloud Run Cold Start vs. Warm Latency & Memory:** Inspect GCP Cloud Run logs/metrics for `--min-instances=0` cold-start overhead on `POST /api/auth/admin/login` and peak RSS memory inside `512Mi`.
3. **Deploy Firestore Composite Indexes (`firestore.indexes.json`):** Deploy the newly added `firestore.indexes.json` (`orders(status, createdAt desc)`, `procurements(vendorId, receivedDate desc)`, `stockMovements(details.producedAt desc)`) to testing and production Firebase projects and confirm index status reaches `READY` before enabling server `.where('status', ...)` filters in `reportController.js`.
4. **Online Dependency Pruning & Static Logo Compression:** While offline `package-lock.json` integrity was preserved during this implementation pass, when connected to npm run `npm --prefix client uninstall ...` for the 31 unused client packages (moving `@tailwindcss/vite` to `devDependencies`), remove `firebase`, `jspdf`, `jspdf-autotable` from `server/dependencies` (`nodemon` -> `devDependencies`), and optionally resize `server/assets/univillage-logo.jpeg` (`899,292 B`) to <45 KB.
5. **React DevTools Profiler & Shadowfax Upstream Latency:** Record component commit timings and live `k2k-storefront-api` P50/P95 timing under staging load.

---

## 20. Implemented Optimizations & Before/After Verification Results

All core performance optimizations across `client/`, `server/`, `firestore.indexes.json`, and automated test suites have been implemented without adding new infrastructure, changing Firestore schemas, or altering transactional stock/order/Shadowfax/GST semantics.

### 20.1 Summary of Implemented Code Changes

| Area / Findings | Implemented Changes | Key Modified / Created Files |
|---|---|---|
| **Bundle Splitting & SDK Removal (`F-01`, `F-09`, `F-10`, `F-16`, `F-21`, `F-22`, `F-25`, `F-33`)** | Verified/preserved `React.lazy()` routes + single `<ProtectedRoute>` in `App.tsx`; configured `manualChunks` (`vendor-react`, `vendor-firebase`, `vendor-charts`) in `vite.config.ts`; moved combo CRUD/history off direct client `firebase/firestore` SDK onto `/api/admin/combos/*` routes with lazy modal picker loading; ensured dynamic `import("xlsx")` + `file-saver` across all 6 Excel exporters, dynamic `import("firebase/storage")` in `CategoryForm.tsx`, lazy `firebase/analytics` init in `firebase.ts`; added `gzip` + immutable `/assets/` `Cache-Control` in `client/nginx.conf`. | `client/src/App.tsx`, `client/vite.config.ts`, `client/nginx.conf`, `client/src/services/firebase/firebase.ts`, `client/src/services/adminComboService.ts`, `client/src/pages/admin/AdminCombos.tsx`, `client/src/components/admin/categories/CategoryForm.tsx`, `client/src/pages/admin/{AdminOrders,AdminCustomers,OutOfStockPage,FinanceAnalysis,Reports}.tsx`, `client/src/services/api/vendorApi.ts`, `server/controllers/adminController.js`, `server/routes/adminRoutes.js` |
| **Auth Fast-Path & Listener Cleanup (`F-05`, `F-24`)** | `AdminContext` inspects `getIdTokenResult()` (`isAdmin === true \|\| role === "admin"`) to hydrate UI immediately on cached sessions while validating `POST /api/auth/admin/login` in background (failing closed on `401`/`403`); removed duplicate `onAuthStateChanged` subscriptions from `AdminOrders.tsx`, `AdminOrderDetails.tsx`, and `CustomerDetailsPage.tsx`. | `client/src/context/AdminContext.tsx`, `client/src/pages/admin/{AdminOrders,AdminOrderDetails,CustomerDetailsPage}.tsx` |
| **Request Lifecycle, Caching & Cancellations (`F-04`, `F-19`, `F-20`, `F-29`, `F-32`, `F-34`)** | Created `requestCache.ts` (`cachedGet` in-flight coalescing + `AbortSignal` isolation + explicit `30_000 ms` TTL strictly for categories & membership plans, `ttlMs = 0` default everywhere else + `invalidateRequestCache` on writes); fixed `api.ts` `401` retry to `api.request(originalRequest)` with `_retry` guard; wired `AbortController` across Dashboard, FinanceAnalysis, Reports, Customers, Vendors, MembershipMembers; removed `refreshInventoryAfterCancellation`; raised `VariantDetailsPage` visibility/focus cooldown to `30s` and removed post-mutation `setTimeout` refetches; merged/lazy-initialized mount date state in `AdminDashboard`, `FinanceAnalysis`, `ProductAnalysis`, and `Reports` (`30d` default); parallelized product+variants fetch with deduplicated refresh in `ProductDetailsPage`; deferred `/membership` plans fetch in `MembershipPage` until leaving `"members"` tab; increased coupon batch export page size (`limit=50`). | `client/src/services/api/{requestCache.ts,api.ts,categoryApi.ts,membershipApi.ts,membershipCouponApi.ts,orderApi.ts}`, `client/src/pages/admin/{AdminDashboard,FinanceAnalysis,ProductAnalysis,ProductDetailsPage,VariantDetailsPage,Reports,AdminOrders,AdminOrderDetails,MembershipPage}.tsx`, `client/src/components/admin/membership/MembershipCoupons.tsx` |
| **Dashboard, Products, Variants & Categories (`F-02`, `F-03`, `F-06`, `F-07`, `F-11`, `F-12`, `F-30`)** | `/api/dashboard/stats`: uses `users.count().get()`, date-bounded `orders.select(...)`, bounded concurrent variant reads (`concurrency = 10`, mock-safe `.select()`), `inFlightStats` request coalescing per date range, hoisted date timestamps, and cleaned 10 debug log lines; `AdminProducts.tsx` uses `GET /api/products?includeStockAlerts=true` (`productStockService.js`) with bounded concurrency `10` instead of `/dashboard/stats`; `VariantController.getVariantById` supports direct `?productId=` lookup and zero-field `.select()` on `collectionGroup('variants')`; `ProductController.resolveDeprecatedCategoryFields`, `categoryMembershipService`, `catalogManifestService`, and `traceabilityRootService` batch reads via `createRequestDocumentReader` (`db.getAll` up to 100 refs with `fieldMask`); `CategoryController` parallelizes slug uniqueness checks. | `server/routes/dashboard.js`, `server/services/{requestDocumentReader.js,productStockService.js,categoryMembershipService.js,catalogManifestService.js,traceabilityRootService.js}`, `server/controllers/{ProductController.js,VariantController.js,CategoryController.js}` |
| **Customers, Orders, Reports, Procurements & Invoices (`F-08`, `F-13`, `F-14`, `F-15`, `F-18`, `F-23`, `F-31`, `F-35`)** | `reportController.js` projects invoice `.select(...)` fields and batches unique `users` + `addresses` via `createRequestDocumentReader`; `adminController.getAllUsers` projects `USER_LIST_FIELDS` and pre-filters `?view=members` before calling `verifiedPhones()`; `getCustomerWithOrders` & `adminGetOrderById` parallelize queries, batch product image lookups via `db.getAll`, and embed `membership` summary so `CustomerDetailsPage` skips a second `/membership/user/:id` roundtrip when present; `procurementRoutes.js` & `vendorRoutes.js` `/export` exclude inline base64 attachments/certificates via `.select()`; `VendorReceiptEditor` skips fetching all vendors when `:vendorId` is present; `processingShipment.js` enables keep-alive `http.Agent`/`https.Agent`; `invoicePdf.js` caches the logo buffer in module memory (`getLogoData()`); `firestore.indexes.json` created for composite query paths. | `server/controllers/{reportController.js,adminController.js,orderController.js,membershipController.js}`, `server/routes/{procurementRoutes.js,vendorRoutes.js}`, `server/services/{processingShipment.js,invoicePdf.js}`, `firestore.indexes.json` |
| **React Rendering & DOM Pagination (`F-26`, `F-27`, `F-28`)** | Added `useMemo` in `FinanceAnalysis`, `AdminCustomers`, `MembershipMembers`, `AdminOrders`, `OutOfStockPage`, `AdminProducts`, `AdminCombos`, and `AdminVendors` (`VendorDirectory`, `ProcurementDirectory`); added `50`/page DOM pagination + `Show all` toggle in `AdminOrders.tsx`; removed `statusRevision` remount `key` in `AdminOrderDetails.tsx`; removed render-loop `console.log` in `OutOfStockPage.tsx`. | `client/src/pages/admin/{AdminOrders,AdminOrderDetails,AdminCustomers,OutOfStockPage,AdminProducts,FinanceAnalysis,AdminCombos,AdminVendors}.tsx`, `client/src/components/admin/membership/MembershipMembers.tsx` |

### 20.2 Measured Before vs. After Production Build & Automated Verification

| Verification Metric | Before Baseline (`bb35f73`) | After Implementation | Verified Delta |
|---|---|---|---|
| **Emitted JS / CSS Assets** | 1 JS file + 1 CSS file | **71 JS chunks + 2 CSS files** (`73` assets) | Modular route, chart, datepicker, and Excel code splitting |
| **Primary Entry JS (`index-*.js`)** | `2,225,357 B` (`2,173.20 KB`) raw / `599,236 B` (`585.19 KB`) gzip | **`275,715 B` (`269.25 KB`) raw / `87,941 B` (`85.88 KB`) gzip** (`76,412 B` brotli) | **-87.6% raw / -85.3% gzip** |
| **Initial `/admin/login` Total JS** (`index` + `vendor-react` + `vendor-firebase` + `AdminLogin`) | `599,236 B` (`585.19 KB`) gzip | **`504,146 B` raw / `143,866 B` (`140.49 KB`) gzip** (`124,466 B` brotli) | **-76.0% gzip** (`>109 KB` under `<250 KB` target) |
| **Cold `/admin/dashboard` Total JS** (+ `vendor-charts` + `AdminDashboard`) | `599,236 B` (`585.19 KB`) gzip | **`854,016 B` raw / `247,797 B` (`241.99 KB`) gzip** (`212,074 B` brotli) | **-58.6% gzip** |
| **On-Demand Heavy Chunks (Deferred)** | Bundled eagerly in entry | `xlsx` (`429.50 KB` raw / `143.09 KB` gz), `vendor-charts` (`347.65 KB` / `103.20 KB` gz), `react-datepicker` (`172.10 KB` / `44.07 KB` gz) | Verified **0** static occurrences of `firebase/firestore`, `firebase/storage`, `firebase/analytics`, or `xlsx` in entry chunk |
| **Main Stylesheet (`index-*.css`)** | `108,725 B` (`16.96 KB` gzip) | **`87,695 B` raw / `14,632 B` gzip** (`+ 21.68 KB` datepicker CSS split) | **-19.4% raw / -15.8% gzip** |
| **Rollup Build Warnings (`vite build`)** | 1 warning (`variantApi.ts` dynamic/static conflict) | **0 warnings** (`3,377 modules`, `26.81s`) | Clean production bundle |
| **Client Unit Tests (`vitest run`)** | 5 files / 122 tests | **7 files / 129 tests passed, 0 failed** (incl. `catalogPerformance.test.ts`, `requestCache.test.ts`) | **+7 new perf tests, 100% pass** |
| **Server Unit Tests (`node --test`)** | 3 files / 10 suites / 95 subtests | **4 files / 10 suites / 105 tests passed, 0 failed** (incl. `performance.test.js` batching, coalescing, member filter, customer membership embed, combo CRUD) | **+10 new perf/contract tests, 100% pass** |
| **TypeScript (`tsc -b`) & ESLint** | Pre-edit dirty state / unchecked | **0 TypeScript errors, 0 ESLint errors** | Verified clean |

