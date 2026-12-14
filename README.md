# SAI Procurement, Receiving & Inventory System — Developer Handover Guide

## 1. System Vision & Architecture Principles
The **SAI System** unifies four operational departments (**1. Requisition → 2. Purchasing → 3. Delivery & Receiving → 4. Inventory & Replenishment**) around two core goals: **Efficiency** (eliminating paper forms, Excel quote tallies, handwritten GR numbers, and repetitive stock checks) and **Effectiveness** (enforcing hard validation gates, 3-way invoice matching, FEFO/FIFO batch controls, and Segregation of Duties).

* **Phase 1 Standalone Architecture (SAP on Hold):** All ERP/SAP integrations are isolated behind `sap_sync_status = 'DEFERRED_PHASE_2'` flags on `purchase_orders` and `goods_receipts`. The application operates 100% standalone today and is schema-ready for Phase 2 API sync once client sign-off is achieved.
* **Zero Handwritten / Paper Handoffs:**
  * Goods Receipts auto-generate immutable `GR-YYYY-XXXXX` numbers upon inspection pass.
  * Material Issue Slips auto-generate immutable `MIS-YYYY-XXXXX` numbers upon stock reservation.
* **Idempotency & Auditability:** Every state-changing request (`POST`, `PATCH`, `PUT`) requires a client-generated UUID `Idempotency-Key` header and writes an immutable record to `audit_events`.

---

## 2. Repository Artifacts & File Map

| Artifact File | Purpose | Target Team |
| :--- | :--- | :--- |
| `docs/SAI_FlowDiagram_Updated.html` | Interactive Mermaid workflow showing `[AUTO]` tasks, `[GATE]` validations, human decisions, and Phase 2 SAP hold nodes. | Product, QA, Devs |
| `docs/SAI_System_ERD.html` | Visual Entity-Relationship Diagram across all 5 table groups. | Backend, Database |
| `database/schema.dbml` | DBML source for [dbdiagram.io](https://dbdiagram.io/d) — export directly to PostgreSQL/MySQL DDL. | Backend, Database |
| `database/seed.sql` | Idempotent PostgreSQL seed script with all **9 RBAC roles**, Cebu/Mandaue sites, FEFO batches, and 90-day issue history. | Backend, QA |
| `api/sai-system-openapi.yaml` | OpenAPI 3.0.3 spec for Postman import and TypeScript client generation. | Backend, Frontend, QA |
| `frontend/src/hooks/useWorkflowGuard.ts` | React hook enforcing RBAC button visibility, Segregation of Duties, version locks, and `Idempotency-Key` rotation. | Frontend |
| `frontend/src/validation/workflowSchemas.ts` | Client-side Zod validation schemas for instant inline field alerts. | Frontend |

---

## 3. Quick Start Setup (Local & Staging)

### Step 1: Generate & Apply Database Schema
1. Open [dbdiagram.io](https://dbdiagram.io/d) and paste `database/schema.dbml`.
2. Click **Export > PostgreSQL** and save as `database/001_init_schema.sql`.
3. Run migrations and load QA seed data:
   ```bash
   psql -U postgres -d sai_system -f database/001_init_schema.sql
   psql -U postgres -d sai_system -f database/seed.sql
   ```

### Step 2 — Start the authenticated application

1. Install `backend/requirements.txt` in the project virtual environment. Keep `DATABASE_URL`, `JWT_SECRET`, optional `AUTH_PEPPER` and the QA-only `DEV_SEED_PASSWORD` in the ignored `backend/.env`. Generate independent random values for the secrets. Use at least 32 random bytes for the signing key. Changing the pepper requires resetting existing passwords.
2. From `backend/`, run `python -m uvicorn app.main:app --port 3000` with the virtual environment active. Startup needs the table owner's migration permissions on `users` and `audit_events`. It restricts direct Supabase browser access to those tables and initializes only missing password hashes for `@sai.local` accounts. Use an isolated QA database for sample accounts.
3. From `frontend/`, run `npm ci` and `npm run dev`. Open [Sign In](http://localhost:5173/login). QA accounts use `DEV_SEED_PASSWORD_<LOGIN>` in `backend/.env`, for example `DEV_SEED_PASSWORD_ADMIN` for `admin@sai.local`. Missing entries default to `DEV_SEED_PASSWORD`. These settings only initialize missing hashes. Reset existing passwords in **Existing Users & Roles**. The application never writes password changes back to the file.
4. See [FastAPI documentation](http://localhost:3000/docs) for the current API. Send email and password to `POST /api/v1/auth/login`, then use the returned bearer token. Sign-out revokes that session. Account deactivation, role changes and password resets invalidate all sessions for that user.
5. On an isolated seed with initial passwords, run `python scripts/verify_workflow_roles.py` from the repository root. The permission checks record sign-in and sign-out events.

---

## 4. Core Business Rules & Hard Validation Gates

### Department 1: Requisition (`purchase_requests`)
* **Live Stock Redirect:** On PR submit, if `available_qty >= requested_qty` at the target site, block PR creation (`409 STOCK_AVAILABLE_REDIRECT`) and convert to a Stock Issue.
* **Duplicate Coverage Gate:** Warn (`409 DUPLICATE_COVERAGE_DETECTED`) if an open PR, Replenishment, or PO already covers that item/site unless `confirm_additional_need = true`.
* **Compliance & Urgency:** Mandatory PDF/image attachment if `requires_food_safety = true`; mandatory `urgency_reason` (≥ 15 chars) if `is_urgent = true`.
* **Versioning on Return:** ODM `RETURN` preserves the current snapshot as read-only and requires `version + 1` edits before resubmission.

### Department 2: Purchasing (`rfqs`, `quotations`, `purchase_orders`)
* **3-Quote Rule:** Awarding an RFQ requires ≥ 3 supplier quotes unless `waiver_approved = true` with an attached justification document.
* **Price & Qty Lock:** PO line unit prices and quantities cannot exceed the winning quotation and approved PR uncovered quantity.
* **Segregation of Duties:** `REQUESTOR` cannot approve their own PR (`ODM`); `PROCUREMENT_SPEC` cannot approve their own PO (`STRATEGIC_LEAD`); `ADMIN` has audit-only read access on operational tables.

### Department 3: Delivery & Receiving (`goods_receipts`, `supplier_invoices`)
* **Tolerance & Evidence Gate:** Cumulative accepted quantity cannot exceed `ordered_qty * (1 + tolerance_pct)`. Any `rejected_qty > 0` requires a reason and photo evidence.
* **FEFO & COA Gate:** Perishable items must meet `expiry_date >= CURRENT_DATE + min_shelf_life_days`; COA-required items cannot post GR without a COA attachment.
* **Automated 3-Way Match:** `DCT` invoice entry compares `PO Price/Qty` vs. `Digital GR Accepted Qty` vs. `Invoice Billed Qty/Amount`. Any discrepancy sets `match_status = VARIANCE_DISPUTED` and blocks `FINANCE` payment.

### Department 4: Inventory, Issuance & Replenishment (`stock_issues`, `replenishments`)
* **FEFO / FIFO Auto-Picker:** Stock issues automatically allocate batches sorted by earliest `expiry_date` (`FEFO`) or oldest `received_at` (`FIFO`). Skipping the suggested batch requires a logged `batch_override_reason`.
* **Dispute Freeze & Single-Shortfall Guard:** Reporting a `SHORTAGE` or `DAMAGE` dispute freezes MIS acknowledgment without blindly mutating stock balances. `SHORTAGE` disputes allow at most **one** supplemental issue ticket (`supplemental_issued = true`).
* **Physical Count Gate & 90-Day Reorder Math:** Replenishment handoff is blocked (`409 PHYSICAL_VARIANCE_BLOCKED`) if `verified_physical_qty != system_recorded_qty`. Once verified, suggested reorder quantity is computed via:
  `MAX(0, CEIL((total_issued_90d / 90) * avg_lead_time_days + safety_stock - (net_available + open_pr_po_qty)))`

---

## 5. QA Test Accounts (Pre-Loaded by `seed.sql`)

| Role | Email | Primary QA Responsibility |
| :--- | :--- | :--- |
| `REQUESTOR` | `requestor@sai.local` | Create/submit PRs, test live stock redirect, create Stock Issues, raise disputes |
| `ODM` | `odm@sai.local` | Approve, return (v+1), or reject PRs |
| `PROCUREMENT_SPEC` | `procurement@sai.local` | Log supplier quotes, test 3-quote/waiver gate, draft POs |
| `STRATEGIC_LEAD` | `strategiclead@sai.local` | Final PO approval & dispatch |
| `GR_CREATOR` | `grcreator@sai.local` | Inspect deliveries, test COA/shelf-life gates, post Digital GRs |
| `STOCKROOM` | `stockroom@sai.local` | Confirm FEFO/FIFO picks, resolve disputes, run 90-day reorder calculator |
| `DCT` | `dct@sai.local` | Log supplier invoices and run automated 3-way matching |
| `FINANCE` | `finance@sai.local` | Record payments on `MATCHED` invoices |
| `ADMIN` | `admin@sai.local` | Manage users/catalog; verify operational approval endpoints return `403 Forbidden` |
