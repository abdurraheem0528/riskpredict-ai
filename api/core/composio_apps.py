"""Reading supplier and purchasing data through Composio from accounting tools and Excel.

Each app is browsed in at most two levels (``browse``) and read as a table of text rows
(``read``), which then goes through the same column-mapping step as a Google Sheet:

* QuickBooks and Xero: one company per connection, so the top level is what to read:
  suppliers, bills and purchase orders.
* Zoho Books and Zoho Inventory: an organisation first, then what to read.
* Excel (OneDrive / SharePoint): a workbook first, then one of its worksheets.

Composio's tools are called with arguments fitted to each tool's published input schema
(``composio.fit_args``), so a renamed or optional argument does not break the call; the
rows are the largest list of records in the answer, flattened to ``a.b`` columns.
Airtable keeps its own adapter in ``composio``.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from uuid import UUID

from api.core import composio
from api.core.composio import BrowseItem
from api.core.config import Settings
from api.core.errors import UpstreamNotFound, UpstreamUnavailable

MAX_COLUMNS = 60
PER_PAGE = 200
MAX_PAGES = 50

# Argument names a tool may use for the same thing, most likely first.
ORG = ("organization_id", "organizationId", "org_id", "organisation_id")
PAGE = ("page", "page_number")
PER = ("per_page", "page_size", "limit", "max_results", "maxResults", "pageSize")
START = ("start_position", "startPosition", "offset", "skip")
FILE = ("item_id", "itemId", "file_id", "fileId", "drive_item_id", "workbook_id", "workbookId", "id")
SHEET = ("worksheet_name", "worksheet", "worksheet_id", "worksheetId", "sheet_name", "sheet", "name")
QUERY = ("query", "q", "sql", "search_query", "search")


@dataclass(frozen=True)
class Dataset:
    id: str
    label: str
    tool: str
    # Extra arguments, sent only when the tool's schema has them: (names, value).
    extra: tuple[tuple[tuple[str, ...], Any], ...] = ()
    # Keep only rows where every (column, value) matches, when the column is there.
    keep: tuple[tuple[str, str], ...] = ()


@dataclass(frozen=True)
class App:
    slug: str
    name: str
    subtitle: str
    title: str  # what the first browse level lists
    datasets: tuple[Dataset, ...] = ()
    orgs_tool: str = ""  # lists organisations first (Zoho)
    excel: bool = False
    managed: bool = True  # Composio signs people in with its own app, no setup on our side


def _q(entity: str) -> tuple[tuple[str, ...], Any]:
    return (QUERY, f"SELECT * FROM {entity} MAXRESULTS 1000")


def _zoho(prefix: str, slug: str, name: str) -> App:
    return App(
        slug=slug, name=name, subtitle="Suppliers, bills, orders", title="Organisations",
        orgs_tool=f"{prefix}_LIST_ORGANIZATIONS",
        datasets=(
            Dataset("vendors", "Suppliers", f"{prefix}_LIST_CONTACTS", extra=((("contact_type",), "vendor"),),
                    keep=(("contact_type", "vendor"),)),
            Dataset("bills", "Bills", f"{prefix}_LIST_BILLS"),
            Dataset("purchase_orders", "Purchase orders", f"{prefix}_LIST_PURCHASE_ORDERS"),
        ),
    )  # fmt: skip


APPS: dict[str, App] = {
    a.slug: a
    for a in (
        App(
            slug="quickbooks", name="QuickBooks", subtitle="Suppliers, bills, orders", title="What to read",
            datasets=(
                Dataset("vendors", "Suppliers", "QUICKBOOKS_QUERY_VENDORS", extra=(_q("Vendor"),)),
                Dataset("bills", "Bills", "QUICKBOOKS_QUERY_BILLS", extra=(_q("Bill"),)),
                Dataset("purchase_orders", "Purchase orders", "QUICKBOOKS_QUERY_ENTITIES",
                        extra=(_q("PurchaseOrder"), (("entity", "entity_name", "entity_type"), "PurchaseOrder"))),
            ),
        ),
        App(
            slug="xero", name="Xero", subtitle="Suppliers, bills, orders", title="What to read", managed=False,
            datasets=(
                Dataset("vendors", "Suppliers", "XERO_GET_CONTACTS", extra=((("where",), "IsSupplier==true"),),
                        keep=(("IsSupplier", "true"),)),
                Dataset("bills", "Bills", "XERO_LIST_INVOICES", extra=((("where",), 'Type=="ACCPAY"'),),
                        keep=(("Type", "ACCPAY"),)),
                Dataset("purchase_orders", "Purchase orders", "XERO_LIST_PURCHASE_ORDERS"),
            ),
        ),
        _zoho("ZOHO_BOOKS", "zoho_books", "Zoho Books"),
        _zoho("ZOHO_INVENTORY", "zoho_inventory", "Zoho Inventory"),
        App(slug="excel", name="Excel", subtitle="Workbooks on OneDrive", title="Workbooks", excel=True),
    )
}  # fmt: skip


def is_app(app: str) -> bool:
    return app in APPS


# --- answers -> rows ----------------------------------------------------------------------


def record_lists(data: Any, depth: int = 0) -> list[list[dict]]:
    """Every list of records (dicts) in a tool's answer, up to 4 levels down."""
    out: list[list[dict]] = []
    if depth > 4:
        return out
    if isinstance(data, list):
        recs = [x for x in data if isinstance(x, dict)]
        if recs and len(recs) == len(data):
            out.append(recs)
        for x in data[:3]:
            out += record_lists(x, depth + 1) if isinstance(x, dict) else []
    elif isinstance(data, dict):
        for v in data.values():
            if isinstance(v, (list, dict)):
                out += record_lists(v, depth + 1)
    return out


def records(data: Any) -> list[dict]:
    """The largest list of records in the answer (ties go to the first found)."""
    best: list[dict] = []
    for lst in record_lists(data):
        if len(lst) > len(best):
            best = lst
    return best


def _scalar(v: Any) -> str:
    if v is None:
        return ""
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v)


def flatten(rec: dict, prefix: str = "", depth: int = 0) -> dict[str, str]:
    """``{"Vendor": {"Name": "Acme"}, "Tags": ["a", "b"]}`` → ``{"Vendor.Name": "Acme", "Tags": "a, b"}``."""
    out: dict[str, str] = {}
    for k, v in rec.items():
        key = f"{prefix}{k}"
        if isinstance(v, dict):
            if depth < 2:
                out.update(flatten(v, f"{key}.", depth + 1))
            continue
        if isinstance(v, list):
            parts = []
            for x in v:
                if isinstance(x, dict):
                    name = next(
                        (x[n] for n in ("name", "Name", "description", "Description", "item_name") if x.get(n)), None
                    )
                    if name is not None:
                        parts.append(_scalar(name))
                else:
                    parts.append(_scalar(x))
            out[key] = ", ".join(p for p in parts if p)
            continue
        out[key] = _scalar(v)
    return out


ID_KEYS = ("Id", "id", "ContactID", "InvoiceID", "PurchaseOrderID", "contact_id", "bill_id", "purchaseorder_id",
           "vendor_id")  # fmt: skip


def record_id(rec: dict) -> str | None:
    for k in ID_KEYS:
        v = rec.get(k)
        if isinstance(v, (str, int)) and str(v):
            return str(v)
    return None


@dataclass
class Rows:
    header: list[str]
    rows: list[tuple[str | None, dict[str, str]]]  # (record id, values)


def to_rows(recs: list[dict], keep: tuple[tuple[str, str], ...] = ()) -> Rows:
    header: list[str] = []
    out: list[tuple[str | None, dict[str, str]]] = []
    for rec in recs:
        flat = flatten(rec)
        if any(col in flat and flat[col].lower() != want.lower() for col, want in keep):
            continue
        for k in flat:
            if k not in header and len(header) < MAX_COLUMNS:
                header.append(k)
        out.append((record_id(rec), {k: v for k, v in flat.items() if k in header}))
    return Rows(header, out)


# --- calls ---------------------------------------------------------------------------------


@dataclass(frozen=True)
class Ctx:
    settings: Settings
    account: str
    workspace_id: UUID | str

    def call(self, tool: str, wanted: list[tuple[tuple[str, ...], Any, bool]]) -> dict:
        args = composio.fit_args(self.settings, tool, wanted)
        return composio.execute(self.settings, tool, self.account, self.workspace_id, args)


def _paged(ctx: Ctx, tool: str, wanted: list, max_rows: int) -> list[dict]:
    """All records, page by page when the tool takes a page number or a start position."""
    params = composio.tool_params(ctx.settings, tool)
    props = params.properties if params else set()
    by_page = next((p for p in PAGE if p in props), None)
    by_start = next((p for p in START if p in props), None) if not by_page else None
    per = [(PER, PER_PAGE, False)]
    got: list[dict] = []
    seen: set[str] = set()
    for n in range(MAX_PAGES):
        paging: list = []
        if by_page:
            paging = [((by_page,), n + 1, True)]
        elif by_start:
            paging = [((by_start,), len(got) + (1 if by_start.startswith("start") else 0), True)]
        data = ctx.call(tool, [*wanted, *per, *paging])
        page = records(data)
        fresh = [r for r in page if (rid := record_id(r)) is None or rid not in seen]
        seen.update(rid for r in fresh if (rid := record_id(r)))
        got += fresh
        more = _has_more(data)
        if not (by_page or by_start) or not fresh or len(got) >= max_rows:
            break
        if more is False or (more is None and len(page) < PER_PAGE):
            break
    return got[:max_rows]


def _has_more(data: Any) -> bool | None:
    if isinstance(data, dict):
        ctxs = [data.get("page_context"), data.get("pageContext")]
        for c in ctxs:
            if isinstance(c, dict) and "has_more_page" in c:
                return bool(c["has_more_page"])
        for k in ("has_more", "hasMore", "has_more_page"):
            if k in data:
                return bool(data[k])
    return None


# --- browse ---------------------------------------------------------------------------------


def browse(settings: Settings, app: str, account: str, workspace_id: UUID | str,
           parent_id: str | None) -> tuple[str, list[BrowseItem]]:  # fmt: skip
    """(title of this level, items). Items that open a level have ``selectable`` False; a
    selectable item's source is ``external_id`` = the parent's id (or ``"default"`` at the
    top level), ``external_table_id`` = the item's id."""
    spec = APPS[app]
    ctx = Ctx(settings, account, workspace_id)
    if spec.excel:
        if not parent_id:
            return "Workbooks", [BrowseItem(f["id"], f["name"], "workbook", False) for f in excel_workbooks(ctx)]
        return "Worksheets", [BrowseItem(s, s, "sheet", True) for s in excel_sheets(ctx, parent_id)]
    if spec.orgs_tool and not parent_id:
        orgs = records(ctx.call(spec.orgs_tool, []))
        items = []
        for o in orgs:
            oid = next((_scalar(o[k]) for k in ("organization_id", "organizationId", "org_id", "id") if o.get(k)), "")
            if oid:
                items.append(
                    BrowseItem(oid, _scalar(o.get("name") or o.get("organization_name") or oid), "company", False)
                )
        return spec.title, items
    return "What to read", [BrowseItem(d.id, d.label, "table", True) for d in spec.datasets]


def excel_workbooks(ctx: Ctx) -> list[dict[str, str]]:
    out: dict[str, dict[str, str]] = {}
    for tool, wanted in (("EXCEL_LIST_FILES", []), ("EXCEL_SEARCH_FILES", [(QUERY, ".xlsx", True)])):
        try:
            recs = records(ctx.call(tool, wanted))
        except (UpstreamUnavailable, UpstreamNotFound):
            continue
        for r in recs:
            name = _scalar(r.get("name"))
            fid = _scalar(r.get("id"))
            if fid and name.lower().endswith((".xlsx", ".xlsm", ".xls")) and fid not in out:
                out[fid] = {"id": fid, "name": name}
        if out:
            break
    return sorted(out.values(), key=lambda f: f["name"].lower())


def excel_sheets(ctx: Ctx, file_id: str) -> list[str]:
    recs = records(ctx.call("EXCEL_LIST_WORKSHEETS", [(FILE, file_id, True)]))
    recs.sort(key=lambda r: r.get("position") if isinstance(r.get("position"), int) else 0)
    return [n for r in recs if (n := _scalar(r.get("name")))]


def excel_grid(ctx: Ctx, file_id: str, sheet: str) -> list[list[str]]:
    data = ctx.call("EXCEL_GET_WORKSHEET_USED_RANGE", [(FILE, file_id, True), (SHEET, sheet, True)])
    grid = _find_grid(data)
    return [[_scalar(c) for c in row] for row in grid]


def _find_grid(data: Any, depth: int = 0) -> list[list]:
    if depth > 4:
        return []
    if isinstance(data, dict):
        for key in ("values", "text", "formulas"):
            v = data.get(key)
            if isinstance(v, list) and v and all(isinstance(r, list) for r in v):
                return v
        for v in data.values():
            if isinstance(v, (dict, list)) and (g := _find_grid(v, depth + 1)):
                return g
    elif isinstance(data, list):
        for v in data[:3]:
            if isinstance(v, dict) and (g := _find_grid(v, depth + 1)):
                return g
    return []


# --- read -----------------------------------------------------------------------------------


@dataclass
class Read:
    name: str
    url: str | None
    grid: list[list[str]] | None = None  # Excel: cells, read with the source's header row
    rows: Rows | None = None  # accounting tools: records


def read(settings: Settings, app: str, account: str, workspace_id: UUID | str, external_id: str,
         table_id: str, max_rows: int) -> Read:  # fmt: skip
    spec = APPS[app]
    ctx = Ctx(settings, account, workspace_id)
    if spec.excel:
        return Read(name=f"{table_id} ({spec.name})"[:300], url=None, grid=excel_grid(ctx, external_id, table_id))
    ds = next((d for d in spec.datasets if d.id == table_id), None)
    if ds is None:
        raise UpstreamNotFound("that table is not offered for this tool")
    wanted: list = [(names, value, False) for names, value in ds.extra]
    if spec.orgs_tool:
        wanted.append((ORG, external_id, True))
    recs = _paged(ctx, ds.tool, wanted, max_rows)
    return Read(name=f"{ds.label} ({spec.name})", url=None, rows=to_rows(recs, ds.keep))
