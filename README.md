# Scalpel

A window that shows 3D models while your AI builds them. You can lay models out, edit their code, draw around an area and tell the AI what to change there.

Models are written in [sculta](https://github.com/wrong-nebula/sculta), which comes with the Windows version. Scalpel works with Codex, Claude Code and any other program that supports MCP.

## Windows
1. Download `ScalpelSetup.exe` from the newest release and open it.
2. Windows may say it does not know the app, because it is not signed. Choose **More info**, then **Run anyway**.
3. In Scalpel, open **Settings** and press **Connect** next to your AI program. Restart that program.
4. Ask it: "Build a small robot in Scalpel, then wait for my messages."

Models are kept in `Documents\Scalpel`. Updates install by themselves unless you turn that off in Settings.

## Import and clean up
**Models**, then **Import** takes `.glb`, `.obj` and `.stl` files. You can also drop one on the window. **Clean up** saves a copy with fewer triangles. You choose how many to keep and how much detail matters, and your original stays as it is.

## AI team
Several AIs can work on one task: Claude (Claude Code), ChatGPT (Codex), Gemini (Antigravity), Grok, DeepSeek or any service with an OpenAI-style address. One leads and splits up the work, each builds its own models, and they talk in the **Team** tab. Switch them on in **Settings**, **AI team**.

They see pictures of the models and can read the project folder. You can turn that off, or give one full access to your files. Your task, the chat, code and pictures go to the companies behind the AIs you switch on. Keys are kept in `keys.json` in Scalpel's settings folder, as plain text.

**Share my view** lets your connected AI see what you are looking at.

## Cowork
Two people can work in one project, each in their own Scalpel. One presses **Cowork**, then **Start a session**, and sends the code to the other, who enters it and waits to be let in. Both need the same version.

- The guest sees and changes the host's models, layouts, code, messages and team. The host's settings, keys, updates and files outside the project stay closed.
- The guest can share their own AIs with the team. Those run on the guest's computer, with the guest's login, plan or credits. They get text and pictures, but no access to the guest's files.
- While a guest is connected, the host's team AIs have no full file access and no plugins.
- The two windows connect directly and encrypted (WebRTC). The public PeerJS server helps them find each other with the first part of the code. The rest of the code is never sent, and both sides use it to check each other. Some strict networks do not allow a direct connection.
- If both change the same layout at the same moment, the last save wins.

## Mac
Needs Python 3, the Xcode command line tools, and `sculta` and `sculta-mcp` in `~/Library/Application Support/Scalpel/`. Run `mac/install.sh`. The Mac version does not update itself.

## Building the Windows version
`python3 release.py 1.2.3` on a Mac with the .NET SDK. Add `--publish` to put it on GitHub, where installed copies find it.

## Included software
sculta (MIT), three.js (MIT), meshoptimizer (MIT), PeerJS (MIT), Python (PSF licence) and Microsoft WebView2.
