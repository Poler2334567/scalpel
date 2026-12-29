// Scalpel: windows showing the model an AI is working on, and layouts. It runs app/serve.py while it is open.
import Cocoa
import WebKit

class App: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, NSWindowDelegate {
    var windows: [NSWindow] = [], titles: [NSKeyValueObservation] = []
    let server = Process()
    let url = URL(string: "http://127.0.0.1:47815/")!

    func applicationDidFinishLaunching(_ note: Notification) {
        let info = Bundle.main.infoDictionary!
        let path = { (key: String) in (info[key] as! String as NSString).expandingTildeInPath } // survives a renamed home folder
        server.executableURL = URL(fileURLWithPath: path("PythonPath"))
        server.arguments = [path("ServerPath")]
        server.terminationHandler = { [weak self] _ in DispatchQueue.main.async { self?.serverStopped() } }
        do { try server.run() } catch { serverStopped() }
        makeMenu()
        openMain()
    }
    var quitting = false
    func serverStopped() { // without this the window just stays white
        if quitting { return }
        let alert = NSAlert()
        alert.messageText = "Scalpel's server stopped"
        alert.informativeText = "The Mac may be blocking Scalpel from your files. Open System Preferences, Security & Privacy, Privacy, Files and Folders, and tick the folder under Scalpel. If it is already ticked, run mac/install.sh again and click OK when the Mac asks."
        alert.runModal()
        NSApp.terminate(nil)
    }
    func openMain() { show(WKWebViewConfiguration(), main: true).load(URLRequest(url: url)) }

    @discardableResult func show(_ config: WKWebViewConfiguration, main: Bool) -> WKWebView {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1240, height: 780), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "Scalpel"
        window.minSize = NSSize(width: 860, height: 560)
        window.isReleasedWhenClosed = false
        window.delegate = self
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        titles.append(web.observe(\.title) { [weak window] web, _ in if let t = web.title, !t.isEmpty { window?.title = t } })
        window.contentView = web
        window.center()
        if main { window.setFrameAutosaveName("Scalpel") }
        else if let front = windows.last { window.setFrameTopLeftPoint(NSPoint(x: front.frame.minX + 40, y: front.frame.maxY - 40)) }
        windows.append(window)
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(web)
        NSApp.activate(ignoringOtherApps: true)
        return web
    }
    // "Open in new window" on the page
    func webView(_ w: WKWebView, createWebViewWith config: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        action.request.url?.host == url.host ? show(config, main: false) : nil
    }
    // the page's "choose a file" button
    func webView(_ w: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel(); panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.begin { completionHandler($0 == .OK ? panel.urls : nil) }
    }
    // the server needs a moment to start
    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { w.load(URLRequest(url: w.url ?? self.url)) }
    }
    func windowWillClose(_ note: Notification) {
        guard let window = note.object as? NSWindow else { return }
        windows.removeAll { $0 == window }
    }
    func applicationShouldHandleReopen(_ a: NSApplication, hasVisibleWindows: Bool) -> Bool { if !hasVisibleWindows { openMain() }; return true }
    func applicationShouldTerminateAfterLastWindowClosed(_ a: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ note: Notification) { quitting = true; if server.isRunning { server.terminate() } }

    func makeMenu() {
        let menu = NSMenu()
        func add(_ title: String, _ items: [(String, Selector, String)]) {
            let item = NSMenuItem(), sub = NSMenu(title: title)
            for (name, action, key) in items { sub.addItem(withTitle: name, action: action, keyEquivalent: key) }
            item.submenu = sub; menu.addItem(item)
        }
        add("Scalpel", [("Quit Scalpel", #selector(NSApplication.terminate(_:)), "q")])
        add("Edit", [("Undo", Selector(("undo:")), "z"), ("Redo", Selector(("redo:")), "Z"), ("Cut", #selector(NSText.cut(_:)), "x"), ("Copy", #selector(NSText.copy(_:)), "c"), ("Paste", #selector(NSText.paste(_:)), "v"), ("Select All", #selector(NSText.selectAll(_:)), "a")])
        add("Window", [("Close", #selector(NSWindow.performClose(_:)), "w"), ("Minimise", #selector(NSWindow.performMiniaturize(_:)), "m")])
        NSApp.mainMenu = menu
    }
}
let delegate = App()
NSApplication.shared.delegate = delegate
NSApplication.shared.setActivationPolicy(.regular)
NSApplication.shared.run()
