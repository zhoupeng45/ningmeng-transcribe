import UIKit
import WebKit

final class SceneDelegate: UIResponder, UIWindowSceneDelegate, WKScriptMessageHandler {

    var window: UIWindow?
    private var webView: WKWebView?
    private var server: LocalServer?
    private var userDir: URL!
    private var modelsDir: URL!

    func scene(_ scene: UIScene,
               willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        guard let winScene = scene as? UIWindowScene else { return }

        // App 自建文件目录：Documents/柠萌转译/，模型也放这里统一管理
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        userDir = docs.appendingPathComponent("柠萌转译", isDirectory: true)
        modelsDir = userDir.appendingPathComponent("models", isDirectory: true)
        try? FileManager.default.createDirectory(at: userDir, withIntermediateDirectories: true)
        try? FileManager.default.createDirectory(at: modelsDir, withIntermediateDirectories: true)

        // 打包在 App Bundle 的 web 资源
        let bundleWeb = Bundle.main.bundleURL.appendingPathComponent("web", isDirectory: true)
        server = LocalServer(bundleWeb: bundleWeb, userDir: userDir)
        try? server?.start()

        let config = WKWebViewConfiguration()
        let content = WKUserContentController()
        content.add(self, name: "iosBridge")
        config.userContentController = content
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        if #available(iOS 14.0, *) {
            config.defaultWebpagePreferences.allowsContentJavaScript = true
        }

        let wv = WKWebView(frame: .zero, configuration: config)
        wv.translatesAutoresizingMaskIntoConstraints = false
        wv.scrollView.contentInsetAdjustmentBehavior = .automatic
        if let url = URL(string: (server?.baseURL ?? "http://127.0.0.1/") + "index.html") {
            wv.load(URLRequest(url: url))
        }
        webView = wv

        let win = UIWindow(windowScene: winScene)
        let root = UIViewController()
        root.view.backgroundColor = UIColor(red: 0.08, green: 0.09, blue: 0.11, alpha: 1)
        root.view.addSubview(wv)
        NSLayoutConstraint.activate([
            wv.leadingAnchor.constraint(equalTo: root.view.leadingAnchor),
            wv.trailingAnchor.constraint(equalTo: root.view.trailingAnchor),
            wv.topAnchor.constraint(equalTo: root.view.topAnchor),
            wv.bottomAnchor.constraint(equalTo: root.view.bottomAnchor),
        ])
        win.rootViewController = root
        win.makeKeyAndVisible()
        window = win
    }

    // MARK: - 原生文件桥接
    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        guard message.name == "iosBridge",
              let body = message.body as? [String: Any],
              let action = body["action"] as? String,
              let cb = body["callback"] as? String else { return }
        let respond: (Bool, Any) -> Void = { ok, data in
            // 允许顶层字符串/数组等 fragment（readFile 返回纯字符串）
            let json = (try? JSONSerialization.data(withJSONObject: data, options: [.fragmentsAllowed]))
                ?? Data("\"error\"".utf8)
            let s = String(decoding: json, as: UTF8.self)
            let js = "typeof \(cb) === 'function' && \(cb)(\(ok ? "true" : "false"), \(s));"
            DispatchQueue.main.async { [weak self] in
                self?.webView?.evaluateJavaScript(js, completionHandler: nil)
            }
        }
        let safe: (String) -> String = { raw in
            let n = (raw as NSString).lastPathComponent
            return n.replacingOccurrences(of: "/", with: "_")
        }

        switch action {
        case "info":
            respond(true, ["baseDir": "文件/柠萌转译", "kind": "ios"])

        case "listFiles":
            let files = (try? FileManager.default.contentsOfDirectory(atPath: userDir.path)) ?? []
            let md = files.filter { $0.lowercased().hasSuffix(".md") }
            respond(true, md)

        case "readFile":
            let name = safe(body["name"] as? String ?? "")
            let fp = userDir.appendingPathComponent(name)
            let content = (try? String(contentsOf: fp, encoding: .utf8)) ?? ""
            respond(true, content)

        case "saveFile":
            let name = safe(body["name"] as? String ?? "")
            let content = body["content"] as? String ?? ""
            let fp = userDir.appendingPathComponent(name)
            do {
                try content.write(to: fp, atomically: true, encoding: .utf8)
                respond(true, ["ok": true])
            } catch { respond(false, error.localizedDescription) }

        case "deleteFile":
            let name = safe(body["name"] as? String ?? "")
            try? FileManager.default.removeItem(at: userDir.appendingPathComponent(name))
            respond(true, ["ok": true])

        case "importModel":
            let name = safe(body["name"] as? String ?? "")
            let base64 = body["base64"] as? String ?? ""
            guard let data = Data(base64Encoded: base64) else {
                respond(false, "模型数据损坏"); return
            }
            do {
                try data.write(to: modelsDir.appendingPathComponent(name))
                respond(true, ["ok": true])
            } catch { respond(false, error.localizedDescription) }

        default:
            respond(false, "未知操作: \(action)")
        }
    }
}
