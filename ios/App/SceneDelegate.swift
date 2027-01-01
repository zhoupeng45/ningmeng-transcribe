import UIKit
import WebKit
import UniformTypeIdentifiers
import AVFoundation

final class SceneDelegate: UIResponder, UIWindowSceneDelegate, WKScriptMessageHandler, WKUIDelegate, UIDocumentPickerDelegate, AVAudioPlayerDelegate {

    var window: UIWindow?
    private var webView: WKWebView?
    private var server: LocalServer?
    private var userDir: URL!
    private var modelsDir: URL!
    private var hifi: HiFiRecorder!
    private var audioPlayer: AVAudioPlayer?
    // 文件选择器及其回调需要强引用，否则被释放后网页 <input type=file> 会一直挂起
    private var filePicker: UIDocumentPickerViewController?
    private var filePickerCompletion: (([URL]?) -> Void)?
    // 原生桥 pickAudio 的回调（绕开 WKWebView input.files 转换不稳定的问题）
    private var pickAudioRespond: ((Bool, Any) -> Void)?
    // 原生桥 pickFiles 的回调（多选文本文件，如热词 .txt/.md）
    private var pickFilesRespond: ((Bool, Any) -> Void)?

    func scene(_ scene: UIScene,
               willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        guard let winScene = scene as? UIWindowScene else { return }

        // App 自建文件目录：Documents/柠檬转译/，模型也放这里统一管理
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        userDir = docs.appendingPathComponent("柠檬转译", isDirectory: true)
        modelsDir = userDir.appendingPathComponent("models", isDirectory: true)
        try? FileManager.default.createDirectory(at: userDir, withIntermediateDirectories: true)
        try? FileManager.default.createDirectory(at: modelsDir, withIntermediateDirectories: true)

        // 原生高保真录音器：单路采集 48kHz 原始 PCM，降采样 16kHz 推给 WebView 识别
        let tmp = docs.appendingPathComponent("nm_tmp", isDirectory: true)
        hifi = HiFiRecorder(tempDir: tmp)
        hifi.onPcm16 = { [weak self] b64 in
            let js = "window.NM && window.NM.onAudio && window.NM.onAudio('\(b64)');"
            DispatchQueue.main.async { self?.webView?.evaluateJavaScript(js, completionHandler: nil) }
        }
        // 蓝牙耳机戴上/取下时原生主动通知前端，弹出是否切换耳机模式
        hifi.onRouteChange = { [weak self] info in
            guard let self = self,
                  let json = try? JSONSerialization.data(withJSONObject: info, options: []),
                  let s = String(data: json, encoding: .utf8) else { return }
            let js = "window.NM && window.NM.onRouteChange && window.NM.onRouteChange(\(s));"
            DispatchQueue.main.async { self.webView?.evaluateJavaScript(js, completionHandler: nil) }
        }
        // 仅设置类别以启用路由通知，不 setActive(true)，避免启动即占用麦克风/状态栏
        try? AVAudioSession.sharedInstance().setCategory(
            .playAndRecord, mode: .measurement,
            options: [.defaultToSpeaker, .allowBluetoothA2DP])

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
        // 禁用双指捏合缩放：作为原生质感 App，不允许网页式放大缩小破坏布局
        wv.scrollView.pinchGestureRecognizer?.isEnabled = false
        wv.scrollView.minimumZoomScale = 1.0
        wv.scrollView.maximumZoomScale = 1.0
        wv.uiDelegate = self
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

    // MARK: - WKUIDelegate：让 <input type="file"> 能从「文件」App 选取音频/视频
    func webView(_ webView: WKWebView,
                 runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping ([URL]?) -> Void) {
        // 允许任意类型（不按 UTType 过滤），避免部分音频格式被系统灰掉；前端按实际解码能力处理
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [UTType.item], asCopy: true)
        picker.allowsMultipleSelection = parameters.allowsMultipleSelection
        picker.delegate = self
        filePicker = picker
        filePickerCompletion = completionHandler
        window?.rootViewController?.present(picker, animated: true)
    }

    private func importPickedFiles(_ urls: [URL]) -> [[String: Any]] {
        var out: [[String: Any]] = []
        let imp = userDir.appendingPathComponent("import", isDirectory: true)
        try? FileManager.default.createDirectory(at: imp, withIntermediateDirectories: true)
        for (idx, url) in urls.enumerated() {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            var name = url.lastPathComponent
            if name.isEmpty { name = "audio_\(Int(Date().timeIntervalSince1970))_\(idx)" }
            let dest = imp.appendingPathComponent(name)
            do {
                if FileManager.default.fileExists(atPath: dest.path) {
                    try FileManager.default.removeItem(at: dest)
                }
                try FileManager.default.copyItem(at: url, to: dest)
                let enc = name.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? name
                var size = 0
                if let attrs = try? FileManager.default.attributesOfItem(atPath: dest.path),
                   let n = attrs[.size] as? NSNumber {
                    size = n.intValue
                }
                out.append(["name": name,
                            "url": (server?.baseURL ?? "http://127.0.0.1/") + "api/import/\(enc)",
                            "size": size])
            } catch {
                // 复制失败则尝试直接读取原始数据再写入
                if let data = try? Data(contentsOf: url) {
                    try? data.write(to: dest, options: .atomic)
                    let enc = name.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? name
                    out.append(["name": name,
                                "url": (server?.baseURL ?? "http://127.0.0.1/") + "api/import/\(enc)",
                                "size": data.count])
                }
            }
        }
        return out
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        let handler = filePickerCompletion
        let respond = pickAudioRespond
        let filesRespond = pickFilesRespond
        filePickerCompletion = nil
        pickAudioRespond = nil
        pickFilesRespond = nil
        filePicker = nil
        guard !urls.isEmpty else {
            respond?(false, "未选取到文件")
            filesRespond?(false, "未选取到文件")
            handler?(nil)
            return
        }
        let imported = importPickedFiles(urls)
        if let respond = respond {
            // 原生桥路径：把可读的本地服务 URL 交回网页，前端 fetch 成 File
            if let first = imported.first {
                respond(true, first)
            } else {
                respond(false, "无法读取所选文件")
            }
        }
        if let filesRespond = filesRespond {
            // 多选文本文件桥：把全部已导入文件的本地服务 URL 交回网页
            if !imported.isEmpty {
                filesRespond(true, ["files": imported])
            } else {
                filesRespond(false, "无法读取所选文件")
            }
        }
        if let handler = handler {
            // WKUIDelegate 路径兜底：把已导入的本地文件 URL 交回 input.files
            let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("nm_import", isDirectory: true)
            try? FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
            var result: [URL] = []
            for (idx, url) in urls.enumerated() {
                let scoped = url.startAccessingSecurityScopedResource()
                let dest = tmp.appendingPathComponent(url.lastPathComponent.isEmpty ? "audio_\(idx)" : url.lastPathComponent)
                try? FileManager.default.removeItem(at: dest)
                do { try FileManager.default.copyItem(at: url, to: dest); result.append(dest) }
                catch { result.append(url) }
                if scoped { url.stopAccessingSecurityScopedResource() }
            }
            handler(result)
        }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        let handler = filePickerCompletion
        let respond = pickAudioRespond
        let filesRespond = pickFilesRespond
        filePickerCompletion = nil
        pickAudioRespond = nil
        pickFilesRespond = nil
        filePicker = nil
        controller.dismiss(animated: true)
        handler?(nil)
        respond?(true, ["cancelled": true])
        filesRespond?(true, ["cancelled": true])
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
        case "pickAudio":
            // 原生文件选择：直接弹 UIDocumentPicker，选中后由原生读取文件并经本地服务交付前端，
            // 不依赖 WKWebView <input type=file> 的 completionHandler→File 转换
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [UTType.item], asCopy: true)
            picker.allowsMultipleSelection = false
            picker.delegate = self
            filePicker = picker
            pickAudioRespond = respond
            window?.rootViewController?.present(picker, animated: true)

        case "pickFiles":
            // 多选文本文件（热词 .txt/.md）：复用同一 UIDocumentPicker 与本地服务导入链路
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [UTType.item], asCopy: true)
            picker.allowsMultipleSelection = true
            picker.delegate = self
            filePicker = picker
            pickFilesRespond = respond
            window?.rootViewController?.present(picker, animated: true)

        case "info":
            respond(true, ["baseDir": "文件/柠檬转译", "kind": "ios"])

        case "audioInfo":
            respond(true, hifi.audioSessionInfo())

        case "setBluetoothMic":
            hifi.allowBluetoothMic = (body["enabled"] as? Bool) ?? false
            // 前端已限制录音中禁止切换；下次 activateRecord 会按新的 HFP 开关设置会话
            respond(true, ["ok": true, "enabled": hifi.allowBluetoothMic])

        case "audioRoute":
            respond(true, hifi.routeInfo())

        // MARK: 原生高保真录音
        case "recStart":
            audioPlayer?.stop(); audioPlayer = nil
            hifi.start { result in
                switch result {
                case .success(let rate):
                    respond(true, ["sampleRate": Int(rate), "startedAt": self.iso(self.hifi.startedAt)])
                case .failure(let err):
                    respond(false, err.message)
                }
            }

        case "recPause":
            hifi.pause()
            respond(true, ["ok": true, "paused": true])

        case "recResume":
            hifi.resume()
            respond(true, ["ok": true, "paused": false])

        case "recStop":
            hifi.stop()
            respond(true, ["sampleRate": Int(hifi.sampleRate),
                           "duration": hifi.duration,
                           "startedAt": self.iso(hifi.startedAt),
                           "hasAudio": hifi.hasAudio])

        case "recDiscard":
            hifi.reset()
            hifi.deactivate()
            respond(true, ["ok": true])

        case "recSave":
            // 按开始录音时间命名：录音/YYYY-MM-DD/HHMMSS.wav，重复保存即覆盖
            let d = hifi.startedAt
            let dateStr = self.dateStr(d)
            let hhmmss = self.timeStr(d)
            let rel = "录音/\(dateStr)/\(hhmmss).wav"
            let dest = userDir.appendingPathComponent(rel)
            do {
                try hifi.writeWav24(to: dest)
                let attrs = try? FileManager.default.attributesOfItem(atPath: dest.path)
                let size = (attrs?[.size] as? NSNumber)?.intValue ?? 0
                respond(true, ["rel": rel,
                               "spec": "\(Int(hifi.sampleRate))Hz/24-bit 无损",
                               "size": size,
                               "duration": hifi.duration])
            } catch {
                respond(false, "保存录音失败：" + error.localizedDescription)
            }

        case "recPlay":
            // 用原生 AVAudioPlayer 播放原始 24-bit 高保真档，切换 .playback 确保从扬声器/耳机输出
            do {
                try hifi.activatePlayback()
                let url = try hifi.playbackWavURL()
                let p = try AVAudioPlayer(contentsOf: url)
                p.delegate = self
                p.prepareToPlay()
                audioPlayer = p
                p.play()
                respond(true, ["ok": true, "duration": p.duration, "sampleRate": Int(hifi.sampleRate)])
            } catch {
                hifi.deactivate()
                respond(false, "播放失败：" + error.localizedDescription)
            }

        case "recStopPlay":
            audioPlayer?.stop()
            audioPlayer = nil
            hifi.deactivate()
            respond(true, ["ok": true])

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

    // MARK: - 时间格式化 & 播放代理
    private func pad2(_ n: Int) -> String { String(format: "%02d", n) }
    private func dateStr(_ d: Date) -> String {
        let cal = Calendar.current
        return "\(cal.component(.year, from: d))-\(pad2(cal.component(.month, from: d)))-\(pad2(cal.component(.day, from: d)))"
    }
    private func timeStr(_ d: Date) -> String {
        let cal = Calendar.current
        return "\(pad2(cal.component(.hour, from: d)))\(pad2(cal.component(.minute, from: d)))\(pad2(cal.component(.second, from: d)))"
    }
    private func iso(_ d: Date) -> String {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd HH:mm:ss"
        f.timeZone = TimeZone.current
        return f.string(from: d)
    }

    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        audioPlayer = nil
        hifi.deactivate()
    }
}
