import AppKit
import AVFoundation
import CoreGraphics
import Darwin
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

struct CaptureError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
    init(_ message: String) { self.message = message }
}

@available(macOS 15.0, *)
final class RecordingDelegate: NSObject, SCRecordingOutputDelegate, SCStreamDelegate {
    enum Event { case started, finished }
    let events: AsyncThrowingStream<Event, Error>
    let continuation: AsyncThrowingStream<Event, Error>.Continuation

    override init() {
        (events, continuation) = AsyncThrowingStream.makeStream()
        super.init()
    }
    func recordingOutputDidStartRecording(_ recordingOutput: SCRecordingOutput) {
        continuation.yield(.started)
    }
    func recordingOutputDidFinishRecording(_ recordingOutput: SCRecordingOutput) {
        continuation.yield(.finished)
        continuation.finish()
    }
    func recordingOutput(_ recordingOutput: SCRecordingOutput, didFailWithError error: Error) {
        continuation.finish(throwing: error)
    }
    func stream(_ stream: SCStream, didStopWithError error: Error) {
        continuation.finish(throwing: error)
    }
}

@main
struct CaptureWindow {
    static let usage = """
    Capture exactly one Kitty window (macOS 15+, existing screen capture permission required).
      capture-window --title EXACT --output NEW.mp4 [--duration 60] [--ready-file NEW]
      capture-window --title EXACT --screenshot NEW.png
    Duration: integer seconds, 1...90. READY is flushed after recording starts;
    optional ready-file contains READY. Exit 0 means recording finalized / PNG written.
    No permission requests, desktop capture, window launches, or audio capture.
    """

    static func main() async {
        do {
            if CommandLine.arguments.dropFirst().contains("--help") { print(usage); return }
            guard #available(macOS 15.0, *) else { throw CaptureError("Requires macOS 15 or later") }
            try await capture()
        } catch {
            FileHandle.standardError.write(Data("capture-window: \(error.localizedDescription)\n".utf8))
            exit(1)
        }
    }

    @available(macOS 15.0, *)
    @MainActor
    static func capture() async throws {
        var args = Array(CommandLine.arguments.dropFirst())
        var options: [String: String] = [:]
        let allowed: Set<String> = ["--title", "--output", "--duration", "--screenshot", "--ready-file"]
        while !args.isEmpty {
            let key = args.removeFirst()
            guard allowed.contains(key), options[key] == nil, !args.isEmpty else {
                throw CaptureError("Invalid arguments.\n\(usage)")
            }
            options[key] = args.removeFirst()
        }
        guard let title = options["--title"], !title.isEmpty,
              (options["--output"] != nil) != (options["--screenshot"] != nil),
              let duration = Int(options["--duration"] ?? "60"), (1...90).contains(duration),
              options["--screenshot"] == nil || (options["--duration"] == nil && options["--ready-file"] == nil)
        else { throw CaptureError("Expected exact title and one output mode; duration must be 1...90.\n\(usage)") }
        let screenshot = options["--screenshot"] != nil
        let output = URL(fileURLWithPath: options["--screenshot"] ?? options["--output"]!)
        guard output.pathExtension.lowercased() == (screenshot ? "png" : "mp4") else {
            throw CaptureError("Output extension must be \(screenshot ? ".png" : ".mp4")")
        }
        let ready = options["--ready-file"].map { URL(fileURLWithPath: $0) }
        for url in [output, ready].compactMap({ $0 }) {
            guard !FileManager.default.fileExists(atPath: url.path),
                  (try? FileManager.default.destinationOfSymbolicLink(atPath: url.path)) == nil else {
                throw CaptureError("Refusing existing path: \(url.path)")
            }
        }
        guard ready != output else { throw CaptureError("Ready-file must differ from output") }
        guard CGPreflightScreenCaptureAccess() else {
            throw CaptureError("Screen capture permission unavailable; no permission request made")
        }
        let application = NSApplication.shared
        application.setActivationPolicy(.prohibited)
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        let matches = content.windows.filter { $0.title == title }
        guard matches.count == 1, let window = matches.first else {
            throw CaptureError("Expected exactly one on-screen window with exact title; found \(matches.count)")
        }
        guard let owner = window.owningApplication, owner.bundleIdentifier == "net.kovidgoyal.kitty" else {
            throw CaptureError("Exact-title window is not owned by Kitty (net.kovidgoyal.kitty)")
        }
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let config = SCStreamConfiguration()
        let scale = CGFloat(filter.pointPixelScale)
        config.width = max(2, Int((filter.contentRect.width * scale).rounded()) / 2 * 2)
        config.height = max(2, Int((filter.contentRect.height * scale).rounded()) / 2 * 2)
        config.capturesAudio = false
        config.captureMicrophone = false
        config.showsCursor = false
        config.ignoreShadowsSingleWindow = true
        config.includeChildWindows = false
        config.captureResolution = .best
        config.minimumFrameInterval = CMTime(value: 1, timescale: 30)
        FileHandle.standardError.write(Data("Kitty window id=\(window.windowID) pid=\(owner.processID) bundle=\(owner.bundleIdentifier) pixels=\(config.width)x\(config.height) scale=\(scale)\n".utf8))
        if screenshot {
            let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
            let data = NSMutableData()
            guard let destination = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else {
                throw CaptureError("Could not create PNG destination")
            }
            CGImageDestinationAddImage(destination, image, nil)
            guard CGImageDestinationFinalize(destination) else { throw CaptureError("Could not encode PNG") }
            try (data as Data).write(to: output, options: .withoutOverwriting)
            print("SAVED \(output.path)")
            return
        }
        let delegate = RecordingDelegate()
        let stream = SCStream(filter: filter, configuration: config, delegate: delegate)
        let recordingConfig = SCRecordingOutputConfiguration()
        recordingConfig.outputURL = output
        recordingConfig.videoCodecType = .h264
        recordingConfig.outputFileType = .mp4
        let recording = SCRecordingOutput(configuration: recordingConfig, delegate: delegate)
        try stream.addRecordingOutput(recording)
        var stopTask: Task<Void, Never>?
        defer { stopTask?.cancel() }
        do {
            try await stream.startCapture()
            for try await event in delegate.events {
                switch event {
                case .started:
                    if let ready { try Data("READY\n".utf8).write(to: ready, options: .withoutOverwriting) }
                    print("READY")
                    fflush(stdout)
                    stopTask = Task {
                        do {
                            try await Task.sleep(nanoseconds: UInt64(duration) * 1_000_000_000)
                            try await stream.stopCapture()
                        } catch is CancellationError {
                        } catch { delegate.continuation.finish(throwing: error) }
                    }
                case .finished:
                    print("SAVED \(output.path)")
                    return // didFinish, not stopCapture's completion, guarantees file finalization.
                }
            }
            throw CaptureError("Recording ended without finalization")
        } catch {
            try? await stream.stopCapture()
            throw error
        }
    }
}
