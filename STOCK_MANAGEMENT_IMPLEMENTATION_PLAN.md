# Stock Management Implementation Plan

Phases 3 and 4 can run in parallel once the stock API and page are ready. Phase 5 connects both pipelines to sales. Complete Phase 6 before treating the new balances as live.

## Phase 1 — Stock model and admin API

- Implement an admin stock API in the Express server and follow the existing authentication and admin authorization pattern. Reuse vendor and procurement identifiers where available. Reference the applicable receipt or receipt line from a stock posting and prevent posting it twice.
- Use Firestore for stock balances and append-only movements. Record the action, quantity changes, units, timestamp, actor, and source reference. Keep original kg and converted litres on ghee receipts and oil production records, with the conversion method and factor when applicable.
- Store mass in integer grams, volume in integer millilitres, and filled bottles as whole counts. Display kg and litres in the UI and apply the agreed rounding rule at conversion time.
- Post each receipt, production batch, packing run, sale, and reversal transactionally. Validate quantities and available stock on the server, reject negative balances, and use stable operation identifiers to make retries safe. Correct posted mistakes with a linked adjustment or reversal so the history stays traceable.

**Completion check.** Agree on conversion inputs and rounding. Verify that a stock movement either posts in full or leaves balances intact, and that retrying it applies it once.

### Phase 1 API

All endpoints use existing admin authentication. The warehouse balances and movement history are stored in `stockBalances` and `stockMovements`.

| Endpoint | Contract |
|---|---|
| `GET /api/admin/stock/balances` | Returns all eight warehouse balances, including zero quantities before the first posting. |
| `GET /api/admin/stock/movements` | Returns newest postings first. With `productionDate=YYYY-MM-DD`, returns lots recorded for that IST calendar day. Pass `nextCursor` as `after` with the same filter to load the next page. |
| `POST /api/admin/stock/movements` | Creates a posting and returns its stock changes. Identical retries return the original changes. A conflicting posting or insufficient balance returns HTTP 409. |

| Posting type | Required fields besides `type` |
|---|---|
| `receipt` | `procurementId`, `material` (`ghee` or `mustardSeed`), optional zero-based `line` (defaults to 0), and `conversion` for ghee. The kg quantity comes from the procurement line. |
| `production` | `lotId` or `operationId`, `productionDate` (YYYY-MM-DD), `seedGrams`, `oilGrams`, `cakeGrams`, and `conversion`. |
| `packing` | `operationId` and `counts` keyed by `ghee100`, `ghee250`, `ghee500`, or `mustardOil1L`. Post ghee and oil packing runs separately. |
| `adjustment` | `operationId`, balance `item`, signed integer `delta` in the item's unit, and `reason`. |
| `reversal` | Original `movementId` and `reason`. |

New ghee procurements recorded in kg post to warehouse stock automatically when the item name ends in “ghee”. Previously saved ghee receipts that were never posted can be reconciled through the admin stock API. Oil lots automatically convert the actual oil yield after the admin enters it in kg. The API defaults to 900 g/L for ghee and 910 g/L for mustard oil, using the Department of Consumer Affairs reference for soft oils. It rounds the converted volume to the nearest mL. The unpackaged stock cards show the stored litres and equivalent kg.

## Phase 2 — Sidebar and Stock Management page

- Add **Stock Management** in `client/src/components/admin/layout/Sidebar.tsx` and register `/admin/stock-management` in `client/src/App.tsx` under the existing admin layout.
- Provide two tabs, **Ghee** and **Mustard Oil**. Each tab shows current warehouse balances, actions for its workflow, and stock movement history.
- Show the quantity and unit beside each balance. In packing forms, preview how much bulk stock will be used and how many filled bottles will be added before posting.

**Completion check.** An admin can open Stock Management from the sidebar, switch between both tabs, and view balances and movement history.

## Phase 3 — Ghee receiving and packing

```mermaid
flowchart LR
    A["Vendor receipt in kg"] --> B["Record converted litres"]
    B --> C["Unpackaged ghee in litres"]
    C --> D["Pack into 100, 250 or 500 mL bottles"]
    D --> E["Filled stock by bottle size"]
    E --> F["Deduct the size and count sold"]
```

| Action | Admin input or source | Stock change |
|---|---|---|
| Receive ghee | Vendor receipt, received kg and converted litres | Add litres to unpackaged ghee |
| Pack ghee | Filled bottle count for each selected size | Deduct the sum of count × size from bulk stock and add filled bottles by size |
| Sell ghee | Existing order line with variant and quantity | Deduct the sold count from that variant's filled stock |

The tab shows unpackaged litres and three filled bottle counts. For example, packing 12 × 250 mL deducts 3 L from bulk and adds 12 bottles to the 250 mL balance.

**Completion check.** A test receipt adds bulk litres once. Packing 12 × 250 mL reduces bulk stock by 3 L and adds 12 filled bottles. All three sizes and insufficient-stock handling pass.

## Phase 4 — Mustard oil receiving, production, and packing

```mermaid
flowchart LR
    A["Vendor seed receipt in kg"] --> B["Mustard seed stock in kg"]
    B --> C["Production batch deducts seed used"]
    C --> D["Admin enters actual oil yield in kg"]
    C --> E["Admin enters actual cake yield in kg"]
    D --> F["Convert to litres and add unpackaged oil"]
    E --> G["Oil cake stock in kg"]
    F --> H["Pack into filled 1 L bottles"]
    H --> I["Shared filled bottle balance"]
    I --> J["Sale deducts 1, 2 or 3 bottles per variant unit"]
```

| Action | Admin input or source | Stock change |
|---|---|---|
| Receive mustard seed | Vendor receipt and received kg | Add kg to seed stock |
| Record production lot | Lot ID, production date, seed used in kg, actual oil yield in kg, actual oil cake yield in kg, and converted oil litres | Deduct seed, add unpackaged oil in litres, and add oil cake in kg in one transaction |
| Pack oil | Count of filled 1 L bottles | Deduct 1 L per bottle and add the same count to shared filled stock |
| Sell oil | Existing order line with variant and quantity | Deduct order quantity × bottles per variant unit |

The tab shows seed kg, unpackaged oil litres, filled 1 L bottles, and oil cake kg. Oil cake has a balance and movement history. The 1 L, 2 L, and 3 L catalog variants represent bundles of the same filled bottle. An order for two 3 L variants uses six bottles.

- Give each production lot a unique ID and store it as a production entry in `stockMovements`. Let the admin enter the production date only (IST calendar day). Store `details.productionDate` as YYYY-MM-DD and normalize the existing `details.producedAt` query key to IST midnight for compatibility with historical date filters. Record a separate server timestamp and the admin identity for when the entry was posted.
- Show production lots in the Mustard Oil history with the lot ID, production date, seed consumed in kg, and both actual yields. Allow filtering by production date so the admin can look up past batches.

**Completion check.** A test lot deducts the recorded seed quantity and saves both actual yields in one transaction. A lot entered later still appears under its actual production date and shows when it was posted. Packing reduces bulk oil and adds to the shared bottle count while the cake balance reflects production.

## Phase 5 — Catalog, sales, and reversals

The current order controller deducts and restores `units_in_stock` per variant. The product stock service and dashboard also read variant stock. Review these paths and variant admin edits before enabling the new pipelines.

- Map managed variants by stable IDs. Ghee variants map to their respective filled-size balances. All three oil variants map to the shared 1 L bottle balance with multipliers of 1, 2, and 3.
- Keep `units_in_stock` on variants. For managed variants, make it read-only in the variant editor and derive it from packaged stock. Ghee uses the filled count for its size. Oil uses `floor(shared 1 L bottle count / bottles per variant)`, so a balance of 10 bottles gives variant availability of 10, 5, and 3 for 1 L, 2 L, and 3 L respectively. Refresh all affected values when the packaged balance changes. Count the shared balance once in physical stock totals.
- Remove `units_in_stock` from combo documents, forms, and write payloads. Remove combo-level stock adjustments and physical stock totals. Derive combo availability from the quantities required of its component variants and their underlying stock balances. If multiple components draw from the same oil balance, add their bottle requirements before calculating availability.
- At order creation, expand combo lines into their component quantities and aggregate demand from standalone variants and combos before checking and deducting stock. For example, one 2 L and one 3 L oil variant require five bottles. Store the underlying stock quantities consumed with the order so cancellations and eligible returns can restore the original quantities exactly once.
- Route mapped stock corrections through Stock Management. Keep the existing inventory path for other products. Verify catalog availability, out-of-stock views, and dashboard totals against the physical balances and their units.

**Completion check.** Variant stock updates after packing and sales. Combo forms have no stock field, and combo availability and checkout use component stock. Mixed carts consume the correct combined quantities, concurrent orders cannot oversell, and eligible reversals restore stock once.

## Phase 6 — Opening balances, staging, and release

- Confirm product and variant IDs and reconcile physical opening quantities. Count oil bottles once across all variants and record the snapshot as opening movements.
- In staging, run both pipelines from receipt through sale. Verify duplicate receipts, insufficient stock, mixed oil variants, concurrent purchases, cancellation and return retries, and existing products outside these pipelines.
- Reconcile pending orders and agree on how pre-cutover cancellations and returns will be handled. Enable the new paths after staging and opening balance reconciliation.
- Switch combo readers and writers to component-based availability, then clear the legacy `units_in_stock` field from existing combo documents. Verify historical order handling before cutover.
- Compare the first receipts, production run, packing runs, and sales against physical warehouse counts and movement history.

**Completion check.** Opening balances are reconciled, staging checks pass, and the first live movements match warehouse counts.

### Cutover procedure

1. In the selected environment, set `APP_ENV` to `testing` or `production` and supply `WAREHOUSE_VARIANTS` as a JSON object. Its six keys are `ghee100`, `ghee250`, `ghee500`, `mustardOil1L`, `mustardOil2L`, and `mustardOil3L`. Each value has the confirmed Firestore `productId` and `variantId`. Use the same mapping for the reconciliation command and every server instance handling stock or sales.
2. Run `node server/scripts/reconcileWarehouseStock.js` from the repository root. The dry run shows the mapped variants, the existing combo components linked to them, pending orders requiring review, and current balances for the selected Firebase project.
3. Reconcile pre-cutover orders and count available warehouse stock. Record eight absolute quantities in a JSON file. Use integer mL for `gheeBulk` and `mustardOilBulk`, integer grams for `mustardSeed` and `mustardOilCake`, and whole bottle counts for `ghee100`, `ghee250`, `ghee500`, and `mustardOil1L`. Count the oil 1 L bottles once. Run `node server/scripts/reconcileWarehouseStock.js --counts <file>` to preview the differences.
4. During cutover, pause sales and warehouse stock writes. With the same exported mapping, run `node server/scripts/reconcileWarehouseStock.js --counts <file> --actor <operator> --apply`. This writes the opening movement, all balances, and derived variant availability in one transaction. Repeating the same opening command is safe.
5. Confirm that every checkout writer sends variant lines or explicit `comboId` lines to `POST /api/orders/create`. Combo listings can read derived availability from `GET /api/catalog/combo-availability`. After the readers and writers have switched, run `node server/scripts/reconcileWarehouseStock.js --remove-combo-stock` to remove legacy combo stock fields. Historical combo stock entries are available in the admin history drawer.
6. Resume sales after staging passes. Test a mixed cart with a combo and a standalone oil variant, one eligible reversal, and a non-managed variant. Reconcile a pre-cutover returned order against the actual product received before posting any warehouse adjustment. The order is flagged for review when it lacks a warehouse deduction snapshot.
