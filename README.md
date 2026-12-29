# Scalpel

A window that shows 3D models while your AI builds them. You can lay models out, edit their code, draw around an area and tell the AI what to change there.

Models are written in [sculta](https://github.com/wrong-nebula/sculta), which comes with the Windows version. Scalpel works with Codex, Claude Code and any other program that supports MCP.

## Windows
1. Download `ScalpelSetup.exe` from the newest release and open it.
2. Windows may say it does not know the app, because it is not signed. Choose **More info**, then **Run anyway**.
3. In Scalpel, open **Settings** and press **Connect** next to your AI program. Restart that program.
4. Ask it: "Build a small robot in Scalpel, then wait for my messages."

Models are kept in `Documents\Scalpel`. Updates install by themselves unless you turn that off in Settings.

## Mac
Needs Python 3, the Xcode command line tools, and `sculta` and `sculta-mcp` in `~/Library/Application Support/Scalpel/`. Run `mac/install.sh`. The Mac version does not update itself.

## Building the Windows version
`python3 release.py 1.2.3` on a Mac with the .NET SDK. Add `--publish` to put it on GitHub, where installed copies find it.

## Included software
sculta (MIT), three.js (MIT), Python (PSF licence) and Microsoft WebView2.
