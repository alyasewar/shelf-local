import Foundation
import ImageIO
import AVFoundation
import AppKit

func emit(_ object: [String: Any]) throws {
    let data = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    print(String(decoding: data, as: UTF8.self))
}
func fail(_ text: String) throws -> Never { throw NSError(domain: "ShelfLocal", code: 1, userInfo: [NSLocalizedDescriptionKey: text]) }
let args = CommandLine.arguments
 do {
    guard args.count >= 3 else { try fail("Missing arguments") }
    let url = URL(fileURLWithPath: args[2])
    switch args[1] {
    case "volume":
        let values = try url.resourceValues(forKeys: [.volumeUUIDStringKey, .volumeURLKey, .volumeAvailableCapacityKey])
        guard let uuid = values.volumeUUIDString, let root = values.volume else { try fail("Cannot identify this volume") }
        try emit(["uuid": uuid, "mount": root.path, "available": values.volumeAvailableCapacity ?? 0])
    case "publish":
        guard args.count == 4 else { try fail("Missing destination") }
        let destination = URL(fileURLWithPath: args[3])
        try FileManager.default.moveItem(at: url, to: destination)
        try emit(["destination": destination.path])
    case "trash":
        var destination: NSURL?
        try FileManager.default.trashItem(at: url, resultingItemURL: &destination)
        try emit(["destination": destination?.path ?? "Trash"])
    case "preview":
        guard args.count == 5, let pixels = Int(args[4]) else { try fail("Missing preview destination or size") }
        var cg: CGImage?
        var properties: [String: Any] = [:]
        if let source = CGImageSourceCreateWithURL(url as CFURL, nil) {
            cg = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: pixels,
                kCGImageSourceShouldCacheImmediately: true
            ] as CFDictionary)
            if let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [String: Any] {
                properties["width"] = props[kCGImagePropertyPixelWidth as String]
                properties["height"] = props[kCGImagePropertyPixelHeight as String]
                if let tiff = props[kCGImagePropertyTIFFDictionary as String] as? [String: Any],
                   let software = tiff[kCGImagePropertyTIFFSoftware as String] as? String {
                    properties["screenshot"] = software.lowercased().contains("screenshot")
                }
                if let exif = props[kCGImagePropertyExifDictionary as String] as? [String: Any] {
                    properties["date"] = exif[kCGImagePropertyExifDateTimeOriginal as String]
                }
            }
        }
        if cg == nil {
            let asset = AVURLAsset(url: url)
            if let date = asset.creationDate?.dateValue { properties["date"] = ISO8601DateFormatter().string(from: date) }
            let generator = AVAssetImageGenerator(asset: asset)
            generator.appliesPreferredTrackTransform = true
            generator.maximumSize = CGSize(width: pixels, height: pixels)
            cg = try generator.copyCGImage(at: .zero, actualTime: nil)
        }
        guard let image = cg, let output = CGImageDestinationCreateWithURL(URL(fileURLWithPath: args[3]) as CFURL, "public.jpeg" as CFString, 1, nil) else { try fail("No supported preview for this file") }
        CGImageDestinationAddImage(output, image, [kCGImageDestinationLossyCompressionQuality: 0.78] as CFDictionary)
        guard CGImageDestinationFinalize(output) else { try fail("Could not save preview") }
        try emit(properties)
    default: try fail("Unknown operation")
    }
} catch {
    FileHandle.standardError.write(Data(error.localizedDescription.utf8))
    exit(1)
}
