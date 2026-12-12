// Cuts the main person out of photos with macOS Vision (the same subject
// lifting as "Copy Subject" in Photos) and saves them as transparent PNGs.
// Runs fully offline. Needs macOS 14 or later.
//
//   swift scripts/desktop/lift-subject.swift in1.jpg out1.png [in2.jpg out2.png ...]
//
// Only the largest subject is kept, so bystanders in the background are dropped.
// Prints "ok <out>" or "fail <in>: <reason>" per pair; exits 0 either way.

import AppKit
import CoreImage
import Vision

let ciContext = CIContext()

func largestInstance(_ obs: VNInstanceMaskObservation, _ handler: VNImageRequestHandler) -> IndexSet {
    var best = IndexSet(), bestArea = -1
    for i in obs.allInstances {
        guard let mask = try? obs.generateScaledMaskForImage(forInstances: IndexSet(integer: i), from: handler) else { continue }
        CVPixelBufferLockBaseAddress(mask, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(mask, .readOnly) }
        let w = CVPixelBufferGetWidth(mask), h = CVPixelBufferGetHeight(mask), row = CVPixelBufferGetBytesPerRow(mask)
        guard let base = CVPixelBufferGetBaseAddress(mask) else { continue }
        var area = 0
        // Mask is one Float32 per pixel; sample every 4th pixel for speed.
        for y in stride(from: 0, to: h, by: 4) {
            let p = (base + y * row).assumingMemoryBound(to: Float32.self)
            for x in stride(from: 0, to: w, by: 4) where p[x] > 0.5 { area += 1 }
        }
        if area > bestArea { bestArea = area; best = IndexSet(integer: i) }
    }
    return best
}

func lift(_ input: String, _ output: String) throws {
    guard let ci = CIImage(contentsOf: URL(fileURLWithPath: input)) else { throw NSError(domain: "lift", code: 1, userInfo: [NSLocalizedDescriptionKey: "unreadable image"]) }
    let request = VNGenerateForegroundInstanceMaskRequest()
    let handler = VNImageRequestHandler(ciImage: ci)
    try handler.perform([request])
    guard let obs = request.results?.first else { throw NSError(domain: "lift", code: 2, userInfo: [NSLocalizedDescriptionKey: "no subject found"]) }
    let instances = largestInstance(obs, handler)
    guard !instances.isEmpty else { throw NSError(domain: "lift", code: 3, userInfo: [NSLocalizedDescriptionKey: "no subject found"]) }
    let masked = try obs.generateMaskedImage(ofInstances: instances, from: handler, croppedToInstancesExtent: false)
    let out = CIImage(cvPixelBuffer: masked)
    guard let cs = CGColorSpace(name: CGColorSpace.sRGB) else { return }
    try ciContext.writePNGRepresentation(of: out, to: URL(fileURLWithPath: output), format: .RGBA8, colorSpace: cs)
}

let args = Array(CommandLine.arguments.dropFirst())
for pair in stride(from: 0, to: args.count - 1, by: 2) {
    let (input, output) = (args[pair], args[pair + 1])
    do { try lift(input, output); print("ok \(output)") }
    catch { print("fail \(input): \(error.localizedDescription)") }
}
