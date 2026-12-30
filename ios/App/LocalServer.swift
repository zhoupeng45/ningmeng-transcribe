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

    private func handle(client: Int32) {
        defer { close(client) }
        var buf = [UInt8](repeating: 0, count: 8192)
        let n = recv(client, &buf, buf.count, 0)
        if n <= 0 { return }
        let head = String(decoding: buf[0..<n], as: UTF8.self)
        let firstLine = head.split(separator: "\r\n").first.map(String.init) ?? ""
        let parts = firstLine.split(separator: " ")
        guard parts.count >= 2 else { return }
        let method = parts[0]
        let rawPath = parts[1]
        let path = rawPath.split(separator: "?").first.map(String.init) ?? "/"
        let decoded = path.removingPercentEncoding ?? path

        if method == "GET" {
            serveGET(client: client, path: decoded)
        } else {
            let body = "{\"ok\":true}".data(using: .utf8)!
            sendResponse(client: client, status: 200, type: "application/json; charset=utf-8", data: body)
        }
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
        case 403: reason = "Forbidden"
        case 404: reason = "Not Found"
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
