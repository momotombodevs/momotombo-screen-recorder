import AVFoundation
import Foundation
#if compiler(>=6.2)
import Speech
#endif

/// What is said in a WAV file, word by word, with the speech recognition of macOS 26 or later. It
/// runs on this computer. Only `download` fetches something: Apple's model for the language, by macOS.
///
/// With the language "auto" it is the one of this Mac's languages, Spanish or English that is understood best.
///
/// Answers {"type":"transcript","language","words":[{"text","start","end"}]} in seconds of the file, or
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
    private struct Heard {
        var words: [[String: Any]] = []
        /// Mean confidence, weighted by time: high only in the language that is spoken.
        var confidence = 0.0
    }

    @available(macOS 26.0, *)
    private static func transcribe(_ url: URL, _ language: String, _ download: Bool) async throws -> [String: Any] {
        guard SpeechTranscriber.isAvailable else { return ["issue": "unsupported"] }
        if language != "auto" {
            guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: language)) else {
                return ["issue": "language"]
            }
            guard let heard = try await listen(url, locale, download) else { return ["issue": "model"] }
            return ["words": heard.words, "language": code(locale)]
        }
        // The languages of this Mac and the two of the app: the one understood best is the one spoken.
        var locales: [Locale] = []
        for tag in Locale.preferredLanguages + ["es", "en"] {
            guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: tag)) else { continue }
            if !locales.contains(where: { code($0) == code(locale) }) { locales.append(locale) }
        }
        var best: (heard: Heard, locale: Locale)?
        var missing: [Locale] = []
        func consider(_ locale: Locale, _ download: Bool) async throws {
            guard let heard = try await listen(url, locale, download) else { missing.append(locale); return }
            if heard.confidence > (best?.heard.confidence ?? -1) { best = (heard, locale) }
        }
        for locale in locales { try await consider(locale, false) }
        // Words understood badly may be in a language whose model is not here yet.
        if !missing.isEmpty, (best?.heard.confidence ?? 0) < sureConfidence {
            guard download else { return ["issue": "model"] }
            let wanted = missing
            missing = []
            for locale in wanted { try await consider(locale, true) }
        }
        guard let (heard, locale) = best else { return ["issue": "language"] }
        return ["words": heard.words, "language": code(locale)]
    }

    /// Speech heard in its own language came out at 0.83 or more, in another one at 0.72 or less.
    @available(macOS 26.0, *)
    private static let sureConfidence = 0.78

    private static func code(_ locale: Locale) -> String { String(locale.identifier.prefix { $0 != "_" && $0 != "-" }) }

    /// Nil when macOS does not have its model of the language and may not fetch it.
    @available(macOS 26.0, *)
    private static func listen(_ url: URL, _ locale: Locale, _ download: Bool) async throws -> Heard? {
        let transcriber = SpeechTranscriber(
            locale: locale, transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange, .transcriptionConfidence])
        if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
            guard download else { return nil }
            try await request.downloadAndInstall()
        }
        let file = try AVAudioFile(forReading: url)
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        let results = Task { () -> Heard in
            var heard = Heard()
            var total = 0.0
            for try await result in transcriber.results {
                for run in result.text.runs {
                    guard let time = run.audioTimeRange else { continue }
                    let text = String(result.text[run.range].characters).trimmingCharacters(in: .whitespacesAndNewlines)
                    if text.isEmpty { continue }
                    heard.words.append(["text": text, "start": time.start.seconds, "end": time.end.seconds])
                    heard.confidence += (run.transcriptionConfidence ?? 0) * time.duration.seconds
                    total += time.duration.seconds
                }
            }
            if total > 0 { heard.confidence /= total }
            return heard
        }
        if let last = try await analyzer.analyzeSequence(from: file) {
            try await analyzer.finalizeAndFinish(through: last)
        } else {
            await analyzer.cancelAndFinishNow()
        }
        return try await results.value
    }
    #endif
}
