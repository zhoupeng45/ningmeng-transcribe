import Foundation
import AVFoundation

/*
 * HiFiRecorder — 原生高保真单路录音器（iOS）
 *
 * 设计要点：
 * 1) iOS 同一时刻只允许一路麦克风输入，因此由原生 AVAudioEngine 单路采集 48kHz 原始 PCM，
 *    一边流式写临时 PCM 文件（内存恒定，支持长时间录音），一边线性插值降采样到 16kHz
 *    通过回调推给 WebView 里的 tinyASR 做实时识别。音频同源、天然同步。
 * 2) 全程绕开 WebRTC getUserMedia / ScriptProcessorNode 的 voice-processing 管线，
 *    因此拿到的是未经降噪/回声消除/自动增益处理的原始信号，存档为 48kHz/24-bit WAV。
 * 3) WebView 不再请求麦克风权限，系统权限弹窗只在首次录音时出现一次（由系统持久化）。
 * 4) 音频会话不含 .allowBluetoothHFP：戴 AirPods 时麦克风仍走 iPhone 本机（保住 48kHz 无损），
 *    声音播放走蓝牙 A2DP；避免 HFP 把采样率压到 16kHz 并让 iPhone 进入"通话模式"。
 *    若用户确实要用 AirPods 麦克风说话，可显式开启 allowBluetoothMic（此时为 16kHz 有损）。
 */
/// 供 Result 使用的轻量错误类型（Swift 的 String 不遵循 Error）
struct HiFiError: Error {
    let message: String
    init(_ msg: String) { self.message = msg }
}

final class HiFiRecorder {

    /// 推送 16kHz mono Int16 little-endian PCM 的 base64 数据块
    var onPcm16: ((String) -> Void)?
    /// 采样率（实际硬件采样率，通常 48000）
    private(set) var sampleRate: Double = 48000
    /// 本条录音的开始时间（用于按「开始录音时间」命名）
    private(set) var startedAt: Date = Date()
    private(set) var isRecording = false
    private(set) var isPaused = false

    private var engine: AVAudioEngine?
    private var pcmHandle: FileHandle?
    private let pcmPath: URL
    private var sampleCount = 0

    // 降采样状态
    private var resampleIn: [Float] = []
    private var resampleBase = 0
    private var outTotal = 0
    private var tail: Float = 0
    private var pending16 = [Int16]()

    /// 是否允许蓝牙 HFP 作为麦克风输入（默认关闭，以保证原始 48kHz 质量）
    var allowBluetoothMic = false
    /// 蓝牙耳机连接/断开时回调（原生主动推送给前端）
    var onRouteChange: (([String: Any]) -> Void)?

    init(tempDir: URL) {
        try? FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        self.pcmPath = tempDir.appendingPathComponent("nm_rec.pcm")
        NotificationCenter.default.addObserver(
            self, selector: #selector(handleRouteChange(_:)),
            name: AVAudioSession.routeChangeNotification, object: nil)
    }

    deinit { NotificationCenter.default.removeObserver(self) }

    // MARK: - 蓝牙耳机路由检测

    /// 当前是否连接蓝牙耳机、是否使用耳机麦克风、设备名
    func routeInfo() -> [String: Any] {
        let s = AVAudioSession.sharedInstance()
        let outs = s.currentRoute.outputs
        let ins = s.currentRoute.inputs
        let btTypes: Set<AVAudioSession.Port> = [.bluetoothA2DP, .bluetoothHFP, .bluetoothLE]
        let btOut = outs.first { btTypes.contains($0.portType) }
        let btIn = ins.first { btTypes.contains($0.portType) }
        let connected = btOut != nil || btIn != nil
        let name = btOut?.portName ?? btIn?.portName ?? ""
        return ["bluetoothConnected": connected,
                "deviceName": name,
                "bluetoothMic": allowBluetoothMic,
                "outputType": outs.first?.portType.rawValue ?? "",
                "inputType": ins.first?.portType.rawValue ?? ""]
    }

    @objc private func handleRouteChange(_ note: Notification) {
        guard !isRecording else { return } // 录音中不打断当前会话，避免中断采集
        let info = routeInfo()
        DispatchQueue.main.async { [weak self] in
            self?.onRouteChange?(info)
        }
    }

    // MARK: - 音频会话

    /// 激活录音会话：measurement 模式关闭系统 DSP，请求 48kHz 硬件采样率
    func activateRecord() throws {
        let s = AVAudioSession.sharedInstance()
        var opts: AVAudioSession.CategoryOptions = [.defaultToSpeaker, .allowBluetoothA2DP]
        if allowBluetoothMic { opts.insert(.allowBluetoothHFP) }
        try s.setCategory(.playAndRecord, mode: .measurement, options: opts)
        try s.setPreferredSampleRate(48000)
        try s.setPreferredIOBufferDuration(0.005)
        try s.setActive(true)
        sampleRate = s.sampleRate
    }

    /// 激活播放会话：确保从扬声器 / 蓝牙耳机 A2DP 输出，而不是听筒
    /// 注意：.playback 类别不能带 .defaultToSpeaker / .allowBluetoothA2DP 等选项，
    /// 否则 iOS 抛 OSStatus -50 (kAudio_ParamError)。.playback 默认即走扬声器并支持蓝牙 A2DP 输出。
    func activatePlayback() throws {
        let s = AVAudioSession.sharedInstance()
        try? s.setActive(false)
        try s.setCategory(.playback, mode: .default)
        try s.setActive(true)
    }

    /// 空闲时释放音频会话，避免状态栏残留录音/通话指示
    func deactivate() {
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    func audioSessionInfo() -> [String: Any] {
        let s = AVAudioSession.sharedInstance()
        return ["sampleRate": Int(s.sampleRate), "mode": s.mode.rawValue]
    }

    // MARK: - 录制控制

    /// 请求系统麦克风权限并启动录音；返回实际采样率
    func start(completion: @escaping (Result<Double, HiFiError>) -> Void) {
        let s = AVAudioSession.sharedInstance()
        switch s.recordPermission {
        case .granted:
            do { try begin() ; completion(.success(sampleRate)) }
            catch { completion(.failure(HiFiError(error.localizedDescription))) }
        case .denied:
            completion(.failure(HiFiError("麦克风权限已被拒绝，请在「设置 → 柠檬转译」中允许")))
        case .undetermined:
            s.requestRecordPermission { [weak self] ok in
                guard let self = self else { return }
                DispatchQueue.main.async {
                    if !ok { completion(.failure(HiFiError("麦克风权限被拒绝"))); return }
                    do { try self.begin(); completion(.success(self.sampleRate)) }
                    catch { completion(.failure(HiFiError(error.localizedDescription))) }
                }
            }
        @unknown default:
            completion(.failure(HiFiError("未知的麦克风权限状态")))
        }
    }

    private func begin() throws {
        reset()
        try activateRecord()
        let eng = AVAudioEngine()
        let input = eng.inputNode
        let hw = input.outputFormat(forBus: 0)
        sampleRate = hw.sampleRate > 0 ? hw.sampleRate : AVAudioSession.sharedInstance().sampleRate
        startedAt = Date()
        sampleCount = 0
        resampleIn = []
        resampleBase = 0
        outTotal = 0
        tail = 0
        pending16 = []
        try? FileManager.default.removeItem(at: pcmPath)
        // FileHandle(forWritingTo:) 要求文件已存在，必须先创建空文件
        guard FileManager.default.createFile(atPath: pcmPath.path, contents: nil) else {
            throw HiFiError("无法创建录音临时文件 \(pcmPath.lastPathComponent)")
        }
        pcmHandle = try FileHandle(forWritingTo: pcmPath)
        isRecording = true
        isPaused = false

        input.installTap(onBus: 0, bufferSize: 4096, format: hw) { [weak self] buf, _ in
            self?.consume(buf)
        }
        eng.prepare()
        try eng.start()
        engine = eng
    }

    /// 暂停：停止推流与写盘，但保留音频会话与 tap，恢复时无缝继续（不重新弹权限）
    func pause() {
        guard isRecording && !isPaused else { return }
        isPaused = true
        flushPcm16()
    }

    func resume() {
        guard isRecording && isPaused else { return }
        isPaused = false
    }

    /// 停止：拆 tap、关闭引擎与 PCM 文件，补齐最后的 16kHz 数据块
    func stop() {
        guard isRecording else { return }
        isRecording = false
        isPaused = false
        if let eng = engine {
            eng.inputNode.removeTap(onBus: 0)
            eng.stop()
        }
        engine = nil
        try? pcmHandle?.synchronize()
        try? pcmHandle?.close()
        pcmHandle = nil
        flushPcm16()
    }

    /// 丢弃当前录音（清空临时 PCM）
    func reset() {
        stop()
        try? FileManager.default.removeItem(at: pcmPath)
        sampleCount = 0
        resampleIn = []
        resampleBase = 0
        outTotal = 0
        tail = 0
        pending16 = []
    }

    // MARK: - 采集与降采样

    private func consume(_ buf: AVAudioPCMBuffer) {
        guard isRecording && !isPaused, let ch = buf.floatChannelData else { return }
        let frames = Int(buf.frameLength)
        if frames <= 0 { return }
        let count = buf.format.channelCount
        let a = ch[0]
        // 多声道取平均为 mono（iPhone 本机麦克风通常为单声道）
        var mono = [Float](repeating: 0, count: frames)
        if count == 1 {
            mono = Array(UnsafeBufferPointer(start: a, count: frames))
        } else {
            for i in 0..<frames {
                var sum: Float = 0
                for c in 0..<Int(count) { sum += ch[c][i] }
                mono[i] = sum / Float(count)
            }
        }
        // 原始 48kHz PCM 流式落盘（Float32 LE）
        mono.withUnsafeBytes { raw in
            try? pcmHandle?.write(contentsOf: Data(raw))
        }
        sampleCount += frames
        // 累积后按 0.1 秒批量降采样到 16kHz，减少 evaluateJavaScript 次数
        resampleIn.append(contentsOf: mono)
        let ratio = sampleRate / 16000.0
        let batchStart = resampleBase - 1
        let arr = resampleIn
        let lastIdx = batchStart + arr.count - 1
        while Double(outTotal) * ratio <= Double(lastIdx) {
            let pos = Double(outTotal) * ratio - Double(batchStart)
            let i0 = max(0, Int(floor(pos)))
            let frac = pos - Double(i0)
            let v0 = arr[min(i0, arr.count - 1)]
            let v1 = arr[min(i0 + 1, arr.count - 1)]
            let v = v0 + (v1 - v0) * Float(frac)
            let clamped = max(-1, min(1, v))
            pending16.append(Int16(clamped < 0 ? clamped * 32768 : clamped * 32767))
            outTotal += 1
        }
        tail = arr[arr.count - 1]
        let consumed = arr.count - 1
        if consumed > 0 {
            resampleIn.removeFirst(consumed)
            resampleBase += consumed
        }
        if pending16.count >= 1600 { flushPcm16() }
    }

    private func flushPcm16() {
        guard !pending16.isEmpty, let cb = onPcm16 else { return }
        let data = pending16.withUnsafeBytes { Data($0) }
        pending16.removeAll(keepingCapacity: true)
        let b64 = data.base64EncodedString()
        DispatchQueue.main.async { cb(b64) }
    }

    // MARK: - 存档 / 播放

    var duration: Double {
        sampleRate > 0 ? Double(sampleCount) / sampleRate : 0
    }

    var hasAudio: Bool { sampleCount > 0 }

    /// 把临时 PCM 流式编码为 24-bit WAV 写入目标路径（内存恒定）
    func writeWav24(to dest: URL) throws {
        try FileManager.default.createDirectory(at: dest.deletingLastPathComponent(),
                                                withIntermediateDirectories: true)
        try? FileManager.default.removeItem(at: dest)
        guard let reader = try? FileHandle(forReadingFrom: pcmPath) else {
            throw NSError(domain: "hifi", code: 1, userInfo: [NSLocalizedDescriptionKey: "录音数据不存在"])
        }
        defer { try? reader.close() }
        let floatSize = MemoryLayout<Float>.size
        let totalFloats = sampleCount
        let dataBytes = totalFloats * 3
        guard FileManager.default.createFile(atPath: dest.path, contents: nil) else {
            throw NSError(domain: "hifi", code: 2, userInfo: [NSLocalizedDescriptionKey: "无法创建 WAV 文件"])
        }
        let out = try FileHandle(forWritingTo: dest)
        defer { try? out.close() }

        var header = Data()
        func str(_ s: String) { header.append(contentsOf: s.utf8) }
        func u32(_ v: UInt32) {
            header.append(UInt8(v & 0xFF)); header.append(UInt8((v >> 8) & 0xFF))
            header.append(UInt8((v >> 16) & 0xFF)); header.append(UInt8((v >> 24) & 0xFF))
        }
        func u16(_ v: UInt16) { header.append(UInt8(v & 0xFF)); header.append(UInt8((v >> 8) & 0xFF)) }
        str("RIFF"); u32(UInt32(36 + dataBytes)); str("WAVE")
        str("fmt "); u32(16); u16(1); u16(1)
        u32(UInt32(sampleRate)); u32(UInt32(sampleRate) * 3); u16(3); u16(24)
        str("data"); u32(UInt32(dataBytes))
        try out.write(contentsOf: header)

        // 分块读取转换，避免一次性把整段 PCM 载入内存
        let chunkFloats = 1 << 18 // 262144 floats ≈ 1MB
        var remaining = totalFloats
        while remaining > 0 {
            let n = min(remaining, chunkFloats)
            guard let chunk = try? reader.read(upToCount: n * floatSize), chunk.count == n * floatSize else { break }
            var wav = Data(capacity: n * 3)
            chunk.withUnsafeBytes { raw in
                let p = raw.bindMemory(to: Float.self)
                for i in 0..<n {
                    let v = max(-1, min(1, p[i]))
                    let iv = Int32(v < 0 ? v * 8388608 : v * 8388607)
                    wav.append(UInt8(truncatingIfNeeded: iv))
                    wav.append(UInt8(truncatingIfNeeded: iv >> 8))
                    wav.append(UInt8(truncatingIfNeeded: iv >> 16))
                }
            }
            try out.write(contentsOf: wav)
            remaining -= n
        }
        try out.synchronize()
    }

    /// 生成用于原生播放的临时 WAV（24-bit，原始采样率）
    func playbackWavURL() throws -> URL {
        let url = pcmPath.deletingLastPathComponent().appendingPathComponent("nm_playback.wav")
        try writeWav24(to: url)
        return url
    }
}
