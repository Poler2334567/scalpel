"""Connects an AI to the open Scalpel window over MCP (JSON-RPC lines on stdin and stdout). Works with Codex, Claude Code and any other MCP client.
Scalpel's settings add it with one click, or start it yourself with: python3 mcp.py"""
import base64, json, os, subprocess, sys, time, urllib.error, urllib.parse, urllib.request
from pathlib import Path

BASE = f"http://127.0.0.1:{os.environ.get('SCALPEL_PORT', 47815)}"
NAMES = {"claude-code": "Claude", "claude-ai": "Claude", "codex-mcp-client": "Codex", "codex": "Codex", "cursor-vscode": "Cursor", "gemini-cli-mcp-client": "Gemini"}
agent = "AI"

def call(path, data=None, wait=70):
    body = None if data is None else json.dumps(data).encode()
    try:
        with urllib.request.urlopen(urllib.request.Request(BASE + path, data=body, headers={"X-Agent": agent}), timeout=wait) as a: return a.read()
    except urllib.error.HTTPError as e:
        text = e.read().decode(errors="replace")
        try: text = json.loads(text)["error"]
        except (ValueError, KeyError, TypeError): pass
        raise RuntimeError(text or f"Scalpel answered {e.code}.")
    except OSError: raise RuntimeError("Scalpel is not open. Ask the user to open it, then try again.")
get = lambda path: json.loads(call(path))
q = lambda **k: urllib.parse.urlencode({a: b for a, b in k.items() if b})
text = lambda t: dict(type="text", text=t if isinstance(t, str) else json.dumps(t, indent=1, ensure_ascii=False))
image = lambda data, kind: dict(type="image", data=base64.b64encode(data).decode(), mimeType=kind)

def scalpel_guide(topic=""):
    exe = get("/settings")["sculta_path"]
    run = subprocess.run([exe, "spec", *(["--topic", topic] if topic else [])], stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30)
    return [text(run.stdout or run.stderr), text("In Scalpel: Z is up and the front is +Y. Give every part a name and end its line with mat(...). Save after every part or two with write_model, so the user can watch. Then look at it with view.")]
def list_models(): d = get("/library"); return [text(dict(models=[m["id"] for m in d["models"]], layouts=[l["name"] for l in d["layouts"]], open_layouts=get("/open"), folder=get("/settings")["folder"]))]
def read_model(name): return [text(get("/source?" + q(id=name))["source"])]
def write_model(name, code): call("/write", dict(name=name, code=code)); return [text(f"Saved {name}. It compiles, and the window is playing it now.")]
def view(view="", layout=""): return [image(call("/shot?" + q(view=view, layout=layout)), "image/png")]
def user_view():
    out = []
    for path in ("/view", "/view?strip=1"):
        try: out.append(image(call(path), "image/jpeg"))
        except Exception:
            if not out: raise
    return out
def read_layout(name): return [text(call("/layout?" + q(name=name)).decode())]
def edit_layout(layout, changes): return [text(json.loads(call("/edit?" + q(layout=layout), changes)))]
def reply(message): call("/reply", dict(text=message)); return [text("Sent.")]
def wait_for_message(seconds=45):
    end = time.time() + max(0, min(float(seconds), 50))
    while True:
        new = json.loads(call("/inbox", {}))
        if new: break
        if time.time() >= end: return [text("No new message yet. Call wait_for_message again to keep listening.")]
    out = []
    for m in new:
        out.append(text({k: m[k] for k in ("text", "who", "layout", "area") if m.get(k)}))
        if m.get("picture"): out.append(image(call(f"/message.jpg?id={m['id']}"), "image/jpeg"))
    return out

S = lambda d: dict(type="string", description=d)
def tool(f, about, need=(), **props): return f.__name__, (f, dict(name=f.__name__, description=about, inputSchema=dict(type="object", properties=props, required=list(need), additionalProperties=False)))
TOOLS = dict([
    tool(scalpel_guide, "How to write sculta models for Scalpel. Read it before writing the first model. Topics: patterns, curves, deform, uv, remesh, scene, stdlib, limits.", topic=S("Optional topic for more detail.")),
    tool(list_models, "The models and layouts in the project folder, and which layouts are open."),
    tool(read_model, "The sculta code of a model. Read it again right before changing it: the user edits it too.", ["name"], name=S("Model name, without .sculta")),
    tool(write_model, "Checks and saves the whole code of a model. The Scalpel window plays the change. If it does not compile nothing is saved and the error is returned.", ["name", "code"], name=S("Letters, numbers, _ and -"), code=S("The complete sculta code")),
    tool(view, "A picture of the 3D view in the open window.", view=S("Optional 'x,y,z,distance' or 'x,y,z,distance,tx,ty,tz': the direction to look from, then metres, y up, front at -z. For example -1,0.6,-1,0.5"), layout=S("Optional: the window that has this layout open")),
    tool(user_view, "What the user is looking at right now, and their last movement frame by frame. Works while they have Share my view switched on in Scalpel."),
    tool(read_layout, "A layout the user arranged: positions, sizes and notes, in mm.", ["name"], name=S("Layout name")),
    tool(edit_layout, "Changes a layout that is open in Scalpel. The list is one undo step, and nothing changes if one part fails.", ["layout", "changes"], layout=S("Name of the open layout"), changes=dict(type="array", items=dict(type="object"), description='In order: {"add":"cube|cylinder|cone|sphere|tube|wedge","name":..,"position_mm":[x,y,z],"size_mm":[..],"rotation_deg":[..],"color":"#d9772b"}, {"add":"model","model":NAME}, {"change":NAME,..}, {"remove":NAME}, {"reload":MODEL}')),
    tool(wait_for_message, "Waits for what the user writes in Scalpel's Message tab, with a picture of the area they drew around and the parts in it. Call it again to keep listening.", seconds=dict(type="number", description="How long to wait, up to 50")),
    tool(reply, "Answers the user in Scalpel's Message tab.", ["message"], message=S("A short answer")),
])

def answer(m):
    global agent
    method, p = m.get("method"), m.get("params") or {}
    if method == "initialize":
        name = str((p.get("clientInfo") or {}).get("name", "")); agent = NAMES.get(name.lower(), name[:40] or "AI").encode("ascii", "ignore").decode() or "AI"
        return dict(protocolVersion=p.get("protocolVersion", "2025-06-18"), capabilities=dict(tools={}), serverInfo=dict(name="scalpel", version=json.loads((Path(__file__).resolve().parent / "version.json").read_text())["version"]),
                    instructions="Scalpel shows 3D models to the user while you write them. Start with scalpel_guide. The user can send you messages from the window: use wait_for_message.")
    if method == "ping": return {}
    if method == "tools/list": return dict(tools=[t[1] for t in TOOLS.values()])
    if method == "tools/call":
        if p.get("name") not in TOOLS: raise LookupError(f"Unknown tool: {p.get('name')}")
        try: return dict(content=TOOLS[p["name"]][0](**(p.get("arguments") or {})))
        except Exception as e: return dict(content=[text(str(e) or type(e).__name__)], isError=True)
    raise LookupError(f"Unknown method: {method}")

for line in sys.stdin.buffer:
    if not line.strip(): continue
    try: m = json.loads(line)
    except ValueError: continue
    if not isinstance(m, dict) or "id" not in m or "method" not in m: continue  # notifications need no answer
    out = dict(jsonrpc="2.0", id=m["id"])
    try: out["result"] = answer(m)
    except Exception as e: out["error"] = dict(code=-32601 if isinstance(e, LookupError) else -32603, message=str(e))
    sys.stdout.buffer.write(json.dumps(out).encode() + b"\n"); sys.stdout.buffer.flush()
