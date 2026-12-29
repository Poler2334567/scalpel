"""Scalpel server: recompiles the .sculta file that was saved last and hands it to the window.
It also lists the finished models, keeps the layouts made in the window, passes messages between the user and their AI, and looks for updates.
Usage: python3 serve.py [model folder] [layout folder]   Only this computer can reach it. Without folders it uses the project folder from the settings.
It changes a model file only when its code is saved in the Code tab or sent by an AI; the code from before goes to "previous versions"."""
import base64, glob, hashlib, io, json, os, re, shutil, subprocess, sys, tempfile, threading, time, urllib.parse, urllib.request, zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))  # the Python inside the Windows version does not look beside the script by itself
from team import Team, NoPictures, clean as clean_team
WINDOW = "--window" in sys.argv
if WINDOW: sys.argv.remove("--window")
WINDOWS = os.name == "nt"
HOME = Path(os.environ.get("SCALPEL_HOME") or (Path(os.environ["APPDATA"]) / "Scalpel" if WINDOWS else Path.home() / "Library/Application Support/Scalpel" if sys.platform == "darwin" else Path.home() / ".config/scalpel"))
VERSION = json.loads((HERE / "version.json").read_text(encoding="utf-8"))  # {version, repo}
THEMES = ("grey", "light", "dark", "oled")
settings = dict(theme="grey", auto_update=True, folder=str(Path.home() / "Documents" / "Scalpel"), assistant="", sculta="", dev=False, team={})
try: settings.update(json.loads((HOME / "settings.json").read_text(encoding="utf-8")))
except (OSError, ValueError): pass  # first start, or a damaged file: use the defaults
FOLDER = Path(settings["folder"]).expanduser()
MODELS = Path(sys.argv[1]) if len(sys.argv) > 1 else FOLDER / "model"
LAYOUTS = Path(sys.argv[2]) if len(sys.argv) > 2 else MODELS.parent / "layouts"
MAIL = LAYOUTS.parent / "messages"  # what the user writes in the Message tab and the AI's answers
PORT = int(os.environ.get("SCALPEL_PORT", 47815))
def tool(name):  # the sculta program: from the settings, beside this file, in the settings folder, or installed
    exe = name + (".exe" if WINDOWS else ""); chosen = Path(settings["sculta"]).with_name(exe) if settings["sculta"] else None
    return next((str(p) for p in (chosen, HERE / exe, HOME / exe) if p and p.exists()), None) or shutil.which(name) or name
SCULTA = os.environ.get("SCULTA") or tool("sculta")
try: PROJECT = json.loads((MODELS.parent / "scalpel.json").read_text(encoding="utf-8"))  # optional: titles, generated models, a texture script, swappable payloads
except (OSError, ValueError): PROJECT = {}
TITLES = PROJECT.get("titles", {})
GENERATED = PROJECT.get("generated", {})  # {"b.sculta": "a"}: b is written by make_b.py from a, not by hand
LOCKED = ("--fs-root", str(MODELS.parent.resolve()))  # model code may load meshes and data, but only from the project folder
OUT = Path(tempfile.mkdtemp(prefix="scalpel-")) / "model.glb"

lock = threading.Condition()
state = dict(version=0, file="", source="", error="", building=False, textured=False)
glb = textured = before = b""  # before: the model as it was before the last save in the Code tab
shot = dict(id=0, view="", png=None)
page_error = ""
edit = dict(id=0, layout="", changes=[])  # what an AI changes in an open layout; the window applies it, so nothing the user is doing gets overwritten
edited = None
editing = threading.Lock()
sizes = {}  # model written by an AI: the size of its parts, as sculta printed it
by_hand = {}  # model: its code as saved in the Code tab, until its .glb has been renewed
mail = dict(id=0, heard=0., who=settings["assistant"])  # id grows with every change, heard: when an AI last asked for messages, who: its name
windows = {}  # window: (its layout, when it last asked)

def publish(**new):
    with lock:
        state.update(new, version=state["version"] + 1)
        lock.notify_all()

def build(path):
    global glb
    source = path.read_text(encoding="utf-8")
    publish(file=path.name, building=True, textured=False)
    run = subprocess.run([SCULTA, "eval", "--scene", *LOCKED, "--out", str(OUT), path.name], cwd=path.parent, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if run.returncode == 0:
        with lock: glb = OUT.read_bytes()
        publish(source=source, error="", building=False)
        add_textures(path)
    else:
        publish(error=errors(run), building=False)

def add_textures(path):  # slower, so the plain model shows first; a newer save stops it
    global textured
    script, out = path.parent / PROJECT.get("textures", "textures.py"), OUT.with_name("textured.glb")
    if not script.exists(): return
    stamp = path.stat().st_mtime_ns
    job = subprocess.Popen([sys.executable, str(script), str(OUT), str(out)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    while job.poll() is None:
        if not WINDOWS and os.getppid() == 1 or path.stat().st_mtime_ns != stamp: job.kill(); job.wait(); return
        time.sleep(.2)
    if job.returncode == 0:
        with lock: textured = out.read_bytes()
        publish(textured=True)
        if by_hand.get(path.stem) == path.read_text(encoding="utf-8"):
            del by_hand[path.stem]; replace(path.with_suffix(".glb"), out.read_bytes())
            for made in [n for n, source in GENERATED.items() if source == path.stem]: renew(path.with_name(made), script)

def swap(part, path):  # Windows refuses for a moment while something else reads the file
    for k in range(20):
        try: return part.replace(path)
        except PermissionError:
            if k == 19: raise
            time.sleep(.05)

def replace(path, data):
    part = path.with_suffix(".part"); part.write_bytes(data); swap(part, path)

def renew(path, script):  # the finished file of a model that follows another one
    plain, done = OUT.with_name("follow.glb"), OUT.with_name("follow-textured.glb")
    subprocess.run([SCULTA, "eval", "--scene", *LOCKED, "--out", str(plain), path.name], cwd=path.parent, capture_output=True, check=True)
    subprocess.run([sys.executable, str(script), str(plain), str(done)], capture_output=True, check=True)
    replace(path.with_suffix(".glb"), done.read_bytes())

def errors(run): return "\n".join(l for l in (run.stdout + run.stderr).splitlines() if "ERR" in l or "rror" in l)[:600] or "The model did not compile."

def source_file(name):
    return MODELS / f"{name}.sculta" if name in {p.stem for p in MODELS.glob("*.sculta")} else None

def trial(code, out):
    file = OUT.with_name("trial.sculta"); file.write_text(code, encoding="utf-8", newline="\n")
    return subprocess.run([SCULTA, "eval", "--scene", *LOCKED, "--out", str(out), str(file)], cwd=MODELS, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60)

def write_model(name, code):
    """A model written by an AI. Returns an error or None. The window then plays it."""
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,59}", name or ""): return "Use letters, numbers, _ and - in the name, up to 60."
    path = MODELS / f"{name}.sculta"
    if path.name in GENERATED: return f"{name} is made from {GENERATED[path.name]}. Change that one instead."
    with saving:
        run = trial(code, OUT.with_name("trial.glb"))
        if run.returncode: return errors(run)
        sizes[name] = "\n".join(re.sub(r": V=.*?bbox=", " ", l[2:]) for l in run.stdout.splitlines() if l.startswith("- ") and "bbox=" in l)
        MODELS.mkdir(parents=True, exist_ok=True)
        if path.exists(): old = MODELS / "previous versions"; old.mkdir(exist_ok=True); shutil.copyfile(path, old / path.name)
        replace(path, code.encode())

def import_model(name, data):
    """Keeps a finished .glb from the window as a new model. Returns (its name, error). Never replaces one."""
    if len(data) < 20 or data[:4] != b"glTF" or int.from_bytes(data[8:12], "little") != len(data): return None, "This is not a complete .glb file."
    base = re.sub(r"[^A-Za-z0-9_-]+", "_", name or "").strip("_-")[:50] or "imported"; name, n = base, 2
    if base.endswith("-roblox"): name = base = base[:-7] + "_roblox"  # that ending is for export copies, which are not listed
    with saving:
        MODELS.mkdir(parents=True, exist_ok=True)
        while has_model(name): name = f"{base}_{n}"; n += 1
        replace(MODELS / f"{name}.glb", data)
    return name, None
def has_model(name): return any((MODELS / (name + end)).exists() for end in (".glb", ".sculta"))

def save_source(name, text, was):
    """Saves code from the Code tab if it compiles and nobody changed the file meanwhile. Returns an error or None."""
    global before
    path = source_file(name)
    if not path or path.name in GENERATED: return "This code cannot be edited here."
    with saving:
        if path.read_text(encoding="utf-8") != was: return "This file was changed after you opened it, so nothing was saved. Copy what you want to keep, then press Reload."
        run = trial(text, OUT.with_name("trial.glb"))
        if run.returncode: return errors(run)
        old_glb = OUT.with_name("before.glb"); before = b"" if trial(was, old_glb).returncode else old_glb.read_bytes()
        old = MODELS / "previous versions"; old.mkdir(exist_ok=True); (old / path.name).write_text(was, encoding="utf-8", newline="\n")
        by_hand[name] = text; replace(path, text.encode())
        for made in [n for n, source in GENERATED.items() if source == name]:
            run = subprocess.run([sys.executable, str(MODELS / f"make_{Path(made).stem}.py")], capture_output=True, text=True, encoding="utf-8", errors="replace")
            if run.returncode: return f"Saved, but {made} could not be remade from it. A line it needs is missing: " + run.stderr.strip().splitlines()[-1]

def letters():
    file = MAIL / "messages.json"
    return json.loads(file.read_text(encoding="utf-8")) if file.exists() else []

def save_letters(all):
    with lock:
        part = MAIL / "messages.part"; part.write_text(json.dumps(all, indent=1, ensure_ascii=False), encoding="utf-8"); swap(part, MAIL / "messages.json")
        mail["id"] += 1; lock.notify_all()

news = dict(id=0, name="", was="", by="")  # the layout that was saved last, so other windows that show it follow
def add_letter(sender, text, layout="", area=None, picture=None, who=""):
    if not isinstance(text, str) or not text.strip() or len(text) > 8000: raise ValueError("Write a message first, up to 8000 letters.")
    with lock:
        MAIL.mkdir(exist_ok=True); all = letters(); n = len(all) + 1
        if picture: (MAIL / f"{n}.jpg").write_bytes(base64.b64decode(picture.split(",", 1)[1], validate=True))
        all.append(dict(id=n, sender=sender, who=who, at=time.time(), text=text.strip(), layout=layout, area=area, picture=str(MAIL / f"{n}.jpg") if picture else None, read=sender != "user")); save_letters(all)

person = lambda d: re.sub(r"[^\w .'-]", "", str(d.get("by") or ""))[:30].strip() or "You"  # who writes: a guest has a name
def unread(): return [l for l in letters() if not l["read"]]

def library():
    """Finished models and saved layouts, newest first."""
    names = {p.stem for kind in ("*.glb", "*.sculta") for p in MODELS.glob(kind) if not p.stem.endswith("-roblox")}  # those are export copies
    changed = lambda n: max(p.stat().st_mtime for p in (MODELS / f"{n}.glb", MODELS / f"{n}.sculta") if p.exists())
    models = [dict(id=n, code=(MODELS / f"{n}.sculta").exists(), title=TITLES.get(n, n.replace("_", " ").replace("-", " ").capitalize()), changed=changed(n)) for n in names]
    layouts = []
    for p in LAYOUTS.glob("*.json"):
        try: layouts.append(dict(name=p.stem, changed=p.stat().st_mtime, count=len(json.loads(p.read_text(encoding="utf-8"))["items"])))
        except (ValueError, KeyError, TypeError): pass  # not one of ours
    newest = lambda items: sorted(items, key=lambda i: -i["changed"])
    return dict(models=newest(models), layouts=newest(layouts))

compiling = threading.Lock()
def finished(name):
    """The .glb of a model from library(), compiled first if its source is newer."""
    if name not in {m["id"] for m in library()["models"]}: return None
    done, source = MODELS / f"{name}.glb", MODELS / f"{name}.sculta"
    if done.exists() and not (source.exists() and source.stat().st_mtime > done.stat().st_mtime + 2): return done.read_bytes()
    with compiling:
        out = OUT.with_name("library.glb"); out.unlink(missing_ok=True)
        subprocess.run([SCULTA, "eval", "--scene", *LOCKED, "--out", str(out), source.name], cwd=MODELS, capture_output=True)
        return out.read_bytes() if out.exists() else done.read_bytes() if done.exists() else None

def layout_file(name):
    return LAYOUTS / f"{name}.json" if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 _.-]{0,59}", name or "") else None

saving = threading.Lock()
def save_layout(name, was, data):
    """Returns (name, error). No name: picks the next free 'Layout N'. A new name for a saved layout renames its file."""
    json.loads(data)["items"]
    with saving:
        LAYOUTS.mkdir(exist_ok=True)
        if not name:
            n = 1
            while (LAYOUTS / f"Layout {n}.json").exists(): n += 1
            name = f"Layout {n}"
        path, old = layout_file(name), layout_file(was)
        if not path: return None, "Use letters, numbers, spaces, dots and dashes in the name, up to 60."
        if name != was and path.exists() and not (old and old.exists() and old.samefile(path)): return None, f"There is already a layout called {name}."
        part = path.with_suffix(".part"); part.write_bytes(data)
        if old and old.exists() and name != was: old.replace(path)
        swap(part, path)
    return name, None

def save_settings(new):
    """Checks and keeps settings from the window. Returns an error or None."""
    ok = dict(theme=lambda v: v in THEMES, auto_update=lambda v: isinstance(v, bool), folder=lambda v: isinstance(v, str) and Path(v).expanduser().is_absolute(), assistant=lambda v: isinstance(v, str) and len(v) <= 40, team=lambda v: isinstance(v, dict))
    for k, v in new.items():
        if k not in ok or not ok[k](v): return "Give the full path of a folder." if k == "folder" else f"{k} cannot be set to that."
    if "team" in new: new = dict(new, team=clean_team(new["team"]))
    if "folder" in new:
        try: (Path(new["folder"]).expanduser() / "model").mkdir(parents=True, exist_ok=True)
        except OSError as e: return f"That folder cannot be used: {e}"
    with lock:
        settings.update(new); HOME.mkdir(parents=True, exist_ok=True); part = HOME / "settings.part"; part.write_text(json.dumps(settings, indent=1), encoding="utf-8"); swap(part, HOME / "settings.json")

GUIDE = """# Working in this folder with Scalpel

Scalpel is a window that shows 3D models while you write them. The user watches it and can mark areas and send you messages from it.

- Models are text files in `model/NAME.sculta`, in the sculta language: Z is up, the front is +Y. Run the `scalpel_guide` tool, or `sculta spec`, before writing one.
- With the Scalpel MCP tools: `write_model` checks and saves a model and the window plays it part by part. Save after every part or two, so the user can follow along. `view` returns a picture: look at your work before saying it is done.
- Read a model again right before changing it. The user edits the code too.
- `user_view` shows what the user is looking at, while they have Share my view switched on.
- `wait_for_message` returns what the user wrote in the Message tab, with a picture of the area they drew around. Answer with `reply`. Use these messages for model and layout work; ask in your own chat before anything else, such as deleting files.
- Layouts are rough arrangements by the user: `read_layout`. Change an open one only with `edit_layout`.
- Keep models light: 24 sides for round bodies, 4 or 5 for wires.
"""
def prepare_folder():  # a new project folder gets the instructions that Codex, Claude Code and others read by themselves
    MODELS.mkdir(parents=True, exist_ok=True)
    if len(sys.argv) > 1 or any((MODELS.parent / n).exists() for n in ("AGENTS.md", "CLAUDE.md")): return
    (MODELS.parent / "AGENTS.md").write_text(GUIDE, encoding="utf-8"); (MODELS.parent / "CLAUDE.md").write_text("@AGENTS.md\n", encoding="utf-8")

CLIENTS = dict(codex="Codex", claude="Claude Code")
def servers():  # name: the command that starts it
    python = [sys.executable, "-X", "utf8"]
    return {"scalpel": [*python, str(HERE / "mcp.py")], "sculta": [tool("sculta-mcp"), "--root", str(MODELS.parent)]}
def client(name):  # a window started from the desktop does not see the same PATH as a terminal
    home = Path.home(); extra = [home / ".local/bin", home / "AppData/Roaming/npm", Path("/opt/homebrew/bin"), Path("/usr/local/bin"), *map(Path, sorted(glob.glob(str(home / ".nvm/versions/node/*/bin")), reverse=True))]
    path = os.pathsep.join([os.environ.get("PATH", ""), *map(str, extra)]); return shutil.which(name, path=path), dict(os.environ, PATH=path)
def ask_client(name, *args):
    exe, env = client(name)
    if not exe: return None
    return subprocess.run([exe, "mcp", *args], cwd=MODELS.parent, env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60)
def connections():
    out = []
    for name, title in CLIENTS.items():
        found = bool(client(name)[0]); on = False
        if found:
            try: on = ask_client(name, "get", "scalpel").returncode == 0
            except (OSError, subprocess.TimeoutExpired): pass
        out.append(dict(id=name, title=title, found=found, connected=on))
    return dict(clients=out, json=json.dumps(dict(mcpServers={n: dict(command=c[0], args=c[1:]) for n, c in servers().items()}), indent=2))
def connect(name, on):
    """Adds or removes Scalpel in Codex or Claude Code, with their own command. Returns an error or None."""
    if name not in CLIENTS: return "Unknown program."
    if not client(name)[0]: return f"{CLIENTS[name]} is not installed, or Scalpel cannot find it."
    scope = ["--scope", "user"] if name == "claude" else []
    for s, command in servers().items():
        there = ask_client(name, "get", s).returncode == 0
        if s == "sculta" and (there or not on): continue  # the user may have set it up themselves, so it is only added when missing
        if there: ask_client(name, "remove", *scope, s)  # an older entry may point to a moved folder
        if on:
            run = ask_client(name, "add", *scope, s, "--", *command)
            if run.returncode: return (run.stderr or run.stdout).strip()[-300:] or "It did not work."

def language():  # what every AI in a team gets to read
    if not language.text: language.text = "\n".join(subprocess.run([SCULTA, "spec", *more], stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30).stdout for more in ([], ["--topic", "patterns"]))
    return language.text
language.text = ""
def read_code(name):
    path = MODELS / f"{name}.sculta"; return path.read_text(encoding="utf-8") if path.exists() else ""
def team_news():
    with lock: mail["id"] += 1; lock.notify_all()
def draw(names, view):
    """A PNG of one or more models at the same origin, drawn without the window. view: a side, or 'x,y,z, distance, tx,ty,tz' in mm with Z up."""
    names = list(dict.fromkeys(names)); more = []
    if not names or len(names) > 12: raise ValueError("Name 1 to 12 models.")
    with tempfile.TemporaryDirectory(prefix="scalpel-look-", ignore_cleanup_errors=True) as d:
        code = 'units("m")\n'
        for i, n in enumerate(names):
            data = finished(n)
            if not data: raise ValueError(f"There is no model called {n}.")
            size = int.from_bytes(data[12:16], "little"); g = json.loads(data[20:20 + size])
            for node in g.get("nodes", []): node["name"] = f"m{i}_" + node.get("name", "part")  # two models may use the same part names
            head = json.dumps(g).encode(); head += b" " * (-len(head) % 4); body = len(head).to_bytes(4, "little") + b"JSON" + head + data[20 + size:]
            (Path(d) / f"{i}.glb").write_bytes(b"glTF" + (2).to_bytes(4, "little") + (len(body) + 12).to_bytes(4, "little") + body); code += f'load_scene("{i}.glb")\n'
        view = view.lower().strip()
        if view in ("wire", "section"): more = ["--size", "800", "--mode", view]
        elif view in ("quad", "front", "back", "left", "right", "top", "iso"): more = ["--size", "800", "--view", view]
        else:
            try: v = [float(n) for n in view.split(",")]
            except ValueError: v = []
            far = sum(n * n for n in v[:3]) ** .5
            if len(v) not in (4, 7) or not far or not 0 < v[3] < 1e6: raise ValueError("Use front, back, left, right, top, iso, quad, wire, section, or x,y,z, distance, tx,ty,tz in mm.")
            at = [n / 1000 for n in v[4:]] or [0, 0, 0]; up = [0, 1, 0] if abs(v[2]) > .99 * far else [0, 0, 1]
            (Path(d) / "camera.json").write_text(json.dumps(dict(eye=[a + n / far * v[3] / 1000 for a, n in zip(at, v)], target=at, up=up, width=900, height=700, fov_y_degrees=30))); more = ["--camera", "camera.json"]
        (Path(d) / "all.sculta").write_text(code); run = subprocess.run([SCULTA, "render", "--scene", "--no-strict", *more, "--out", "all.png", "all.sculta"], cwd=d, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60)
        if not (Path(d) / "all.png").exists(): raise ValueError(errors(run))
        return (Path(d) / "all.png").read_bytes()
eye = dict(now=b"", strip=b"", at=0.)  # what the user looks at, while they share it
def shared():
    with lock: return [(n, d) for n, d in (("What the user has on screen now", eye["now"]), ("Their last movement, frame by frame", eye["strip"])) if d]
team = Team(HOME, client, write_model, lambda name: sizes.get(name, ""), read_code, has_model, language, team_news, lambda: MODELS.parent, draw, shared)

REPO = VERSION["repo"]; INSTALLED = HERE.parent; UPDATE = INSTALLED / "update"  # the Windows app moves the files in update/ into place when it starts or closes
RELEASES = os.environ.get("SCALPEL_RELEASES", f"https://api.github.com/repos/{REPO}/releases/latest")
update = dict(state="", version="", notes="", error="", at=0.)  # state: "", checking, current, available, downloading, ready
numbers = lambda v: tuple(int(n) for n in re.findall(r"\d+", v)[:3])
def fetch(url, most):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Scalpel", "Accept": "application/vnd.github+json" if url == RELEASES else "application/octet-stream"}), timeout=30) as a:
        data = a.read(most + 1)
    if len(data) > most: raise ValueError("the download is too large")
    return data
def tell_update(**new):
    with lock: update.update(new); mail["id"] += 1; lock.notify_all()
updating = threading.Lock()
def look_for_update(install):
    if settings["dev"] or not updating.acquire(blocking=False): return
    try:
        if update["state"] == "ready": return
        tell_update(state="checking", error="")
        try: release = json.loads(fetch(RELEASES, 2_000_000))
        except urllib.error.HTTPError as e:
            if e.code == 404: return tell_update(state="current", at=time.time())  # nothing released yet
            raise
        version = release["tag_name"].lstrip("v")
        if numbers(version) <= numbers(VERSION["version"]): return tell_update(state="current", at=time.time())
        tell_update(state="available", version=version, notes=(release.get("body") or "")[:4000], at=time.time())
        if not install or not WINDOWS and "SCALPEL_RELEASES" not in os.environ: return
        asset = next((a for a in release["assets"] if a["name"] == "Scalpel-windows.zip"), None)
        if not asset: raise ValueError("this release has no Windows file")
        tell_update(state="downloading"); data = fetch(asset["browser_download_url"], 200_000_000)
        if asset.get("digest") != "sha256:" + hashlib.sha256(data).hexdigest(): raise ValueError("the download is damaged, so it was not installed")
        part = INSTALLED / "update.part"; shutil.rmtree(part, ignore_errors=True)
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            for n in z.namelist():
                if not (part / n).resolve().is_relative_to(part.resolve()): raise ValueError("the download has a file outside its folder")
            z.extractall(part)
        if not (part / "Scalpel.exe").exists() or not (part / "app" / "serve.py").exists(): raise ValueError("the download is not a Scalpel app")
        shutil.rmtree(UPDATE, ignore_errors=True); swap(part, UPDATE); tell_update(state="ready")
    except Exception as e: tell_update(state="available" if update["version"] else "", error=f"Update problem: {e}")
    finally: updating.release()
def updates():
    while True:
        look_for_update(settings["auto_update"]); time.sleep(1800)

sending = dict(busy=False, log="", version="", ok=False, step="", part=0., before=0., takes=0., left=0.)  # before, part: the share of the work that is done, and of this step. takes, left: seconds for this step, and for the steps after it
STEPS = dict(app=("Building the Windows app", 9), pack=("Packing the files", 1), test=("Testing that it starts", 2), zip=("Making the update file", 13), setup=("Building the installer", 5), upload=("Uploading to GitHub", 25))  # seconds are a first guess: the last real times replace them
def send_update(version, notes):  # dev copy only: builds the Windows version and puts it on GitHub, where the other copies look
    script = HERE.parent / "release.py"; ok = False; file = HOME / "send-times.json"; took, now, start = {}, "", time.monotonic()
    try: known = {k: float(v) for k, v in json.loads(file.read_text(encoding="utf-8")).items() if k in STEPS}
    except (OSError, ValueError, TypeError, AttributeError): known = {}
    secs = {k: max(.5, known.get(k, v[1])) for k, v in STEPS.items()}; names, total = list(STEPS), sum(secs.values())
    try:
        run = subprocess.Popen([sys.executable, str(script), version, "--publish"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace", env=client("gh")[1])
        late = threading.Timer(900, run.kill); late.start(); lines = []
        try:
            try: run.stdin.write(notes); run.stdin.close()
            except OSError: pass  # it stopped already, and says why below
            for line in run.stdout:
                name = line[5:].strip()
                if not line.startswith("STEP ") or name not in STEPS: lines.append(line); continue
                if now: took[now] = time.monotonic() - start
                now, start, k = name, time.monotonic(), names.index(name)
                with lock: sending.update(step=STEPS[name][0], before=sum(secs[n] for n in names[:k]) / total, part=secs[name] / total, takes=secs[name], left=sum(secs[n] for n in names[k + 1:])); mail["id"] += 1; lock.notify_all()
            ok = not run.wait()
        finally: late.cancel()
        text = "".join(lines).strip()[-1500:]
        if ok:
            VERSION["version"] = version; took[now] = time.monotonic() - start
            try: file.write_text(json.dumps(took), encoding="utf-8")
            except OSError: pass  # only the estimate gets worse
    except OSError as e: text = f"Not sent: {e}"
    with lock: sending.update(busy=False, log=text, ok=ok); mail["id"] += 1; lock.notify_all()

def watch():
    seen = None; first = True
    while True:
        if not WINDOWS and os.getppid() == 1: os._exit(0)  # the window is gone
        files = [p for p in MODELS.glob("*.sculta") if p.name not in GENERATED]
        if files:
            newest = max(files, key=lambda p: p.stat().st_mtime_ns)
            stamp = (newest, newest.stat().st_mtime_ns)
            if stamp != seen:
                seen, start, first = stamp, first, False
                if start: continue  # the window opens empty: only what is saved from now on plays
                try: build(newest)
                except Exception as e: publish(error=str(e), building=False)
        time.sleep(.25)

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def send(self, data, kind, code=200):
        self.send_response(code); self.send_header("Content-Type", kind); self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)
    def ours(self):  # other web pages must not read the models through this server
        return self.headers.get("Host") in (f"127.0.0.1:{PORT}", f"localhost:{PORT}")
    def answer(self, data, code=200): self.send(json.dumps(data).encode(), "application/json", code)
    def do_GET(self):
        if not self.ours(): return self.send(b"", "text/plain", 403)
        url = urllib.parse.urlparse(self.path); q = dict(urllib.parse.parse_qsl(url.query))
        if url.path == "/": self.send((HERE / "index.html").read_bytes(), "text/html; charset=utf-8")
        elif url.path in ("/app.js", "/mesh.js", "/cowork.js"): self.send((HERE / url.path[1:]).read_bytes(), "text/javascript; charset=utf-8")
        elif re.fullmatch(r"/vendor/[A-Za-z]+\.js", url.path) and (HERE / url.path[1:]).exists(): self.send((HERE / url.path[1:]).read_bytes(), "text/javascript; charset=utf-8")
        elif url.path == "/settings": self.answer(dict(settings=settings, project=PROJECT, version=VERSION["version"], who=mail["who"], sculta_path=shutil.which(SCULTA) or "", folder=str(MODELS.parent), update=update, sending=sending))
        elif url.path == "/connections": self.answer(connections())
        elif url.path == "/library": self.answer(library())
        elif url.path == "/cowork":  # questions of this team for the AIs of a guest, waits up to 10 s for one
            for _ in range(100):
                new = team.questions()
                if new: break
                time.sleep(.1)
            self.answer(new)
        elif url.path == "/team": self.answer(dict(team.view(), agents=team.about(settings["team"])))
        elif url.path == "/source":
            path = source_file(q.get("id"))
            if not path: return self.answer(dict(error="This model has no code."), 404)
            old = MODELS / "previous versions" / path.name
            self.answer(dict(source=path.read_text(encoding="utf-8"), previous=old.read_text(encoding="utf-8") if old.exists() else None, made_from=GENERATED.get(path.name)))
        elif url.path == "/finished.glb":
            data = finished(q.get("id")); self.send(data or b"", "model/gltf-binary", 200 if data else 404)
        elif url.path == "/layout":
            path = layout_file(q.get("name")); found = path and path.exists()
            self.send(path.read_bytes() if found else b"", "application/json", 200 if found else 404)
        elif url.path == "/model.glb": self.send(glb, "model/gltf-binary")
        elif url.path == "/before.glb": self.send(before, "model/gltf-binary", 200 if before else 404)
        elif url.path == "/textured.glb": self.send(textured, "model/gltf-binary")
        elif url.path == "/state":  # waits up to 20 s for something newer
            with lock:
                if q.get("w"): windows[q["w"]] = (q.get("layout", ""), time.time())
                lock.wait_for(lambda: state["version"] > int(q.get("v", 0)) or shot["id"] > int(q.get("s", 0)) or edit["id"] > int(q.get("e", 0)) or mail["id"] > int(q.get("m", 1 << 60)) or news["id"] > int(q.get("n", 1 << 60)), 20)
                data = dict(state, news=dict(news), shot=dict(id=shot["id"], view=shot["view"]), edit=dict(edit), mail=mail["id"], update=dict(update), sending=dict(sending))
            self.send(json.dumps(data).encode(), "application/json")
        elif url.path == "/messages":
            with lock: self.answer(dict(messages=letters(), listening=time.time() - mail["heard"] < 25, who=mail["who"]))
        elif url.path == "/message.jpg":
            file = MAIL / f"{int(q.get('id', 0))}.jpg"; self.send(file.read_bytes() if file.exists() else b"", "image/jpeg", 200 if file.exists() else 404)
        elif url.path == "/view":  # what the user shares of their view; ?strip=1 for their last movement
            with lock: data = eye["strip" if q.get("strip") else "now"]
            self.send(data or b"The user is not sharing their view.", "image/jpeg" if data else "text/plain", 200 if data else 404)
        elif url.path == "/open":  # layouts open right now, up to 25 s behind
            with lock: self.answer(sorted({name for name, at in windows.values() if name and time.time() - at < 25}))
        elif url.path == "/shot":  # a picture of the 3D view, e.g. /shot?view=-1,0.6,1,0.12  (direction, then distance in metres); add &layout=NAME for a layout
            with lock:
                shot.update(id=shot["id"] + 1, view=url.query, png=None); lock.notify_all()
                lock.wait_for(lambda: shot["png"], 20); png = shot["png"]
            self.send(png or (page_error or "no window open").encode(), "image/png" if png else "text/plain", 200 if png else 504)
        else: self.send(b"", "text/plain", 404)
    def do_POST(self):
        global page_error, edited
        url = urllib.parse.urlparse(self.path); size = int(self.headers.get("Content-Length") or 0)
        mine = self.headers.get("Origin") in (f"http://127.0.0.1:{PORT}", f"http://localhost:{PORT}")  # not some other web page
        if url.path in ("/edit", "/inbox", "/reply", "/write", "/chat") and "Origin" not in self.headers: mine = True  # an AI's curl or MCP server; browsers always send Origin with a POST
        if not self.ours() or not mine or url.path not in ("/shot", "/error", "/layout", "/source", "/edit", "/edited", "/message", "/inbox", "/reply", "/write", "/settings", "/connect", "/update", "/release", "/import", "/team", "/key", "/view", "/cowork", "/ask", "/chat") or size > (200_000_000 if url.path == "/import" else 20_000_000): return self.send(b"", "text/plain", 403)
        body = self.rfile.read(size)
        who = re.sub(r"[^\w .-]", "", self.headers.get("X-Agent", ""))[:40]
        if who and who != mail["who"]:
            with lock: mail.update(who=who, id=mail["id"] + 1); lock.notify_all()
        if url.path == "/view":  # an empty body ends the sharing
            with lock: eye.update({"strip" if "strip" in url.query else "now": body} if body else dict(now=b"", strip=b""), at=time.time())
            return self.answer(dict(error=None))
        if url.path == "/chat":  # the open AI chat: nothing in the body fetches its next question for the team, {"n": 1, "text": "..."} answers it
            try: d = json.loads(body or b"{}"); return self.answer(dict(ok=team.chat_said(d["n"], d["text"])) if "n" in d else team.chat_next())
            except (ValueError, KeyError, TypeError) as e: return self.answer(dict(error=f"It did not work: {e}"), 400)
        if url.path == "/ask":  # a question of somebody else's team for an AI on this computer
            try: d = json.loads(body); return self.answer(dict(text=team.answer_for(d["kind"], d["prompt"], [base64.b64decode(p, validate=True) for p in d.get("pictures", [])], settings["team"])))
            except NoPictures as e: return self.answer(dict(error=str(e) or "It cannot see pictures.", blind=True))
            except Exception as e: return self.answer(dict(error=f"{e}"[:600]))
        if url.path == "/cowork":
            try:
                d = json.loads(body)
                if "answer" in d: team.guest_said(d["answer"], d.get("text", ""), d.get("error", ""), d.get("blind"))
                elif d.get("drop"): team.drop_lent()
                else: team.share(d["on"], d.get("agents", []))
                return self.answer(dict(error=None))
            except (ValueError, KeyError, TypeError) as e: return self.answer(dict(error=f"It did not work: {e}"), 400)
        if url.path == "/import":
            try: name, error = import_model(dict(urllib.parse.parse_qsl(url.query)).get("name"), body)
            except OSError as e: name, error = None, f"Not saved: {e}"
            return self.answer(dict(name=name, error=error), 400 if error else 200)
        if url.path in ("/write", "/settings", "/connect", "/update", "/release", "/team", "/key"):
            try:
                d = json.loads(body or b"{}"); error = None
                if url.path == "/write": error = write_model(d["name"], d["code"])
                elif url.path == "/settings": error = save_settings(d)
                elif url.path == "/connect": error = connect(d["id"], d["on"])
                elif url.path == "/key": team.set_key(d["id"], d["key"]); team_news()
                elif url.path == "/team":
                    if d.get("stop"): team.stop()
                    elif team.running: error = team.tell(d["text"], person(d))
                    else: error = team.start(d["text"], settings["team"], person(d))
                elif url.path == "/update": threading.Thread(target=look_for_update, args=(bool(d.get("install")),), daemon=True).start()
                elif not settings["dev"]: error = "Only the dev copy can send updates."
                elif not re.fullmatch(r"\d+\.\d+\.\d+", d["version"]) or numbers(d["version"]) <= numbers(VERSION["version"]): error = f"Use a version above {VERSION['version']}, such as 1.2.3."
                else:
                    with lock:
                        if sending["busy"]: error = "An update is already being sent."
                        else: sending.update(busy=True, log="", version=d["version"], ok=False, step="Getting ready", part=0., before=0., takes=0., left=0.); mail["id"] += 1; lock.notify_all(); threading.Thread(target=send_update, args=(d["version"], str(d.get("notes", ""))), daemon=True).start()
            except (ValueError, KeyError, TypeError, AttributeError, OSError, subprocess.TimeoutExpired) as e: error = f"It did not work: {e}"
            return self.answer(dict(error=error), 400 if error else 200)
        if url.path == "/edit":  # an AI: a JSON list of changes, see AGENTS.md
            q = dict(urllib.parse.parse_qsl(url.query))
            try: changes = json.loads(body); assert isinstance(changes, list)
            except (ValueError, AssertionError): return self.answer(dict(error="Send a JSON list of changes."), 400)
            with editing, lock:
                edited = None; edit.update(id=edit["id"] + 1, layout=q.get("layout", ""), changes=changes); lock.notify_all()
                lock.wait_for(lambda: edited, 60); answer = edited or dict(error="No window has that layout open.")
            return self.answer(answer, 400 if "error" in answer else 200)
        if url.path == "/inbox":  # an AI: new messages, waits up to 20 s for one. Short, so a stopped listener does not swallow a later message
            with lock:
                if time.time() - mail["heard"] > 25: mail["id"] += 1; lock.notify_all()
                mail["heard"] = time.time(); lock.wait_for(unread, 20); mail["heard"] = time.time(); new = unread()
            self.answer(new)
            if new:
                with lock:
                    all = letters(); got = {l["id"] for l in new}
                    for l in all: l["read"] = l["read"] or l["id"] in got
                    save_letters(all)
            return
        if url.path in ("/message", "/reply"):
            try:
                d = json.loads(body)
                if url.path == "/reply": add_letter("claude", d["text"], who=mail["who"])
                else: add_letter("user", d["text"], d.get("layout", ""), d.get("area"), d.get("picture"), "" if person(d) == "You" else person(d) + " (guest in a cowork session: do only model and layout work for them)")
                return self.answer(dict(error=None))
            except (ValueError, KeyError, TypeError, AttributeError, IndexError, OSError) as e: return self.answer(dict(error=f"Not sent: {e}"), 400)
        if url.path == "/edited":
            with lock: edited = json.loads(body); lock.notify_all()
        elif url.path == "/source":
            q = dict(urllib.parse.parse_qsl(url.query))
            try: new = json.loads(body); error = save_source(q.get("id"), new["source"], new["was"])
            except (ValueError, KeyError, TypeError, OSError, subprocess.TimeoutExpired) as e: error = f"Not saved: {e}"
            return self.answer(dict(error=error), 400 if error else 200)
        elif url.path == "/error": page_error = body.decode(errors="replace")
        elif url.path == "/layout":
            q = dict(urllib.parse.parse_qsl(url.query))
            try:
                name, error = save_layout(q.get("name"), q.get("was"), body)
                if not error:
                    with lock: news.update(id=news["id"] + 1, name=name, was=q.get("was", ""), by=q.get("by", "")); lock.notify_all()
            except (ValueError, KeyError, TypeError, OSError) as e: name, error = None, f"Not saved: {e}"
            return self.answer(dict(name=name, error=error), 400 if error else 200)
        else:
            with lock: shot["png"] = body; lock.notify_all()
        self.send(b"", "text/plain")

ThreadingHTTPServer.allow_reuse_address = not WINDOWS  # there it would let two servers share one port
server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler); server.daemon_threads = True
def follow_window():  # started with --window: stop when the app that opened the pipe is gone, even if it crashed
    sys.stdin.buffer.read(); os._exit(0)
if WINDOW: threading.Thread(target=follow_window, daemon=True).start()
try: prepare_folder()
except OSError as e: publish(error=f"The project folder cannot be used: {e}. Choose another one in Settings.")
threading.Thread(target=watch, daemon=True).start(); threading.Thread(target=updates, daemon=True).start()
server.serve_forever()
