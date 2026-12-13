import json, os, urllib.request, urllib.error
BASE = "https://backend.composio.dev/api/v3.1"
KEY = os.environ.get("COMPOSIO_API_KEY", "")
print("key set:", bool(KEY), "len", len(KEY), "kind", "uak_" if KEY.startswith("uak_") else "ak_" if KEY.startswith("ak_") else "other", "trailing space", KEY != KEY.strip())
KEY = KEY.strip()
for base in ["https://backend.composio.dev/api/v3.1", "https://backend.composio.dev/api/v3"]:
    for hdr in ["x-api-key", "x-user-api-key"]:
        req = urllib.request.Request(base + "/toolkits/quickbooks", headers={hdr: KEY})
        try:
            with urllib.request.urlopen(req, timeout=30) as r: print(base[-4:], hdr, r.status)
        except urllib.error.HTTPError as e:
            print(base[-4:], hdr, e.code, e.read()[:200])
SLUGS = """QUICKBOOKS_QUERY_VENDORS QUICKBOOKS_QUERY_BILLS QUICKBOOKS_QUERY_ENTITIES QUICKBOOKS_GET_COMPANY_INFO
XERO_GET_CONTACTS XERO_LIST_INVOICES XERO_LIST_PURCHASE_ORDERS XERO_GET_CONNECTIONS XERO_LIST_CONNECTIONS
ZOHO_BOOKS_LIST_ORGANIZATIONS ZOHO_BOOKS_LIST_CONTACTS ZOHO_BOOKS_LIST_BILLS ZOHO_BOOKS_LIST_PURCHASE_ORDERS
ZOHO_INVENTORY_LIST_ORGANIZATIONS ZOHO_INVENTORY_LIST_CONTACTS ZOHO_INVENTORY_LIST_PURCHASE_ORDERS ZOHO_INVENTORY_LIST_BILLS
EXCEL_SEARCH_FILES EXCEL_LIST_FILES EXCEL_LIST_WORKSHEETS EXCEL_GET_WORKSHEET_USED_RANGE EXCEL_GET_RANGE
AIRTABLE_LIST_BASES""".split()

def get(path):
    req = urllib.request.Request(BASE + path, headers={"x-api-key": KEY})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        return {"_error": e.code}

def short(schema, depth=0):
    out = {}
    for k, v in (schema.get("properties") or {}).items():
        d = (v.get("description") or "").replace("\n", " ")[:160]
        t = v.get("type") or ("anyOf" if "anyOf" in v else "?")
        item = {"type": t, "desc": d}
        if "default" in v: item["default"] = v["default"]
        if "enum" in v: item["enum"] = v["enum"][:12]
        if depth < 1 and v.get("type") == "object" and v.get("properties"):
            item["props"] = short(v, depth + 1)
        out[k] = item
    return out

for s in SLUGS:
    d = get("/tools/" + s)
    print("=" * 20, s)
    if "_error" in d:
        print("HTTP", d["_error"]); continue
    ip = d.get("input_parameters") or {}
    op = d.get("output_parameters") or {}
    print(json.dumps({"required": ip.get("required"), "input": short(ip), "output": short(op)}, indent=1)[:6000])

# Which toolkits Composio offers managed sign-in for, as the API reports it (public catalogue data).
for t in ["quickbooks", "xero", "zoho_books", "zoho_inventory", "excel", "googlesheets", "airtable", "freshbooks", "one_drive"]:
    d = get("/toolkits/" + t)
    if "_error" in d:
        print(t, "HTTP", d["_error"]); continue
    print(t, "managed:", d.get("composio_managed_auth_schemes"), "schemes:", [a.get("mode") for a in d.get("auth_config_details") or []])
