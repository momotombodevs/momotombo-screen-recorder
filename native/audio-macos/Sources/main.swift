import Foundation

// Momotombo audio helper (macOS).
//
//   momotombo-audio --extract-audio <video> <out.m4a>
//   momotombo-audio --transcribe <sound.wav> <language|auto> [--download]
//
// Sound of a video added from the computer: if Momotombo's media library cannot decode it (AAC and
// similar), macOS decodes it and writes it again as Opus (or 16-bit PCM) with its own encoder.
// The extraction code is shared with the recording helper (../recorder-macos/.../AudioExtract.swift).
// Captions: the words of a recording and when they are said, recognised on this computer by macOS
// (see Transcript).
// This program records nothing, encodes no video and makes no network requests; with --download it
// asks macOS to fetch its own model of a language. It links only Foundation, AVFoundation,
// CoreMedia and Speech. Answers one JSON line.

let arguments = CommandLine.arguments
if let i = arguments.firstIndex(of: "--extract-audio") {
    guard i + 2 < arguments.count else {
        Output.send(["type": "audio", "error": "usage: --extract-audio <video> <out.m4a>"])
        exit(2)
    }
    exit(AudioExtract.run(input: arguments[i + 1], output: arguments[i + 2]) ? 0 : 1)
}
if let i = arguments.firstIndex(of: "--transcribe") {
    guard i + 2 < arguments.count else {
        Output.send(["type": "transcript", "issue": "failed", "message": "usage: --transcribe <sound.wav> <language|auto> [--download]"])
        exit(2)
    }
    exit(Transcript.run(input: arguments[i + 1], language: arguments[i + 2], download: arguments.contains("--download")))
}
if arguments.contains("--version") {
    Output.send(["type": "version", "version": "0.1.0"])
    exit(0)
}
Output.send(["type": "error", "code": "usage", "message": "--extract-audio <video> <out.m4a> | --transcribe <sound.wav> <language|auto> [--download]"])
exit(64)
