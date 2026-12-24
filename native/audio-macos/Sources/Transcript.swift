import AVFoundation
import Foundation
#if compiler(>=6.2)
import Speech
#endif

/// What is said in a WAV file, word by word, with the speech recognition of macOS 26 or later. It
/// runs on this computer. Only `download` fetches something: Apple's model for the language, by macOS.
///
/// Answers {"type":"transcript","words":[{"text","start","end"}]} in seconds of the file, or
/// {"type":"transcript","issue":"unsupported" | "language" | "model" | "failed","message"?}.
enum Transcript {
    static func run(input: String, language: String, download: Bool) -> Int32 {
        let done = DispatchSemaphore(value: 0)
        var answer: [String: Any] = ["issue": "unsupported"]
        Task.detached {
            #if compiler(>=6.2)
            if #available(macOS 26.0, *) {
                do {
                    answer = try await transcribe(URL(fileURLWithPath: input), language, download)
                } catch {
                    answer = ["issue": "failed", "message": String(describing: error)]
                }
            }
            #endif
            done.signal()
        }
        done.wait()
        answer["type"] = "transcript"
        Output.send(answer)
        return answer["issue"] == nil ? 0 : 1
    }

    #if compiler(>=6.2)
    @available(macOS 26.0, *)
    private static func transcribe(_ url: URL, _ language: String, _ download: Bool) async throws -> [String: Any] {
        guard SpeechTranscriber.isAvailable else { return ["issue": "unsupported"] }
        guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: language)) else {
            return ["issue": "language"]
        }
        let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange])
        if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
            guard download else { return ["issue": "model"] }
            try await request.downloadAndInstall()
        }
        let file = try AVAudioFile(forReading: url)
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        let words = Task {
            var words: [[String: Any]] = []
            for try await result in transcriber.results {
                for run in result.text.runs {
                    guard let time = run.audioTimeRange else { continue }
                    let text = String(result.text[run.range].characters).trimmingCharacters(in: .whitespacesAndNewlines)
                    if !text.isEmpty { words.append(["text": text, "start": time.start.seconds, "end": time.end.seconds]) }
                }
            }
            return words
        }
        if let last = try await analyzer.analyzeSequence(from: file) {
            try await analyzer.finalizeAndFinish(through: last)
        } else {
            await analyzer.cancelAndFinishNow()
        }
        return ["words": try await words.value]
    }
    #endif
}
