"""Rebuild the 13 Dec 2026 SIA review with ReportLab and Windows fonts.

Run .venv/Scripts/python scripts/generate_architecture_pdf.py from the repository.
The key dictionary and HTTP inventory are derived from source. The findings and
test observations are an editorial snapshot. Re-audit them before a new edition.
"""
import ast
import re
from pathlib import Path
from xml.sax.saxutils import escape
from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import Paragraph

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "docs/System_Project_SIA_Analysis_and_Architecture.pdf"
SQL = (ROOT / "database/001_init_schema.sql").read_text(encoding="utf-8")
DDL = dict(re.findall(r"CREATE TABLE IF NOT EXISTS (\w+) \((.*?)\);", SQL, re.S))
ENUMS = dict(re.findall(r"CREATE TYPE (\w+) AS ENUM \((.*?)\);", SQL, re.S))
assert len(DDL) == 23 and len(ENUMS) == 12
W, H = A4
X, WIDTH = 42, W - 84
NAVY, INK, MUTED = "#102944", "#1B344B", "#466176"
TEAL, AQUA, BLUE = "#007368", "#66E0C7", "#145798"
PALE, RULE, WHITE = "#EFF5F8", "#D2DFE8", "#FFFFFF"
GOLD, WARM = "#905019", "#FFF4E1"
for name, file in (("Text", "calibri"), ("Strong", "calibrib"), ("Code", "consola")):
    pdfmetrics.registerFont(TTFont(name, f"C:/Windows/Fonts/{file}.ttf"))
pdfmetrics.registerFontFamily("Text", normal="Text", bold="Strong")
OUT.parent.mkdir(exist_ok=True)
c = Canvas(str(OUT), pagesize=A4, pageCompression=1)
c.setTitle("System Project SIA | Analysis and architecture")
c.setSubject("Procurement, receiving and inventory • Technical review • 13 December 2026")
c.setAuthor("System Project SIA | Engineering review")
chapters = ["", "System concept and architecture", "Algorithms and lifecycle transitions",
            "Validation and edge cases", "Current state and release plan"]
pages = []
blocks = []


def rect(x, top, w, h, color, radius=0):
    c.setFillColor(HexColor(color))
    c.roundRect(x, H-top-h, w, h, radius, stroke=0, fill=1)


def label(x, top, s, size=10, font="Text", color=INK, right=False):
    c.setFillColor(HexColor(color))
    c.setFont(font, size)
    length = pdfmetrics.stringWidth(s, font, size)
    assert length <= (x if right else W-x), s
    (c.drawRightString if right else c.drawString)(x, H-top-size, s)


def para(s, w, size, font="Text", color=INK):
    style = ParagraphStyle("p", fontName=font, fontSize=size, leading=size*1.27,
                           textColor=HexColor(color), splitLongWords=1)
    p = Paragraph(escape(s).replace("\n", "<br/>"), style)
    p.wrap(w, 2000)
    return p


def put(p, x, top):
    p.drawOn(c, x, H-top-p.height)


def page(section, title, source):
    global blocks
    blocks = []
    pages.append((section, title, source, blocks))


def body(s):
    blocks.append(("body", s))


def heading(s):
    blocks.append(("heading", s))


def note(title, s, warning=False):
    blocks.append(("note", title, s, warning))


def code(s):
    blocks.append(("code", s.strip().splitlines()))


def table(header, rows, widths, size=10.2, mono=False):
    assert sum(widths) == 100
    blocks.append(("table", [header.split("|")] + [r.split("|") if isinstance(r, str) else r for r in rows],
                   [WIDTH*n/100 for n in widths], size, mono))


def diagram(rows):
    blocks.append(("diagram", rows))


def render(entry, top, scale, draw):
    def box(*args):
        if draw:
            rect(*args)

    def copy(p, x, y):
        if draw:
            put(p, x, y)

    def line(*args):
        if draw:
            label(*args)

    tag, data, *opts = entry
    k = scale
    if tag in ("body", "heading"):
        sub = tag == "heading"
        p = para(data, WIDTH, (14 if sub else 11.6)*k, "Strong" if sub else "Text", TEAL if sub else INK)
        copy(p, X, top)
        return p.height + (5 if sub else 12)*k
    if tag == "note":
        message, warn = opts
        color = GOLD if warn else TEAL
        p = para(message, WIDTH-28, 10.9*k)
        h = p.height+36*k
        box(X, top, WIDTH, h, WARM if warn else "#E6F6F3", 5)
        box(X, top+4, 3, h-8, color)
        line(X+14, top+7*k, data, 11*k, "Strong", color)
        copy(p, X+14, top+23*k)
        return h+13*k
    if tag == "code":
        fs = min(9.9*k, (WIDTH-30)/max(pdfmetrics.stringWidth(s, "Code", 1) for s in data))
        assert fs > 7.5, data
        h = 20*k + len(data)*fs*1.45
        box(X, top, WIDTH, h, NAVY, 5)
        for i, s in enumerate(data):
            line(X+14, top+9*k+i*fs*1.45, s, fs, "Code", AQUA if s.startswith("#") else WHITE)
        return h+14*k
    if tag == "links":
        for i, (s, suffix) in enumerate(data):
            x = X+(i%2)*WIDTH/2
            y = top+(i//2)*21*k
            line(x, y, s+"  →", 10.3*k, "Strong", BLUE)
            if draw:
                c.linkURL("https://supabase.com/docs/guides/"+suffix, (x, H-y-15, x+205, H-y), relative=0, thickness=0)
        return 48*k
    if tag == "erd":
        gap = 49
        width = (WIDTH-2*gap)/3
        for i, row in enumerate(data):
            y = top+i*33*k
            for j, text in enumerate(row):
                if not text:
                    continue
                center = X + (width+gap)*(j/2) + width/2
                if j%2:
                    font, size, color = "Code", 9.2, TEAL
                else:
                    box(center-width/2, y, width, 26*k, NAVY if j == 2 else "#E6F6F3", 4)
                    font, size, color = "Strong", 10.9, WHITE if j == 2 else NAVY
                    assert pdfmetrics.stringWidth(text, font, size) < width-6
                line(center-pdfmetrics.stringWidth(text, font, size)/2, y+13*k-size*.61, text, size, font, color)
        return len(data)*33*k+7
    if tag == "diagram":
        for i, row in enumerate(data):
            w = (WIDTH-24)/len(row)
            for j, (title, sub) in enumerate(row):
                x = X+12+j*w
                box(x+3, top, w-6, 47*k, NAVY if i%2==0 else "#DAF1EF", 5)
                line(x+12, top+7*k, title, 11.4*k, "Strong", WHITE if i%2==0 else TEAL)
                line(x+12, top+24*k, sub, 9.7*k, "Text", "#DCEBFB" if i%2==0 else INK)
            if i < len(data)-1:
                line(W/2-5, top+47*k, "↓", 13*k, "Code", TEAL)
            top += 64*k
        return len(data)*64*k
    widths, size, mono = opts
    start = top
    for i, row in enumerate(data):
        assert len(row) == len(widths), row
        cells = []
        for j, (s, w) in enumerate(zip(row, widths)):
            font = "Strong" if not i else "Code" if mono and not j else "Text" if j else "Strong"
            p = para(s, w-16, (9.6 if not i else size*(.92 if font=="Code" else 1))*k,
                     font, WHITE if not i else INK if j else NAVY)
            cells.append(p)
        h = max(p.height for p in cells)+(10 if mono else 13)*k
        box(X, top, WIDTH, h, NAVY if not i else PALE if i%2 else "#FBFCFD")
        x = X
        for p, w in zip(cells, widths):
            copy(p, x+8, top+(h-p.height)/2)
            x += w
        top += h
    box(X, top, WIDTH, .7, RULE)
    return top-start+14*k


def draw_page(n, section, title, source, contents):
    chapter = int(section.split(".")[0])
    c.bookmarkPage(str(n))
    c.addOutlineEntry(section+"   "+title, str(n), level=0 if section.endswith(".1") else 1)
    rect(0, 0, W, 6, TEAL)
    label(X, 25, "SIA    /    SYSTEM ANALYSIS", 9.5, "Strong", TEAL)
    label(W-X, 25, chapters[chapter].upper(), 9.3, "Strong", MUTED, True)
    rect(X, 46, WIDTH, .7, RULE)
    label(X, 59, section, 17, "Strong", TEAL)
    label(X+49, 54, title, min(25, (WIDTH-49)/pdfmetrics.stringWidth(title, "Strong", 1)), "Strong", NAVY)
    k = 1.05
    while sum(render(b, 0, k, False) for b in contents) > 662:
        k -= .01
    assert k >= .81, (title, k)
    top = 99
    for b in contents:
        top += render(b, top, k, True)
    print(n, round(k,2), int(top), title)
    p = para(source, WIDTH-54, 8.9, "Text", MUTED)
    assert p.height < 33
    label(X, 763, "SOURCE", 8.6, "Strong", TEAL)
    put(p, X+51, 763)
    footer(n)
    c.showPage()


def footer(n):
    rect(X, 796, WIDTH, .7, RULE)
    label(X, 805, "SYSTEM_PROJECT_SIA     /     13 DEC 2026", 9.1, "Strong", MUTED)
    label(W-X, 804, f"{n:02}     /     {len(pages)+2:02}", 10, "Strong", TEAL, True)


def cover():
    c.bookmarkPage("1")
    c.addOutlineEntry("System Project SIA", "1")
    rect(0, 0, W, H, NAVY)
    rect(X, 53, 38, 5, AQUA)
    label(X, 76, "SYSTEM_PROJECT_SIA     /     ENGINEERING REVIEW", 12, "Strong", AQUA)
    label(X, 154, "System analysis", 48, "Strong", WHITE)
    label(X, 209, "and architecture", 48, "Strong", WHITE)
    label(X, 291, "Procurement, receiving and inventory", 21, "Text", "#D9EAF4")
    label(X, 328, "PostgreSQL    /    FastAPI    /    React + TypeScript", 14, "Text", AQUA)
    for i, s in enumerate(["Requisition", "Purchasing", "Receiving", "Inventory"]):
        x = X + i*130
        rect(x, 426, 119, 75, "#1C4260", 6)
        label(x+12, 438, "0"+str(i+1), 11, "Strong", AQUA)
        label(x+12, 462, s, 15, "Strong", WHITE)
        rect(x+59, 501, 1.3, 20, AQUA)
    rect(X, 520, WIDTH, 38, AQUA, 5)
    label(X+13, 531, "AUDIT EVENTS     /     ROLE-SCOPED HISTORY", 11, "Strong", NAVY)
    put(para("A review of the running API, the connected database and the source tree, with workflow decisions and release priorities for client acceptance.", WIDTH-24, 14, "Text", WHITE), X, 628)
    rect(X, 757, WIDTH, .7, MUTED)
    label(X, 774, "TECHNICAL REPORT     /     13 DECEMBER 2026", 10.5, "Strong", AQUA)
    label(W-X, 774, "01", 10.5, "Strong", WHITE, True)
    c.showPage()


def contents_page():
    c.bookmarkPage("2")
    c.addOutlineEntry("Contents and assessment", "2")
    label(X, 37, "Contents", 29, "Strong", NAVY)
    label(X, 86, "Select a section to jump to its analysis.", 11, "Text", MUTED)
    y = 119
    for i, (section, title, _, _) in enumerate(pages, 3):
        if section.endswith(".1"):
            label(X, y, chapters[int(section[0])].upper(), 10.5, "Strong", TEAL)
            y += 20
        label(X, y, section, 10, "Strong", MUTED)
        label(X+44, y, title, 11.2, "Text", INK)
        label(W-X, y, str(i).zfill(2), 10.4, "Strong", TEAL, True)
        c.linkRect("", str(i), (X, H-y-16, W-X, H-y+2), relative=0, thickness=0)
        y += 17.5
        if i == len(pages)+2 or pages[i-2][0][0] != section[0]:
            y += 9
    note_block = ("note", "Release assessment", "Use isolated QA data for the next acceptance cycle. Identity, database access, evidence privacy and schema parity need attention before broader use. The build and read checks are encouraging, but they cannot establish that every lifecycle write will succeed.", True)
    assert y + render(note_block, y, 1, True) < 790
    footer(2)
    c.showPage()


page("1.1", "An accountable purchasing cycle", "README.md §§1–4 • backend/app/main.py • routes/purchasing.py • routes/receiving.py • frontend/src/App.tsx")
body("“Efficient Yet Effective” means that the system calculates quantities, checks eligibility and carries document references across departments. People still justify exceptions, choose suppliers, confirm what arrived and authorize payment. The repository and sidebar use SIA, while the README and API use SAI.")
diagram([
    [("Requisition", "Requestor records a need"), ("ODM or Purchasing", "A reviewer decides the PR")],
    [("Sourcing", "Compare quotes and justify the award"), ("Purchase order", "Lead approves and dispatches")],
    [("Receiving", "Inspect, record lots and post GR"), ("Invoice control", "DCT matches and Finance pays")],
    [("Inventory", "Reserve, pick and acknowledge MIS"), ("Replenishment", "Verified demand can start a new PR")],
])
table("Handoff|Automation|Accountability retained", [
    "Request|Compare site stock and open demand before buying.|The owner confirms accuracy and additional need. A reviewer can return the same PR.",
    "Award|Digital quotes replace an Excel comparison. The winner supplies price and lead time.|Procurement records its rationale. A Strategic Lead handles waivers and PO decisions.",
    "Delivery|Accepted lines generate a GR reference, update receipts and create eligible stock lots.|The receiver documents rejects. Finance can pay only a matched invoice.",
    "Issue|A material issue slip (MIS) replaces a paper ticket. Stock is reserved before picking.|Stockroom explains lot overrides. The owner acknowledges or disputes the issue.",
], [19,40,41])
note("Phase 1 operates independently", "Purchase orders and goods receipts retain sap_sync_status = DEFERRED_PHASE_2. Dispatch and receipt are internal transitions. The banner describes a hold. No SAP delivery, retry, acknowledgment or reconciliation worker was found.")

page("1.2", "How a request crosses the stack", "frontend/src/main.tsx, App.tsx, api/client.ts, hooks/ • backend/app/main.py, core/ • frontend/package.json")
body("The React 19 application runs under Vite and TypeScript, with Tailwind CSS, shared styles and Zod. FastAPI serves the versioned JSON API. SQLAlchemy sessions execute bound PostgreSQL statements through psycopg. The browser does not write to PostgreSQL directly.")
table("Repository path|Responsibility at the boundary", [
    "database/001_init_schema.sql\n database/seed.sql|Define types, keys and relations, then populate development fixtures. Startup assumes the base tables already exist.",
    "backend/app/main.py|Registers seven routers, local CORS origins on ports 5173 and 3000, static uploads, the database health check and three lifespan helpers.",
    "backend/app/core/database.py|Reads DATABASE_URL, enables pool_pre_ping and ClientCursor, creates a session per dependency and closes it after the request.",
    "backend/app/core/guard.py\ncore/workflow.py|Resolve the active actor and enforce mutation roles and UUID keys. Shared functions check ownership/status, allocate references and write audit events.",
    "backend/app/routes/|Route modules own Pydantic inputs, row locks, SQL, responses and commits. The schemas/ directory is empty in this checkout.",
    "frontend/src/App.tsx\nhooks/useWorkspace.ts|Choose role and site, load users, sites and suppliers together, and refresh site-filtered catalog data on the shared revision.",
    "frontend/src/views/\ncomponents/ui.tsx|Render department queues, detail forms, decision controls and feedback. Views pass typed payloads through the same API client.",
    "frontend/src/types/workflow.ts\ntypes/workspaceTables.ts|Model roles, records and number/string quantities. Table definitions specify paths, filter options and sortable fields.",
], [40,60],10.1)
heading("One successful edit")
code("""owner saves → Zod and view checks → useAction → api/client.ts
PUT /api/v1/purchase-requests/{pr_id} + identity + UUID key
guard → lock PR → compare edit token → update header and lines
record_audit → commit → JSON detail → invalidate revision
queue and catalog re-fetch → keep active PR if still relevant""")
note("Configuration", "VITE_API_URL defaults to http://localhost:3000/api/v1. The role switcher stores an email locally. This is a development identity mechanism and supplies no proof of identity.", True)

page("1.3", "Entity relationships and cardinality", "database/001_init_schema.sql • PostgreSQL public schema metadata inspected read-only • backend/app/core/workflow.py")
body("The DDL header advertises 22 tables. Counting the statements and the connected public schema independently gives 23 tables. This report groups them by business ownership, combining the two inventory sections of the DDL and placing stock_batches with Inventory.")
blocks.append(("erd", [
    ("sites", "1 → *", "cost_centers", "1 → *", "cost_center_materials"),
    ("suppliers", "1 → *", "supplier_materials", "* ← 1", "catalog_items"),
    ("users", "1 → *", "audit_events", "", ""),
    ("replenishments", "1 → 0..1", "pr_lines", "* ← 1", "purchase_requests"),
    ("purchase_requests", "1 → 0..1", "rfqs", "1 → *", "quotations"),
    ("quotations", "1 → 0..1", "purchase_orders", "1 → *", "goods_receipts"),
    ("purchase_orders", "1 → *", "supplier_invoices", "* ← 1", "goods_receipts"),
    ("pr_lines", "1 → *", "po_lines", "1 → *", "gr_lines"),
    ("gr_lines", "1 → 0..1", "stock_batches", "* ← 1", "inventory_balances"),
    ("stock_batches", "1 → *", "stock_issue_lines", "* ← 1", "stock_issues"),
    ("stock_issues", "1 → *", "issue_disputes", "* ← 1", "stock_issue_lines"),
]))
heading("How to read the diagram")
body("Each arrow goes from the referenced parent to the referencing table. A parent can have zero or many children (*) or at most one (0..1). Repeated labels identify the same table. A GR line and its batch have optional unique references in both directions. Audit targets use entity_type and entity_id without a document foreign key.")
body("For example, a PR may have several lines but at most one RFQ. A receipt may support multiple supplier invoices. The following key dictionary lists every relationship, including optional parent keys and the master-data links omitted from the diagram.")
note("What integrity covers", "The connected schema has 23 primary keys, 59 foreign keys and 18 additional unique constraints. A unique nullable FK allows multiple absent links. The two unique GR-line and batch links do not prove reciprocal equality. The posting transaction writes both.")


def keys(group, names):
    heading(group)
    rows = []
    for name in names.split():
        definition = DDL[name]
        pk = re.search(r"(\w+) UUID PRIMARY KEY", definition)
        pk = pk[1] if pk else re.search(r"PRIMARY KEY \((.*?)\)", definition)[1]
        refs, unique = [], []
        for raw in definition.strip().splitlines():
            col = raw.strip().split()[0]
            fk = re.search(r"REFERENCES (\w+)", raw)
            if fk:
                refs.append(col + ("?" if "NOT NULL" not in raw else "") + " → " + fk[1] +
                            (" *" if "CASCADE" in raw else ""))
            if " UNIQUE" in raw:
                unique.append(re.search(r"UNIQUE \((.*?)\)", raw)[1] if "CONSTRAINT" in raw else col)
        if name == "gr_lines":
            refs.append("batch_id? → stock_batches")
        rows.append((name, pk + ("\nU   "+ " / ".join(unique) if unique else ""), "   ·   ".join(refs) or "—"))
    table("Table|Primary key and U|Foreign keys → target table", rows, [25,26,49], 10, True)


key_source = "database/001_init_schema.sql • U = additional unique key, slash separates keys, comma joins columns. ? = nullable FK. * = delete cascade. Targets use the primary key shown for that table."
page("1.4", "Keys for access, requests and orders", key_source)
keys("01   Access, master data and audit  /  8", "users sites cost_centers catalog_items cost_center_materials suppliers supplier_materials audit_events")
keys("02   Requisition  /  2", "purchase_requests pr_lines")
keys("03   Purchasing  /  4", "rfqs quotations purchase_orders po_lines")
page("1.5", "Keys for receipts and inventory", key_source)
keys("04   Delivery, receiving and invoice matching  /  3", "goods_receipts gr_lines supplier_invoices")
keys("05   Stock, disputes and replenishment  /  6", "inventory_balances stock_batches stock_issues stock_issue_lines issue_disputes replenishments")
heading("Where application checks complete the model")
body("The two bridge tables use pairs of UUIDs as primary keys. All other tables have a single UUID key. Supplier invoice numbers are unique per supplier. A balance is unique per site and material. A single quotation can back at most one PO. A PR may have multiple orders in the schema.")
note("References that require extra care", "The API checks that a dispute line belongs to its issue, that invoices match their GR and PO, and that a converted PR gets only one MIS. Individual FKs alone do not express these joint conditions. Audit entity IDs are polymorphic and may outlive deleted drafts.")

page("1.6", "PostgreSQL types and schema drift", "database/001_init_schema.sql • backend/app/core/database.py • routes/requisition.py • connected PostgreSQL catalog")
body("These are the exact enum labels in the DDL. A valid enum value does not establish a callable transition. The route handlers implement a subset and derive additional display states.")
table("PostgreSQL enum|Values in declaration order", [(name, "  ·  ".join(re.findall("'([^']+)'", vals))) for name, vals in ENUMS.items()], [29,71],9.9,True)
heading("Three startup checks can change an existing installation")
table("Startup helper in core/database.py|Behavior and observed difference", [
    "ensure_cost_center_materials|Creates and populates the bridge only if absent. It would add a seventh FOOD → Production pair. The seed and connected database have six pairs.",
    "ensure_requisition_and_supplier_schema|Converts a DATE needed_by_date to TIMESTAMP, backfills the line column definition if missing and creates an absent supplier bridge without the DDL’s created_at field.",
    "ensure_order_lifecycle_timestamps|Adds submitted_at and approved_at on purchase_orders. Neither column appeared in the inspected public schema. The PR date still had type DATE.",
], [44,56],9.9)
note("Validate before writing orders", "The PO submit and approval SQL references these columns. Successful GETs do not exercise those writes. Rehearse startup and a versioned migration on a disposable database. No startup DDL was triggered during this review.",True)

page("1.7", "Supabase readiness and trust boundaries", "Local configuration inspected without printing credentials • backend/app/core/{database,guard}.py • routes/uploads.py • links below open official Supabase guidance")
body("The configured database already uses a Supabase session pooler. The application still handles identity and evidence locally. PostgreSQL UUIDs, enums, NUMERIC fields, unique keys, lateral joins and transaction locks are in use. Only users and sites carry tenant_id directly.")
table("Boundary|Observed now|Recommended migration and acceptance check", [
    "Authentication|The switcher sends X-Dev-User-Email. The API looks up an active row. Anyone with a known active address can assert that identity.|Use Supabase Auth. Verify signature, issuer, audience and expiry. Bind the verified subject to an active internal user and tenant. Reject development headers outside local QA.",
    "Row access|All 23 public tables reported RLS disabled and the schema had zero policies. API tenant filters cover many reads. Catalog and supplier masters are shared.|Define ownership for shared masters. Restrict grants and enable RLS with read and write policies. Test a second tenant, every role and the ADMIN exception.",
    "Session context|A server-side SQLAlchemy connection does not automatically carry a browser JWT. A privileged connection may bypass policies.|Use a least-privilege runtime DB role. Bind verified identity in each transaction or use a JWT-aware gateway. Test pooled connections for context leakage.",
    "Evidence|StaticFiles serves local URLs under /uploads. Access to a file does not recheck the PR or GR owner.|Move files into private buckets. Persist stable object keys, authorize each read and sign short-lived URLs. Reconcile historical links, object counts and checksums.",
    "Connections|pool_pre_ping and ClientCursor are set. A connection budget per worker is absent from the code.|Set pool size, overflow, timeout and TLS policy. Keep migrations separate. If switching to shared transaction pooling, disable prepared statements and test locks.",
], [19,34,47],10.1)
note("Policy design", "Map application roles separately from the database connection role. For example, a receiving user can post an inspection but cannot approve an order. Confirm denials through both the API and any exposed Data API. Disabled RLS alone does not prove public access.",True)
heading("Supabase implementation references")
blocks.append(("links", [
    ("Auth and JWT verification","auth/jwts"), ("Row Level Security","database/postgres/row-level-security"),
    ("Private file delivery","storage/serving/downloads"), ("PostgreSQL connections","database/connecting-to-postgres")]))


def routes(name):
    """Read FastAPI decorators and role dependencies without starting the application."""
    app = ROOT / "backend/app"
    path = app / ("main.py" if name == "main" else f"routes/{name}.py")
    module = ast.parse(path.read_text(encoding="utf-8-sig"))
    prefix = next((kw.value.value for n in ast.walk(module) if isinstance(n, ast.Call)
                   and ast.unparse(n.func) == "APIRouter" for kw in n.keywords if kw.arg == "prefix"), "")
    for node in module.body:
        if not isinstance(node, ast.FunctionDef):
            continue
        for deco in node.decorator_list:
            if not isinstance(deco, ast.Call) or not isinstance(deco.func, ast.Attribute):
                continue
            method = deco.func.attr.upper()
            if method not in {"GET", "POST", "PUT", "DELETE", "PATCH"}:
                continue
            url = (prefix+deco.args[0].value).removeprefix("/api/v1")
            actor = next((", ".join(ast.literal_eval(n.args[0])) for n in ast.walk(node.args)
                          if isinstance(n, ast.Call) and ast.unparse(n.func) == "require_roles_and_idempotency"),
                         "Public" if url == "/health" else "Active user")
            yield method+" "+url, actor


operations = []
for section, title, modules in [
    ("1.8", "HTTP inventory  /  requests and sourcing", ["requisition","purchasing"]),
    ("1.9", "HTTP inventory  /  operations and support", ["receiving","inventory","master_data","uploads","history","main"]),
]:
    page(section, title, "backend/app/main.py and backend/app/routes/ • Compared with http://localhost:3000/openapi.json • 44 method/path operations across 39 distinct API paths")
    body("Prefix every path with /api/v1. All listed mutations require a UUID Idempotency-Key. “Active user” identifies the authentication dependency. Handler-specific tenant, owner and state checks still apply.")
    groups = [[m] for m in modules] if section == "1.8" else [modules[:2], modules[2:]]
    for names in groups:
        heading("   /   ".join(name+".py" for name in names))
        rows = [row for name in names for row in routes(name)]
        operations.extend(rows)
        table("Method and relative path|Caller", rows, [68,32], 10.2, True)
    if section=="1.9":
        note("Read boundaries vary", "The operational queues generally filter by tenant and optional site. They do not inherit the narrower History predicates. The health endpoint reports the total number of users. Static evidence and generated API documentation are outside this inventory.")
assert len(operations) == 44

page("2.1", "Draft creation and in-place editing", "routes/requisition.py • core/workflow.py • views/Requisition.tsx, PurchaseRequestQueue.tsx, PurchaseRequestDetail.tsx • components/NeededByField.tsx")
body("A requestor chooses a site and a material. The catalog returns a row per active material and site with the available quantity and default center. A read-only badge replaces the manual center picker. Non-standard descriptions use the first site center by code.")
code("""# Standard line assignment in MATERIAL_DEFAULT_CENTER
candidates = cost_center_materials for material joined to site centers
rank mapped QA first if requires_food_safety and code ends in '-QA'
break ties by code, then cost_center_id
reject absent mapping, inactive item or non-standard catalog item
set line.cost_center_id = best match
on create use first line for header, on edit retain header if still used""")
table("Action|Checks and writes|State and evidence", [
    "Create|Check date, purpose, materials, quantities, duplicate IDs, center and stock. Initialize uncovered quantity to requested quantity.|Insert PR and lines. Set v1 and record NONE → DRAFT. A new ordinary PR reference uses five leading UUID integer digits.",
    "Open|Click a row to fetch its detail with an abort signal. Selection checkboxes and delete controls stop propagation.|Click again to collapse. The detail can prompt before discarding changes. The token represents the fetched record.",
    "Save|Lock the same owner’s PR and compare edit_token. Reject stale or superseded revisions. Preserve retained IDs, add new lines and remove only unlinked ones.|DRAFT stays DRAFT. RETURNED stays RETURNED and increments version. Audit REVISION_EDITED for a returned save.",
    "Cancel|Discard the local editable copy.|No PUT and no audit write. The fetched detail remains current.",
], [15,47,38])
heading("Calendar date versus action time")
body("NeededByField uses a date input with a Manila minimum and a YYYY-MM-DD value. Read-only views show DD/MM/YYYY. The backend converts aware ISO inputs to UTC+8 and rejects a past date on create or edit. The submit handler does not repeat the date comparison.")
note("Line detail", "Item / Spec includes identification and the center badge. Type, Quantity, UoM and Compliance Doc complete the five columns. Editing adds Remove. The API still queries prices, but the pane omits pricing and totals. Uncovered quantity becomes max(0, new quantity − previously covered quantity).")

page("2.2", "ODM routing and returned revisions", "routes/requisition.py • PR_STATUS_SQL, submit_pr, decide_purchase_request, convert_to_issue • views/PurchaseRequestDetail.tsx")
body("A purchase request (PR) keeps its ID and number through the return loop. The saved decision reason and event trail explain the return. A subsequent save increments the revision. The API also allows resubmission without proof of an intervening edit.")
table("From|Decision and actor|Result visible in the workflow", [
    "DRAFT|Owner submits a standard PR.|PENDING_ODM. ODM can approve, return or reject.",
    "DRAFT|Owner flags urgency and supplies ≥15 trimmed characters.|PENDING_PURCHASING. PROCUREMENT_SPEC reviews directly.",
    "Either review|Reviewer must differ from owner. Return or rejection requires ≥10 trimmed characters.|APPROVED sets approved_at. RETURNED allows editing. REJECTED remains an audit record.",
    "RETURNED|Owner edits in place. Covered quantities can be saved.|RETURNED → RETURNED, v + 1. Prior decisions remain in History.",
    "RETURNED|Owner confirms and chooses Resubmit to ODM.|PENDING_ODM even when urgent. Clear ODM reason, stamp submitted_at and log RESUBMITTED_TO_ODM.",
    "DRAFT or RETURNED|Owner converts the full stocked request.|CONVERTED_TO_ISSUE. Return saved quantities and center for a separate reservation.",
], [23,36,41])
code("""lock PR, check owner and current revision, re-read saved lines
reject repeated materials or unavailable site assignments
lock existing balances by material and compare physical − reserved
if any standard line is covered: HTTP 409 STOCK_AVAILABLE_REDIRECT
if required evidence missing: HTTP 422 MISSING_COMPLIANCE_DOC
if open coverage and no additional-need confirmation: HTTP 409
write pending status and submitted_at = NOW(), audit route, commit""")
note("The urgent state is derived", "Both pending routes store PENDING_ODM in pr_status. The read projection requires the urgency flag, a DRAFT → PENDING_PURCHASING event and no RETURNED → PENDING_ODM event to display Purchasing review. A raw database report that ignores events can assign the wrong reviewer.", True)
body("For 12 available bundles, 20 still needs review. Reducing a returned line to 12 blocks resubmission. Conversion requires every line to be fully covered and standard. For mixed demand, separate the stocked and outstanding items before proceeding.")

page("2.3", "RFQ award and purchase order dispatch", "routes/purchasing.py • routes/master_data.py • views/Purchasing.tsx • database/001_init_schema.sql")
body("An approved PR can have one request for quotation (RFQ). The specialist sets a bid deadline. The UI compares price and lead time, but a human selects the quote. A single quotation supplies the unit price and currency for the resulting purchase order (PO).")
table("Object and input|Authorized change|Persisted outcome", [
    "APPROVED PR|Procurement creates RFQ. Reject an existing RFQ.|OPEN with digital number and deadline. The PR stays APPROVED.",
    "OPEN / EVALUATION|Procurement logs one quote per active approved supplier. Check all standard materials.|QUOTATION → LOGGED with submitted_at. Quote entry does not advance RFQ status.",
    "OPEN / EVALUATION|Strategic Lead approves a waiver once with nonblank reason and HTTP(S) document.|RFQ status unchanged. Record exception evidence. A waiver relaxes both count and material checks.",
    "OPEN / EVALUATION|Procurement chooses a quote belonging to this RFQ with rationale ≥20 characters.|RFQ → AWARDED and PO → DRAFT in one transaction. Audit both records.",
    "DRAFT / RETURNED PO|Procurement submits for lead review.|PENDING_APPROVAL with server submission time.",
    "PENDING_APPROVAL|Strategic Lead other than creator approves, returns or rejects.|DISPATCHED on approval. RETURNED or REJECTED requires a reason ≥10 characters.",
], [24,38,38])
code("""lock RFQ and validate selected supplier and scope
require count(distinct suppliers) ≥ 3 or a documented approved waiver
default lines = every positive uncovered PR line unless supplied
check unique line IDs, per-line cap and sum(ordered) ≤ quoted_qty
total = sum(ordered) × winning unit price
mark one winner, create PO and PO lines, record related audit events""")
note("Dispatch is part of approval", "Approval writes approved_at and dispatched_at together. ETA is CURRENT_DATE plus quoted lead days. FastAPI creates a pending inspection for an active GR creator or falls back to the actor. There is no separate dispatch endpoint.")
body("EVALUATION and CANCELLED are declared RFQ labels. The reviewed handlers do not transition into them. The PO decision also skips the declared APPROVED state. No deadline enforcement or PO line amendment route was found.")

page("2.4", "Inspection and digital goods receipt", "routes/receiving.py • post_receipt • routes/purchasing.py • pending_receipt • views/Receiving.tsx • components/ComplianceUpload.tsx")
body("Dispatch starts an inspection. GR_CREATOR records the actual accepted and rejected quantities against purchase order lines. The receiving view removes untouched zero rows, validates the active lines and asks for confirmation before posting.")
code("""lock linked PO and pending inspection within the tenant
require PO in {DISPATCHED, PARTIALLY_RECEIVED}
for each distinct linked line with accepted + rejected > 0:
    cap = ordered_qty × (1 + tolerance_pct / 100)
    if accepted > 0: require received_qty + accepted ≤ cap
    if rejected > 0: require reason and evidence URL
    if accepted > 0: check COA and minimum shelf life when applicable
lock affected balances in material order and validate numeric headroom""")
table("Outcome|Goods receipt (GR)|Order and inventory effects", [
    "Only rejects|PENDING_INSPECTION → REJECTED_DELIVERY. The pending reference remains.|No increase to accepted stock. Keep PO status. Create a replacement inspection if one is needed.",
    "Some accepted|GR_POSTED receives a generated GR-YYYY-XXXXX number. Save the inspection actor and received_at.|Update received_qty. If any PO line is short, set PARTIALLY_RECEIVED and ensure another pending GR.",
    "All ordered quantities reached|GR_POSTED with accepted and any rejected details retained.|FULLY_RECEIVED when every line has reached its order quantity. No further pending inspection is created.",
    "Accepted catalog stock|Link the GR line to a new batch in both directions. Supply a generated lot when the operator leaves it blank.|Increase physical stock by accepted quantity only. An accepted non-catalog line cannot create a material balance.",
], [23,36,41])
heading("Worked acceptance boundary")
body("A seeded order for 30 pails has 5% tolerance. With 20 already received, another 11.500 fits exactly. A receipt of 11.501 exceeds the limit. For the sanitizer, an accepted line also needs a certificate of analysis (COA) and expiry at least 60 days after the database date.")
note("Traceability", "The same transaction records GR posting, a changed PO status and any follow-on inspection as separate events. An evidence URL is required for rejected quantities, but the URL alone does not verify what the photograph depicts.")

page("2.5", "Three-way matching and payment", "routes/receiving.py • invoice_candidates, log_invoice, pay_invoice • views/Receiving.tsx • validation/workflowSchemas.ts")
body("DCT selects a posted receipt. The linked PO supplies the agreed price and currency. The GR supplies the accepted quantity. The supplier invoice supplies the billed quantity, amount and currency. Matching occurs at receipt level, using an aggregate amount.")
code("""require GR_POSTED and supplier + PO matching the selected GR
reject an existing (supplier_id, supplier_invoice_no)
accepted = sum(gr_line.accepted_qty)
expected = round(sum(gr_line.accepted_qty × po_line.unit_price), 2)
differences = [billed_qty ≠ accepted, abs(billed − expected) > 0.05,
               currency ≠ PO currency, prior MATCHED or PAID for GR]
status = VARIANCE_DISPUTED if any(differences) else MATCHED
insert invoice and audit with variance reasons, then commit""")
table("Actor / state|Action|Outcome", [
    "DCT / new|Submit a unique reference, positive quantity and amount with matching links.|MATCHED when all checks pass. The model defaults to LOGGED but the handler directly writes its decision.",
    "DCT / variance|Any comparison fails, including an already matched receipt under another invoice number.|VARIANCE_DISPUTED persists with reasons. This is a recorded invoice, distinct from a rejected invalid request.",
    "FINANCE / matched|Supply a nonblank payment reference and confirm payment.|PAID with Finance actor and server payment date. Audit records the event time and payment reference.",
    "FINANCE / other|Attempt payment for a disputed or paid invoice.|409 INVOICE_NOT_MATCHED. No second payment is written.",
], [24,36,40])
heading("Amount tolerance is absolute")
body("For 30 accepted pails at PHP 3,200.00, the expected total is PHP 96,000.00. A bill for PHP 96,000.05 is within the configured tolerance. PHP 96,000.06 disputes. A different quantity still disputes even when the amount matches.")
note("Exception handling remains open", "No variance-resolution, hold-release or payment reversal endpoint was found. ON_HOLD is an enum value. The PO can reach FULLY_RECEIVED, but the payment handler does not close it. Define adjustment and credit-note procedures before Finance acceptance.",True)


page("2.6", "Reservation, picking and the MIS", "routes/inventory.py • resolve_issue_cost_center, eligible_batches, create_issue, confirm_issue, acknowledge_issue, create_dispute • views/Inventory.tsx")
body("REQUESTOR reserves for self. STOCKROOM may select an active tenant requestor. If unspecified there must be exactly one eligible requestor. The issue form previews centers by line, but the MIS stores one header center, normally the first material’s mapping or the first site center by code.")
code("""aggregate quantities by material and lock balances in ID order
for each material:
    free = max(0, physical_qty − reserved_qty)
    lots = positive balance lots with null expiry or expiry > CURRENT_DATE
    subtract other READY_TO_PICK allocations from each lot
    FIFO: sort by received_at and batch_id
    FEFO: stable sort by earliest expiry, undated lots last
    if min(free, sum(positive lot capacity)) < demand: collect shortfall
    else split demand across ordered lots until zero remains
if any shortfall: reject entire reservation with 409 INSUFFICIENT_STOCK
else reserve balances, create MIS and allocation lines, write audit""")
table("From|Gate|To and effect", [
    "New|Optional supplied center must belong to the site. For a linked PR, lock and match site, owner, center, status and exact grouped quantities.|READY_TO_PICK. Increase reserved only. Return MIS number and center code/name. Reject a second MIS for the same PR.",
    "READY_TO_PICK|Stockroom validates each changed line and batch, available balance and lot capacity excluding this reservation. Override reason ≥10 characters.|ISSUED_PENDING_ACK. Decrement lot remaining, physical and reserved. Stamp issued_at. Return low-stock items at or below reorder point.",
    "Issued or disputed|Owner reports SHORTAGE or DAMAGE on an issued line. Positive discrepancy cannot exceed issued quantity. Evidence URL required.|OPEN dispute and DISPUTED issue. Do not blindly change physical stock. A second non-closed dispute on the same line is blocked.",
    "Issued or disputed|Owner acknowledges only when every dispute is CLOSED.|ACKNOWLEDGED with acknowledged_at. An unresolved dispute yields 409 OPEN_DISPUTE.",
], [23,40,37],9.9)
note("The single-shortfall rule is incomplete", "The schema has supplemental_issued and quarantined flags. No handler resolves or closes a dispute, issues one supplemental ticket or moves damaged units to quarantine. The duplicate open-dispute check is a different control. REQUESTED and SHORT_QUEUED are not written on reservation.",True)

page("2.7", "Physical counts and reorder calculation", "routes/inventory.py • replenishment_inputs, calculate_replenishment, decide_replenishment • database/seed.sql §§4–5")
body("Stockroom submits an observed quantity for an active item and site. FastAPI compares it with physical stock under a balance lock. A missing balance counts as zero. The count gate precedes any reorder calculation.")
code("""if verified_physical_qty ≠ system_recorded_qty:
    store VARIANCE_BLOCKED and audit, commit, then return HTTP 409
usage = sum(issued_qty in the last 90 days through NOW())
daily = usage / 90
lead = supplied days or rounded historical average quoted lead
net = physical_qty − reserved_qty
open = remaining PR need + outstanding open PO quantities
suggested = max(0, ceil(daily × lead + safety_stock − net − open))
persist calculation snapshot and PENDING_LEAD, update last_counted_at""")
table("Input|Exact inclusion rule", [
    "Outbound usage|ISSUED_PENDING_ACK, ACKNOWLEDGED and DISPUTED issues at this site for this material. Use issued_at, excluding future issues.",
    "Open PRs|DRAFT, PENDING_ODM and APPROVED. For each line subtract quantities already ordered on non-rejected POs from uncovered or requested demand, floored at zero.",
    "Open POs|Sum positive ordered less received for DRAFT, RETURNED, PENDING_APPROVAL, APPROVED, DISPATCHED and PARTIALLY_RECEIVED orders.",
    "Lead time|Prefer explicit nonnegative integer days. Otherwise use quote lead times on dispatched, partially or fully received and closed orders. Missing estimate and history yields 422.",
], [24,76])
heading("Reproducible carton example")
body("At seed time, 150 + 120 bundles were issued within 90 days. That is 3/day. Assuming 5 lead days, 15 safety stock, 12 net available and zero coverage, the result is ceil(3 × 5 + 15 − 12) = 18 bundles. The example uses an explicit lead time.")
note("Decision and handoff", "Only PENDING_LEAD accepts a decision. STOCKROOM can return or reject with a reason, or approve a positive final or suggested quantity. Approval writes PR_CREATED and a linked DRAFT PR due after the lead time. Both calculation and decision use STOCKROOM. A separate lead identity is not enforced.")
body("The calculation snapshot is serialized into the reason field. A blocked count is durable despite the HTTP 409. Recount and calculate again after reconciliation. No variance-adjustment endpoint was found.")

page("2.8", "Who can see each audit event", "routes/history.py • ROLE_SCOPE, HISTORY_SOURCE, list_history • routes/master_data.py • views/History.tsx • utils/formatters.ts")
body("GET /api/v1/history resolves the active user on the server. Eight non-admin roles require the resolved tenant and a role predicate. Unknown roles default to false. The ninth role, ADMIN, has global scope across users and tenants.")
table("Role|Visible events in addition to own actions", [
    "REQUESTOR|Owned PR and stock-issue activity, including linked disputes. Additional predicates exclude other owners’ PRs and issues even when the viewer is the actor.",
    "ODM|PR events, including PRs outside the ODM pending queue.",
    "PROCUREMENT_SPEC|RFQ, PO and events for PRs whose current database status is APPROVED.",
    "STRATEGIC_LEAD|Same Purchasing scope. QUOTATION is distinct from RFQ, so another user’s quotation event is not automatically included.",
    "GR_CREATOR|PO and GR activity.",
    "DCT|PO, GR and INVOICE activity.",
    "FINANCE|PO, GR and INVOICE activity.",
    "STOCKROOM|GR, ISSUE, DISPUTE and REPLENISHMENT activity.",
    "ADMIN|All events. May filter by actor UUID and role. Only this response exposes actor_email.",
], [28,72],10.1)
code("""join actor and related documents, resolve deleted PR via deletion event
normalize MIS → ISSUE and ISSUE_DISPUTE → DISPUTE
apply server scope before count and page selection
filter reference, reason or center code, entity and department
apply inclusive Asia/Manila From and To dates, reject reversed range
order by created_at descending then event_id descending""")
body("User and role parameters are ignored for non-admins. The History component requests /master-data/users?audit_scope=true only for ADMIN. Document references fall back to entity UUIDs. The view includes transition pills, actor, role, notes and validated evidence links.")
note("Time and availability", "History converts database timestamps using the session zone. formatAuditTimestamp displays Manila time as DD/MM/YYYY hh:mm AM/PM, for example 13/12/2026 02:15 PM. The API responded in the review. The separate History view is absent from the current App.tsx section list.",True)

page("2.9", "AJAX queues and navigation", "hooks/useAsyncWorkspaceTable.ts • hooks/workspaceLocation.ts • components/WorkspacePaginationBar.tsx • types/workspaceTables.ts • backend/app/core/pagination.py • App.tsx")
body("Site stock balances shows lots, expiry, physical, reserved and quarantine counts. Stock issue & MIS combines reservation and the issue queue. Replenishment drafts contains count verification and review. The tablist changes the active panel in place.")
table("URL and request state|Contract", [
    "tab=inventory|subtab=balances is the default. issues and replenishments select the other panels. The active table uses plain URL keys. Inactive settings use table-prefixed keys.",
    "page and page_size|Start at 1 and 10. History defaults to 15. The API accepts sizes 5–100 and the bar offers 10, 25, 50 plus the current or default size.",
    "search and status|Trim text, debounce 300 ms and reset the page. ILIKE escapes literal !, % and _. ALL skips the status test. Other values compare as exact text.",
    "site_id and sort|Scope the queue by tenant and optional site UUID. Map sort_by through the router’s allowlist. sort_dir accepts asc or desc. Use a stable key for ties.",
    "History|Fixed chronological order with search, entity_type, department_filter, date_from, date_to and admin filters. The component supplies no site filter.",
], [29,71])
code("""pushState(nondefault query) → dispatch workspace location event
on popstate: clear pending search and read restored URL
abort previous fetch, retain rows and show Updating...
count = SELECT COUNT(*) with the same bound predicates as the slice
pages = ceil(count / page_size), current = min(page, max(1, pages))
fetch ordered LIMIT page_size OFFSET (current − 1) × page_size
accept only current controller + non-aborted signal + matching path""")
body("The JSON envelope contains items and pagination with total_count, total_pages, current_page, page_size, has_next and has_prev. Empty results report zero pages, with the bar displaying Page 1 of 1 and Clear filters. Previous and Next are disabled while fetching.")
note("Cross-tab integration gap", "App.tsx stores the issue prefill and calls navigateDepartment('inventory'), which selects balances. The mounted issue form can hold prefilled data while hidden. Route the handoff through navigateInventoryTab('issues', siteId) and test both direct stock requests and converted PRs.",True)

page("3.1", "Input contracts and duplicate recovery", "frontend/src/validation/workflowSchemas.ts, validation/neededBy.ts • views/Requisition.tsx, PurchaseRequestDetail.tsx • routes/requisition.py • core/workflow.py")
body("The form keeps transient strings while the requestor types. Zod validates the payload and attaches errors to field paths. Pydantic validates transport types. The handler then checks ownership, workflow state and current database facts.")
table("Input|React and Zod|FastAPI and database", [
    "Dates and text|ISO date, Manila today or later. Trimmed purpose ≥10. At least one line.|Create checks raw length, edit checks trimmed purpose. Aware input converts to site date. Submit reuses the saved date.",
    "Quantity|Digits with up to three fractional places, maximum 999999999.999. Positive for requests and issues, zero allowed on count and receipt fields.|Decimal with 12 total digits and 3 decimals. A receipt line must have at least one positive side. Numeric bounds are checked before stock updates.",
    "Standard item|Require UUID, resolved active catalog material, assigned center and UoM. Reject repeated materials.|Recheck material IDs on creation, edit and submission. Reject DUPLICATE_REQUEST_ITEM with 422. Retained line identities are fixed.",
    "Non-standard|Trimmed specification ≥20 characters and a unit of measure. The catalog picker becomes a specification field.|Reject a catalog ID on a non-standard creation. New non-standard edit lines need a unit. Stock comparison skips these lines.",
    "Urgency and decisions|Urgency requires ≥15 trimmed characters. Decision is APPROVE, RETURN or REJECT. Non-approvals need ≥10 characters.|Validate urgency when set and enforce reasons on decisions. A returned submission uses the saved urgency data and routes back to ODM.",
], [22,37,41],10)
heading("Prevent misleading secondary errors")
code("""if chosen material already belongs to another STANDARD row:
    set native select.value and controlled material_id to empty
    clear UoM, safety flag, document and quantityTouched
    remember duplicateWarning(materialId, targetRowIndex)
    show Select material and Adjust existing quantity
else resolve catalog values and clear warning
show quantity error only with item/spec and (touched or attempted)""")
note("Recovery preserves the original line", "The shortcut confirms the target still holds that material before focusing its quantity input. Removal adjusts warning indexes. The safety upload requires a resolved material with requires_food_safety. A reset row cannot inherit the duplicate’s upload control.")

page("3.2", "Stock, coverage and assignment checks", "routes/requisition.py • available_stock, stock_redirect, open_coverage, assign_cost_centers • routes/master_data.py • views/Requisition.tsx • views/PurchaseRequestDetail.tsx")
body("Stock sufficiency, duplicate coverage and a repeated form line are three separate conditions. The API applies the stock check before the coverage confirmation. Confirmation never overrides available stock or makes a repeated material valid.")
table("Condition|UI behavior|Server authority", [
    "Any covered line on create|Highlight Request stock instead for the first covered line. Mute and disable Create draft PR with pointer-events-none. The form handler also returns early.|Use physical minus reserved at the site for each standard line. Missing stock counts as zero. If available ≥ requested, roll back and return 409 STOCK_AVAILABLE_REDIRECT.",
    "DRAFT edit|Validate local fields before PUT. A stale catalog can differ from server balances.|A covered line still blocks saving. The API client invalidates affected data after a stock conflict.",
    "RETURNED edit|Saving a reduced quantity is permitted. While editing, submission stays disabled. Reconfirm accuracy against the saved edit token.|The PUT skips the sufficient-stock gate. On POST submit, lock and recheck balances. Any covered standard line prevents review.",
    "All lines covered|Mute Resubmit to ODM. Offer Proceed to Stock Issue after saving. A mixed request shows split guidance.|Only wholly covered standard PRs convert. The later allocation still checks lots. A converted PR without an MIS may resume.",
    "Other open demand|Show references and require confirmation of an additional operational need.|Without confirm_additional_need return 409 DUPLICATE_COVERAGE_DETECTED. Compare other same-site pending/approved PRs, unreceived open PO lines and positive draft/pending replenishments.",
], [22,36,42],10)
heading("Material assignment examples from the seed")
table("Site and cost center|Assigned material codes|Operational meaning", [
    "CEB-MAIN / CC-CEB-QA|MAT-FOOD-001, MAT-CHEM-002|QA and Food Safety. Both require PR evidence and GR certificates.",
    "CEB-MAIN / CC-CEB-PROD|MAT-PKG-003, MAT-MRO-004|Production Line A. Cartons and gaskets use FIFO.",
    "MND-COLD / CC-MND-WH|MAT-PKG-003, MAT-MRO-004|Warehouse operations. No seeded Mandaue balance rows.",
], [34,31,35],9.9)
body("The catalog supplies allowed_cost_center_ids and optional site and center filters. The new PR view lists active standard items. A missing default assignment blocks the form and yields 422 MATERIAL_NOT_ALLOWED_FOR_COST_CENTER at the API. The MIS resolver permits site fallback.")

page("3.3", "Purchasing, inventory and evidence rules", "views/Purchasing.tsx, Receiving.tsx, Inventory.tsx • components/ComplianceUpload.tsx • routes/purchasing.py, receiving.py, inventory.py, uploads.py")
table("Control|Client-side gate|API check and exception", [
    "RFQ and supplier|Select an approved candidate and deadline. Verify the supplier carries all standard lines. Exclude vendors already quoted.|Validate UUIDs and datetime. Only one RFQ per PR. Verify active approved supplier at quote and award. Missing coverage returns 422 SUPPLIER_MATERIAL_MISMATCH unless waived.",
    "Quote and waiver|Positive price to four decimals and positive quantity. Three uppercase currency letters. Lead days are whole and nonnegative. Waiver needs reason and document.|Unit price NUMERIC(14,4). Lead days ≤2147483647. A provided warranty cannot be blank. Quote documents are optional HTTP(S). Approval requires STRATEGIC_LEAD.",
    "Award and PO|Require eligible quote, ≥20-character rationale and three distinct vendors or documented waiver. UI submits winning quote and rationale.|Check selected quote belongs to RFQ, positive unique lines, quantity caps, nonnegative tolerance (5,2) and total less than 999999999999.995. Reject ETA date overflow.",
    "Receipt|Require a nonzero active line. Check rejects, COA, expiry and tolerance. Stop while uploading or submitting.|Nonnegative accepted and rejected quantities. Link each PO line only once. Nonblank lot/bin when supplied. Use database date for shelf life. A browser-local calendar can differ.",
    "Invoice and payment|Require invoice number, billed quantity, amount to two decimals and currency. Finance confirms a nonblank reference.|Validate NUMERIC(14,2), enforce supplier invoice uniqueness, GR linkage and matching. The payment date comes from Manila server time.",
    "Inventory|Require material and positive issue quantity. Overrides need an explanation. Disputes need line, type, quantity and evidence.|Validate allocated line IDs, available lots, ownership and per-line discrepancy. Reject duplicate open disputes. Verified count can be zero. Lead days are optional if historical data exists.",
    "Replenishment|Lead approval form requests a requestor and a center. Food safety URL is required by the UI when flagged.|The backend accepts optional assignment, center and URL. It checks center/site membership. Submission of the resulting PR rechecks its mapping and safety evidence.",
], [19,37,44],9.9)
note("Compliance upload boundary", "REQUESTOR and GR_CREATOR can send one PDF, PNG, JPG or JPEG of at most 10 MiB. The server checks extension and file signature, sanitizes the stem, prefixes a UUID and writes under backend/uploads/compliance/. A failed commit removes the new file. Success returns url and filename. A fallback URL bypasses content inspection.", True)
body("The new PR UI requires applicable documents. Draft creation accepts an optional string, edit checks HTTP(S) when provided and submission checks presence. Document ownership and authenticity need independent verification.")

page("3.4", "Deletion, replay and audit integrity", "views/PurchaseRequestQueue.tsx • hooks/useWorkflowGuard.ts • api/client.ts • backend/app/core/guard.py, workflow.py • routes/requisition.py")
body("Only the owning REQUESTOR can delete a DRAFT. The same eligibility predicate controls the trash icon, row checkbox, selection count and Select All on the current page. Without an eligible draft, the header checkbox is disabled. The modal lists target references before confirmation.")
code("""# DELETE /purchase-requests/{pr_id} or POST /purchase-requests/bulk-delete
normalize 1–100 unique IDs for bulk, lock scoped rows in sorted order
fail if missing or if any request has a different owner
if any status ≠ DRAFT: rollback, HTTP 409 ONLY_DRAFT_DELETABLE
reject revision children, RFQ, PO, MIS or linked line dependencies
delete lines and headers and audit each PR as DRAFT → DELETED
commit once or roll back the entire batch on integrity conflict""")
note("Preservation policy", "“Only Draft purchase requests can be deleted. Rejected requests are retained for audit history.” RETURNED, REJECTED, PENDING_ODM, derived Purchasing review, APPROVED, CONVERTED_TO_ISSUE and LINKED_DUPLICATE are excluded. DELETE /purchase-requests/bulk remains a compatible alias.")
heading("Mutation controls operate at different layers")
table("Layer|Behavior under retry or conflict", [
    "React|useWorkflowGuard checks role, status, owner, different actor and optional version. useAction blocks a pending double click and reuses a UUID for the same unresolved method, path and body.",
    "FastAPI dependency|get_current_user returns 401 for missing or inactive identity. Disallowed roles receive 403. Missing or invalid keys produce 400. The guard is a route dependency, separate from CORS middleware.",
    "PostgreSQL|Acquire a transaction advisory lock on the key. An existing event yields 409 DUPLICATE_SUBMISSION with event details. The unique key prevents reuse. Related events derive separate UUIDs.",
    "Audit and clients|Insert the actor, role, transition, evidence, reason and NOW(). The client reads top-level errors, FastAPI detail or validation arrays. Selected recorded/conflict responses also invalidate cached reads.",
], [25,75],10)
body("The deletion event preserves the PR number in reason_code. History recovers references even when the draft is gone. The routes append events, but no database trigger enforces immutability. These rows describe transitions and do not contain full snapshots of every line revision.")


page("4.1", "Evidence and reproducible QA scenarios", "README.md • database/seed.sql • backend/app/main.py • local /api/v1/health and /openapi.json • frontend/package.json • inspection dated 13 December 2026")
body("The review combined source inspection, read-only PostgreSQL metadata queries, HTTP GETs against the running FastAPI service and a frontend production build. No lifecycle data was changed to prepare the report. The examples below are seed fixtures, not a claim that live quantities have remained unchanged.")
table("Evidence|Observed result|Limit of the check", [
    "Database|23 application tables and 12 enum types. Six cost-center pairs and four supplier pairs. Session time zone UTC.|Schema inspection did not apply DDL or replay the seed.",
    "FastAPI|Health reported a connection and nine users. OpenAPI listed 44 method/path operations on 39 paths.|The running process was queried. A fresh startup and every write path were not exercised.",
    "HTTP reads|All eight operating queues, Purchasing review and History returned HTTP 200 with items and pagination. Four master-data lists returned items.|Used the development Requestor header. Response shape alone cannot prove cross-role isolation.",
    "Frontend|npm run build passed. TypeScript ran with --noEmit and Vite completed a production bundle.|A build cannot detect a missing navigation entry, inaccessible tab or unfinished exception path.",
], [21,42,37])
heading("Seed scenarios for a disposable QA database")
table("Fixture|Test to repeat at acceptance", [
    "CEB-MAIN stock|Ascorbic acid has 15 and 25 drums in two lots. Verify earlier expiry first. Gaskets have 250 PCS. Compare requests of 10 and 300. Cartons have 12 bundles against 20 requested.",
    "MIS-2026-00101 / 00102|Two acknowledged carton issues, 150 and 120 bundles, dated 45 and 15 days before seed time. Verify the rolling window as old rows age out.",
    "PR-2026-00501 → RFQ-2026-00301|Approved sanitizer request, three fixture bids and a selected PHP 3,200 quote. Only SUP-CEB-02 is mapped for sanitizer. The other two fixture bids would need an exception in the live route.",
    "PO-2026-00701 → GR-2026-DRAFT-001|Dispatched order for PHP 96,000 and a pending inspection. Test COA, shelf life and partial acceptance. The seed inserts three sample audit events, not a complete lifecycle.",
], [35,65],10.1)
note("Fixture limitation", "Seed inserts use ON CONFLICT DO NOTHING. Re-running them does not refresh dates or repair existing rows. The sample safety URL points into /docs, while the API mounts static evidence only under /uploads.", True)

page("4.2", "What still blocks release", "README.md compared with database/, api/, docs/, backend/app/ and frontend/src/ • App.tsx and workspaceLocation.ts • public schema inspection")
body("The core document chain, amount and quantity checks, live stock reads, route guards, paginated queues and audit queries are present. The following findings separate observed gaps from proposed fixes. Priorities reflect operational impact.")
table("Priority and area|Observed gap|Required evidence of closure", [
    "P0  Identity and privacy|Development email selects the actor. RLS is disabled. The role-filtered History endpoint does not protect other GETs or public file URLs.|Reject spoofed identities. Demonstrate cross-tenant denial, scoped document reads, private evidence and explicit admin access.",
    "P0  Schema parity|The connected schema lacks both PO action timestamps. Startup can mutate schema and change the PR date type.|Apply reviewed migrations in staging. Verify cold start, draft date semantics, PO submit, approval and dispatch against the resulting schema.",
    "P1  Navigation|History.tsx exists and workspaceLocation accepts history. App.tsx mounts only four sections. A direct History URL can leave current undefined. Issue handoff opens balances.|Mount History safely. Test direct URLs, all nine roles, back/forward, prefilled conversion and the issue form’s initial focus.",
    "P1  Exceptions|No dispute closure or single supplemental issue action. No invoice correction or returned PO line editor. Stockroom can decide its own replenishment.|Approve exception policy and duties. Add guarded, audited transitions with retry and concurrency tests.",
    "P1  Quantity and price|Summary stock can include expired lots. Quarantine is displayed but not subtracted in the PR calculation. A single quote price applies across all lines.|Agree a usable-stock definition and mixed-unit quote policy. Test conversion followed by failed reservation and define recovery.",
    "P1  Audit quality|Audit is append-only by application convention. Timestamp columns lack zones. The formatter assumes Manila for naive values while the database session uses UTC.|Restrict changes to events. Normalize instants, verify date boundaries and test whether line-level revision history is required.",
    "P2  Operations|No overdue ETA or queue notification worker, SAP transport or automated end-to-end CI suite was located.|Add observable jobs, retries, business ownership and CI gates. Keep SAP disabled until approved.",
], [23,38,39],9.9)
note("Documentation drift", "The referenced database/schema.dbml, api/sai-system-openapi.yaml and two HTML diagrams were absent. Use the checked-in DDL and generated OpenAPI until these artifacts are restored. The README’s duplicate revision and supplemental-ticket descriptions need reconciliation.", True)

page("4.3", "Roadmap and acceptance criteria", "Proposed engineering sequence based on the findings in §§1.6–1.7 and 4.1–4.2 • P0 precedes wider access • P1 precedes operational acceptance")
body("Keep the standalone workflow available for controlled demonstrations with isolated data. Make the next release decision against documented test results, with named operational owners for the remaining exceptions.")
table("Sequence and owner|Deliverable|Exit condition", [
    "01  Platform and DBA|Create an isolated Supabase staging project, version schema changes and separate migration credentials. Set backup, TLS and connection budgets.|A clean install and upgrade produce the same tables, keys, mappings, date types and timestamp fields. Restore a backup and repeat the smoke tests.",
    "02  Security and API|Introduce verified sign-in, subject mapping, tenant policies, least-privilege execution, audit retention and private object storage.|Test all roles with a second tenant. Expired links and unauthorized reads fail. Evidence remains accessible to its legitimate reviewers.",
    "03  Product and engineering|Connect History and issue navigation. Complete dispute, variance and resubmission paths. Align stock, quotation and approval policies.|Every blocked record has a defined recovery action. Material and financial changes can be reconciled to events.",
    "04  QA and client leads|Automate pytest database scenarios and Playwright journeys in CI. Include build, schema drift and API contract checks.|A release candidate passes the client’s agreed scenario matrix. Record exceptions, owners and dates before sign-off.",
    "05  Integration owner|After sign-off, specify notifications and the Phase 2 SAP interface. Use durable delivery records, deduplication, retries and reconciliation.|Demonstrate safe replay and failure recovery in a sandbox. Keep DEFERRED_PHASE_2 until the client authorizes cutover.",
], [25,38,37],10)
heading("Minimum client sign-off scenarios")
body("Requestor and ODM should demonstrate ordinary, urgent and returned requests, including the equality stock boundary and a mixed deletion attempt. Purchasing should show three eligible quotes or a documented waiver, then a separate approver and dispatch. Receiving and Finance should reproduce partial delivery, variance and payment denial.")
body("Stockroom should demonstrate two simultaneous reservations against one lot, a documented override, dispute closure, one supplemental issue and a mismatched physical count. Admin should reconcile every transition and Manila timestamp against the originating reference.")
note("Conclusion", "The system already connects purchasing decisions to receipts, stock and financial controls. The immediate release risk is concentrated in identity, schema differences and unresolved exceptions. Close those gaps and verify recovery paths before expanding shared access or starting ERP synchronization.")


if __name__ == "__main__":
    cover()
    contents_page()
    for number, entry in enumerate(pages, 3):
        draw_page(number, *entry)
    c.save()
    print(OUT, OUT.stat().st_size, "bytes")
