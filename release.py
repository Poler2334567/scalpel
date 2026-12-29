"""Builds Scalpel for Windows on this Mac, in ~/Library/Caches/scalpel-build/dist: ScalpelSetup.exe (give this one to people) and Scalpel-windows.zip (what installed copies download to update).
Usage: python3 release.py VERSION            build only
       python3 release.py VERSION --publish  also put it on GitHub; reads what changed from stdin
Needs the .NET SDK, and gh for publishing. Only the files listed here go in, so nothing private can slip along."""
import hashlib, json, os, pathlib, shutil, subprocess, sys, urllib.request, zipfile

HERE = pathlib.Path(__file__).resolve().parent; WORK = pathlib.Path.home() / "Library/Caches/scalpel-build"; DIST = WORK / "dist"
APP = ["app.js", "index.html", "mesh.js", "serve.py", "team.py", "mcp.py", "vendor/three.js", "vendor/OrbitControls.js", "vendor/TransformControls.js", "vendor/GLTFLoader.js", "vendor/RoomEnvironment.js", "vendor/LICENSE-three.txt", "vendor/GLTFExporter.js", "vendor/OBJLoader.js", "vendor/STLLoader.js", "vendor/MeshSimplifier.js", "vendor/LICENSE-meshoptimizer.txt"]
SCULTA = "0.6.0"
FETCH = {  # name: (address, sha256)
    "python.zip": ("https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip", "009d6bf7e3b2ddca3d784fa09f90fe54336d5b60f0e0f305c37f400bf83cfd3b"),
    "sculta-windows-x86_64.zip": (f"https://github.com/wrong-nebula/sculta/releases/download/v{SCULTA}/sculta-windows-x86_64.zip", "0467e5962d864999de5ab58f8b05f6f985e385308d80cd35a3e6652e7548efba"),
}
def run(*a, **k): subprocess.run([str(x) for x in a], check=True, **k)
def part(name):
    file = WORK / name; url, sha = FETCH[name]
    if not file.exists(): file.write_bytes(urllib.request.urlopen(url, timeout=120).read())
    if hashlib.sha256(file.read_bytes()).hexdigest() != sha: file.unlink(); sys.exit(f"{name} is not the expected file. Run this again.")
    return file
def main(version, publish):
    notes = sys.stdin.read().strip() if publish else ""; repo = json.loads((HERE / "app/version.json").read_text())["repo"]
    dotnet = shutil.which("dotnet") or "/usr/local/share/dotnet/dotnet"
    if publish and subprocess.run(["gh", "repo", "view", repo], capture_output=True).returncode: sys.exit(f"There is no GitHub project called {repo} yet, so nothing was sent.")
    WORK.mkdir(parents=True, exist_ok=True); DIST.mkdir(exist_ok=True); out = WORK / "Scalpel"; shutil.rmtree(out, ignore_errors=True)
    src = WORK / "src"; shutil.rmtree(src, ignore_errors=True); shutil.copytree(HERE / "windows", src, ignore=shutil.ignore_patterns("bin", "obj"))  # built outside the synced folder
    run(dotnet, "build", src / "Scalpel.csproj", "-c", "Release", "-o", out, "-v", "q", "--nologo", f"-p:Version={version}")
    keep = {"Scalpel.exe", "Scalpel.exe.config", "Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll", "WebView2Loader.dll"}
    loader = next(out.rglob("win-x64/native/WebView2Loader.dll"), None)
    if loader: shutil.copy(loader, out / "WebView2Loader.dll")
    for f in list(out.iterdir()):
        if f.name not in keep: shutil.rmtree(f) if f.is_dir() else f.unlink()
    assert {f.name for f in out.iterdir()} == keep, sorted(f.name for f in out.iterdir())
    for n in APP: (out / "app" / n).parent.mkdir(parents=True, exist_ok=True); shutil.copy(HERE / "app" / n, out / "app" / n)
    (out / "app/version.json").write_text(json.dumps(dict(version=version, repo=repo)) + "\n")
    zipfile.ZipFile(part("python.zip")).extractall(out / "app/python"); zipfile.ZipFile(part("sculta-windows-x86_64.zip")).extractall(out / "app")
    shutil.copy(HERE / "windows/LICENSE-sculta.txt", out / "app/LICENSE-sculta.txt")
    package = DIST / "Scalpel-windows.zip"
    with zipfile.ZipFile(package, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for f in sorted(out.rglob("*")):
            if f.is_file(): z.write(f, f.relative_to(out).as_posix())
    run(dotnet, "build", src / "setup/ScalpelSetup.csproj", "-c", "Release", "-o", WORK / "setup", "-v", "q", "--nologo", f"-p:Version={version}", f"-p:AppZip={package}")
    shutil.copy(WORK / "setup/ScalpelSetup.exe", DIST / "ScalpelSetup.exe")
    for f in (package, DIST / "ScalpelSetup.exe"): print(f.name, round(f.stat().st_size / 1e6, 1), "MB")
    if publish: run("gh", "release", "create", "v" + version, package, DIST / "ScalpelSetup.exe", "--repo", repo, "--title", "Scalpel " + version, "--notes", notes or "Small fixes.")
    (HERE / "app/version.json").write_text(json.dumps(dict(version=version, repo=repo)) + "\n")
    print("Sent version" if publish else "Built version", version)
if __name__ == "__main__": main(sys.argv[1], "--publish" in sys.argv[2:])
