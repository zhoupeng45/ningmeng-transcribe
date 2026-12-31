import Foundation
import Darwin

/*
 * 极简本地 HTTP 服务（仅监听 127.0.0.1）
 * 作用：以标准 http://127.0.0.1:<port>/ 提供打包在 App Bundle 的 web/ 资源，
 *       并注入 COOP/COEP 响应头，使 WebAssembly 多线程、SharedArrayBuffer、
 *       Service Worker 与 getUserMedia 全部可用。
 * 模型文件优先读取用户文档目录（新下载/导入的模型），否则回退内置中文包。
 */
final class LocalServer {
    private var listenFD: Int32 = -1
    private var port: UInt16 = 0
    private var stopFlag = false
    let bundleWeb: URL
    let userDir: URL

    init(bundleWeb: URL, userDir: URL) {
        self.bundleWeb = bundleWeb
        self.userDir = userDir
    }

    var baseURL: String { "http://127.0.0.1:\(port)/" }

    func start() throws {
        listenFD = socket(AF_INET, SOCK_STREAM, 0)
        guard listenFD >= 0 else { throw NSError(domain: "socket", code: 1) }
        var reuse: Int32 = 1
        setsockopt(listenFD, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))
        var addr = sockaddr_in()
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        addr.sin_port = 0
        let bindRet = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
                bind(listenFD, sa, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard bindRet == 0 else { throw NSError(domain: "bind", code: 2) }
        var len = socklen_t(MemoryLayout<sockaddr_in>.size)
        var bound = sockaddr_in()
        let getsockRet = withUnsafeMutablePointer(to: &bound) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
                getsockname(listenFD, sa, &len)
            }
        }
        guard getsockRet == 0 else { throw NSError(domain: "getsockname", code: 3) }
        port = UInt16(bigEndian: bound.sin_port)
        guard listen(listenFD, 16) == 0 else { throw NSError(domain: "listen", code: 4) }

        DispatchQueue.global(qos: .utility).async { [weak self] in
            self?.acceptLoop()
        }
    }

    func stop() {
        stopFlag = true
        if listenFD >= 0 { close(listenFD); listenFD = -1 }
    }

    private func acceptLoop() {
        while !stopFlag {
            let client = accept(listenFD, nil, nil)
            if client < 0 { continue }
            DispatchQueue.global(qos: .utility).async { [weak self] in
                self?.handle(client: client)
            }
        }
    }

    /// 读取完整 HTTP 请求（头部 + Content-Length 指定的请求体）
    private func readRequest(client: Int32) -> (method: String, path: String, body: Data)? {
        var raw = Data()
        var buf = [UInt8](repeating: 0, count: 16384)
        var headerEnd: Range<Data.Index>?
        let sep = Data("\r\n\r\n".utf8)
        while headerEnd == nil {
            let n = recv(client, &buf, buf.count, 0)
            if n <= 0 { break }
            raw.append(contentsOf: buf[0..<n])
            headerEnd = raw.range(of: sep)
            if headerEnd == nil && raw.count > 1_048_576 { return nil }
        }
        guard let he = headerEnd else { return nil }
        let head = String(decoding: raw.subdata(in: raw.startIndex..<he.lowerBound), as: UTF8.self)
        let lines = head.components(separatedBy: "\r\n")
        guard let first = lines.first else { return nil }
        let parts = first.split(separator: " ")
        guard parts.count >= 2 else { return nil }
        let method = String(parts[0])
        let rawPath = String(parts[1])
        var contentLength = 0
        for l in lines.dropFirst() {
            let low = l.lowercased()
            if low.hasPrefix("content-length:") {
                let v = String(l.dropFirst("content-length:".count)).trimmingCharacters(in: .whitespaces)
                contentLength = Int(v) ?? 0
            }
        }
        var body = raw.subdata(in: he.upperBound..<raw.endIndex)
        while body.count < contentLength {
            let n = recv(client, &buf, buf.count, 0)
            if n <= 0 { break }
            body.append(contentsOf: buf[0..<n])
        }
        if contentLength > 0 && body.count > contentLength {
            body = body.subdata(in: 0..<contentLength)
        }
        let path = rawPath.split(separator: "?").first.map(String.init) ?? "/"
        let decoded = path.removingPercentEncoding ?? path
        return (method, decoded, body)
    }

    private func handle(client: Int32) {
        defer { close(client) }
        guard let req = readRequest(client: client) else { return }

        // 原生文件选择器导入的音频：GET /api/import/<文件名>（流式读取，供前端 fetch 成 File）
        if req.path.hasPrefix("/api/import/") {
            let name = String(req.path.dropFirst("/api/import/".count))
            if name.isEmpty || name.contains("/") || name.contains("..") || name.contains("\\") {
                sendStatus(client: client, 403, "forbidden")
            } else {
                let fp = userDir.appendingPathComponent("import").appendingPathComponent(name)
                guard FileManager.default.fileExists(atPath: fp.path),
                      let data = try? Data(contentsOf: fp) else {
                    sendStatus(client: client, 404, "not found")
                    return
                }
                sendResponse(client: client, status: 200, type: "application/octet-stream", data: data)
            }
            return
        }

        if req.path.hasPrefix("/api/audio/") {
            let rel = String(req.path.dropFirst("/api/audio/".count))
            if req.method == "POST" {
                handleAudioWrite(client: client, rel: rel, body: req.body)
            } else if req.method == "GET" {
                serveAudioGET(client: client, rel: rel)
            } else {
                sendStatus(client: client, 405, "method not allowed")
            }
            return
        }

        if req.method == "GET" {
            serveGET(client: client, path: req.path)
        } else {
            let body = "{\"ok\":true}".data(using: .utf8)!
            sendResponse(client: client, status: 200, type: "application/json; charset=utf-8", data: body)
        }
    }

    /// 校验子路径（如 录音/2027-01-01/143205.wav）并解析为 userDir 下的文件 URL
    private func audioURL(rel raw: String) -> URL? {
        let rel = raw.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let segs = rel.split(separator: "/", omittingEmptySubsequences: false).map { String($0) }
        if rel.isEmpty || segs.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." }) { return nil }
        if rel.contains("\\") { return nil }
        let low = rel.lowercased()
        if !low.hasSuffix(".wav") && !low.hasSuffix(".md") { return nil }
        let fp = userDir.appendingPathComponent(rel).standardizedFileURL
        let root = userDir.standardizedFileURL.path
        if !fp.path.hasPrefix(root + "/") { return nil }
        return fp
    }

    private func handleAudioWrite(client: Int32, rel: String, body: Data) {
        guard let fp = audioURL(rel: rel) else { sendStatus(client: client, 400, "bad path"); return }
        do {
            try FileManager.default.createDirectory(at: fp.deletingLastPathComponent(),
                                                    withIntermediateDirectories: true)
            try body.write(to: fp, options: .atomic)
            let ok = "{\"ok\":true}".data(using: .utf8)!
            sendResponse(client: client, status: 200, type: "application/json; charset=utf-8", data: ok)
        } catch {
            sendStatus(client: client, 500, "write failed: \(error.localizedDescription)")
        }
    }

    private func serveAudioGET(client: Int32, rel: String) {
        guard let fp = audioURL(rel: rel), FileManager.default.fileExists(atPath: fp.path),
              let data = try? Data(contentsOf: fp) else {
            sendStatus(client: client, 404, "not found")
            return
        }
        let type = fp.pathExtension.lowercased() == "wav" ? "audio/wav" : "text/plain; charset=utf-8"
        sendResponse(client: client, status: 200, type: type, data: data)
    }

    private func serveGET(client: Int32, path: String) {
        var rel = path == "/" ? "index.html" : String(path.dropFirst())
        if rel.contains("..") { sendStatus(client: client, 403, "forbidden"); return }
        var fileURL: URL?
        if rel.hasPrefix("models/") {
            let name = String(rel.dropFirst("models/".count))
            let userModel = userDir.appendingPathComponent("models").appendingPathComponent(name)
            let builtin = bundleWeb.appendingPathComponent(rel)
            fileURL = FileManager.default.fileExists(atPath: userModel.path) ? userModel : builtin
        } else {
            fileURL = bundleWeb.appendingPathComponent(rel)
        }
        guard let url = fileURL, FileManager.default.fileExists(atPath: url.path),
              let data = try? Data(contentsOf: url) else {
            sendStatus(client: client, 404, "not found: \(rel)")
            return
        }
        sendResponse(client: client, status: 200, type: mime(url.pathExtension), data: data)
    }

    private func mime(_ ext: String) -> String {
        switch ext.lowercased() {
        case "html": return "text/html; charset=utf-8"
        case "js": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "wasm": return "application/wasm"
        case "gz": return "application/gzip"
        case "tzf": return "application/octet-stream"
        case "svg": return "image/svg+xml"
        default: return "application/octet-stream"
        }
    }

    private func sendStatus(client: Int32, _ code: Int, _ text: String = "") {
        let body = text.data(using: .utf8) ?? Data()
        sendResponse(client: client, status: code, type: "text/plain; charset=utf-8", data: body)
    }

    private func sendResponse(client: Int32, status: Int, type: String, data: Data) {
        let reason: String
        switch status {
        case 200: reason = "OK"
        case 400: reason = "Bad Request"
        case 403: reason = "Forbidden"
        case 404: reason = "Not Found"
        case 405: reason = "Method Not Allowed"
        default: reason = "Error"
        }
        var header = "HTTP/1.1 \(status) \(reason)\r\n"
        header += "Content-Type: \(type)\r\n"
        header += "Content-Length: \(data.count)\r\n"
        header += "Cross-Origin-Opener-Policy: same-origin\r\n"
        header += "Cross-Origin-Embedder-Policy: require-corp\r\n"
        header += "Cross-Origin-Resource-Policy: cross-origin\r\n"
        header += "Cache-Control: no-store\r\n"
        header += "Connection: close\r\n\r\n"
        var bytes = Array(header.utf8)
        bytes.append(contentsOf: data)
        bytes.withUnsafeBufferPointer { ptr in
            var sent = 0
            while sent < ptr.count {
                let r = send(client, ptr.baseAddress! + sent, ptr.count - sent, MSG_NOSIGNAL)
                if r <= 0 { break }
                sent += r
            }
        }
    }
}
