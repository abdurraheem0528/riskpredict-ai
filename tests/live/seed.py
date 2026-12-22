"""The invented company the live check talks to (ask.py). TEST DATA ONLY: it empties the database first, and refuses any
that is not on this machine."""
import json
import os
import sys
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import httpx
import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from api.auth import hash_password

R = Path(__file__).resolve().parents[2]
API = os.environ.get("API_URL", "http://127.0.0.1:8000"); PW = "local-demo-password-1"
dsn = os.environ["OWNER_DSN"]
assert psycopg.conninfo.conninfo_to_dict(dsn).get("host") in ("127.0.0.1", "localhost"), "only a database on this machine"
db = psycopg.connect(dsn, autocommit=True, row_factory=dict_row)
db.execute("TRUNCATE biz.workspaces, biz.users, biz.rate_limits, biz.signup_codes CASCADE")
db.execute("TRUNCATE feeds.events, feeds.anomalies, feeds.source_health CASCADE")
ws = uuid.uuid4()
db.execute("INSERT INTO biz.workspaces(id,name) VALUES(%s,'Kestrel Components')", (ws,))
for mail, name, role, portal in (("sana@kestrel.test","Sana Malik","owner","risk_manager"),("bilal@kestrel.test","Bilal Khan","editor","risk_manager"),("omar@kestrel.test","Omar Siddiqui","viewer","executive")):
    u = uuid.uuid4()
    db.execute("INSERT INTO biz.users(id,email,password_hash,display_name) VALUES(%s,%s,%s,%s)", (u, mail, hash_password(PW), name))
    db.execute("INSERT INTO biz.memberships(workspace_id,user_id,role,portal_role) VALUES(%s,%s,%s,%s)", (ws, u, role, portal))
n = 0
for f in ("engine_live_nov27_feeds.json", "engine_sample_feeds.json"):
    d = json.loads((R/"tests/fixtures"/f).read_text())
    for r in d["events"]:
        n += 1; rid = f"{f[:14]}-{r['raw_id']}"
        db.execute("""INSERT INTO feeds.events(source,raw_id,type,title,url,published_at,first_seen_at,countries,ports,severity,lat,lon,attrs)
          VALUES(%s,%s,%s,%s,%s,now()-make_interval(hours=>%s::int),now()-make_interval(hours=>%s::int),%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING""",
          (r["source"], rid, r["type"], r["title"], f"https://news.example.test/{n}" if r["type"]=="news" else None, r["age_h"], r["age_h"], r.get("countries") or [], r.get("ports") or [], r.get("severity"), r.get("lat"), r.get("lon"), Jsonb(r.get("attrs") or {})))
        t = r.get("tag")
        if t:
            ent = {"companies":[{"text":x,"confidence":c} for x,c in t["companies"]],"places":[{"text":x,"confidence":c,"country":None} for x,c in t["places"]],"commodities":[{"text":x,"confidence":c} for x,c in t["commodities"]],"countries":t["countries"],"type_guess":{"type":t["event_type"],"confidence":t.get("confidence")}}
            db.execute("""INSERT INTO feeds.event_tags(source,raw_id,model,model_version,input_md5,entities,event_type,type_confidence,type_source,tagged_at)
              VALUES(%s,%s,'m','v','x',%s,%s,%s,%s,now()) ON CONFLICT DO NOTHING""", (r["source"], rid, Jsonb(ent), t["event_type"], t.get("confidence"), t.get("source","model")))
for s in ("gdelt","usgs","gdacs","portwatch","cisa_kev","frankfurter"):
    db.execute("INSERT INTO feeds.source_health(source,status,last_run_at,last_success_at) VALUES(%s,'ok',now(),now()) ON CONFLICT(source) DO UPDATE SET status='ok',last_run_at=now(),last_success_at=now()", (s,))
c = httpx.Client(base_url=API, timeout=240)
a = c.post("/v1/auth/sign-in", json={"email":"sana@kestrel.test","password":PW}); a.raise_for_status(); a = a.json()
h = {"Authorization":"Bearer "+a["access_token"], "X-Workspace-Id":str(ws)}
s = c.post("/v1/uploads/spreadsheet", params={"file_name":"kestrel-components-suppliers.csv"}, content=(R/"docs/demo/kestrel-components-suppliers.csv").read_bytes(), headers={**h,"Content-Type":"application/octet-stream"}); s.raise_for_status(); s = s.json()
m = c.get(f"/v1/sources/{s['id']}/mapping", headers=h).json()["suggested"]
print("mapping keys", list(m)[:12])
spec = m.get("spec") or m.get("mapping") or m.get("suggestion") or m
r = c.post(f"/v1/sources/{s['id']}/mapping/confirm", headers=h, json=spec); print("confirm", r.status_code, r.text[:300])
k = db.execute("SELECT count(*) n, max(score) m FROM biz.risks").fetchone(); e = db.execute("SELECT kind,count(*) n FROM biz.entities GROUP BY 1").fetchall()
print("risks", k, "entities", e)
for r in db.execute("SELECT title,score,category,status FROM biz.risks ORDER BY score DESC LIMIT 12").fetchall(): print("  ", r["score"], r["category"], r["title"])
db.execute("SET session_replication_role = replica")  # history is append-only; this is a local test database
# Give it a past, so "what changed" has something to compare (LOCAL TEST DATA ONLY).
rows = db.execute("SELECT id, likelihood, impact, engine_version, score FROM biz.risks ORDER BY score DESC").fetchall()
for i, r in enumerate(rows):
    if i in (2, 7, 11): continue  # these three stay new
    days = 12
    db.execute("UPDATE biz.risks SET first_seen_at = now() - make_interval(days => %s) WHERE id = %s", (days, r["id"]))
    db.execute("UPDATE biz.risk_history SET recorded_at = now() - make_interval(hours => 3) WHERE risk_id = %s", (r["id"],))
    factor = {0: 0.72, 1: 1.0, 3: 1.35, 5: 0.6}.get(i, 1.0)
    db.execute("""INSERT INTO biz.risk_history(workspace_id,risk_id,recorded_at,likelihood,impact,status,reason,engine_version)
      VALUES(%s,%s,now()-make_interval(days=>%s),%s,%s,'open','created',%s)""", (ws, r["id"], days, min(1, r["likelihood"]*factor), r["impact"], r["engine_version"]))
print("history rows", db.execute("SELECT count(*) n FROM biz.risk_history").fetchone())
# A little compliance data
reg = db.execute("INSERT INTO biz.compliance_regulations(workspace_id,code,title,jurisdiction,category,status,gap_severity) VALUES(%s,'EU 2023/1115','Deforestation-free products','EU','trade','at_risk','high') RETURNING id", (ws,)).fetchone()["id"]
db.execute("INSERT INTO biz.compliance_regulations(workspace_id,code,title,jurisdiction,category,status) VALUES(%s,'REACH','Chemicals registration','EU','environment','compliant')", (ws,))
db.execute("INSERT INTO biz.compliance_tasks(workspace_id,regulation_id,title,assignee_name,priority,due_date) VALUES(%s,%s,'Collect origin statements','Bilal Khan','high',current_date+9)", (ws, reg))
