import Foundation
import ImageIO
import AVFoundation
import AppKit
import CoreImage
import Photos

func emit(_ object: [String: Any]) throws {
    let data = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    print(String(decoding: data, as: UTF8.self))
}
func fail(_ text: String) throws -> Never { throw NSError(domain: "ShelfLocal", code: 1, userInfo: [NSLocalizedDescriptionKey: text]) }
let args = CommandLine.arguments

/// Width, height, date, camera and whether it is a screenshot. Reads headers only, never pixels.
func facts(_ url: URL) -> [String: Any] {
    var out: [String: Any] = [:]
    func text(_ value: Any?) -> String? {
        guard let s = (value as? String)?.trimmingCharacters(in: .whitespacesAndNewlines.union(.controlCharacters)), !s.isEmpty else { return nil }
        return s
    }
    if let source = CGImageSourceCreateWithURL(url as CFURL, nil), CGImageSourceGetCount(source) > 0 {
        guard let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [String: Any] else { return out }
        let turned = ((props[kCGImagePropertyOrientation as String] as? Int) ?? 1) >= 5
        out["width"] = props[(turned ? kCGImagePropertyPixelHeight : kCGImagePropertyPixelWidth) as String]
        out["height"] = props[(turned ? kCGImagePropertyPixelWidth : kCGImagePropertyPixelHeight) as String]
        let tiff = props[kCGImagePropertyTIFFDictionary as String] as? [String: Any]
        let exif = props[kCGImagePropertyExifDictionary as String] as? [String: Any]
        out["make"] = text(tiff?[kCGImagePropertyTIFFMake as String])
        out["model"] = text(tiff?[kCGImagePropertyTIFFModel as String])
        let labels = [text(tiff?[kCGImagePropertyTIFFSoftware as String]), text(exif?[kCGImagePropertyExifUserComment as String])]
        if labels.contains(where: { $0?.lowercased().contains("screenshot") == true }) { out["screenshot"] = true }
        out["date"] = text(exif?[kCGImagePropertyExifDateTimeOriginal as String])
        return out
    }
    let asset = AVURLAsset(url: url)
    if let date = asset.creationDate?.dateValue { out["date"] = ISO8601DateFormatter().string(from: date) }
    for item in asset.metadata {
        if item.identifier == .quickTimeMetadataMake || item.identifier == .quickTimeUserDataMake { out["make"] = text(item.stringValue) }
        if item.identifier == .quickTimeMetadataModel || item.identifier == .quickTimeUserDataModel { out["model"] = text(item.stringValue) }
    }
    return out
}

/// Non-destructive print tone compensation (exposure, shadow lift, highlight recovery, contrast, warmth).
func applyPrintTone(_ cg: CGImage, exposure: Double, shadows: Double, highlights: Double, contrast: Double, warmth: Double) -> CGImage {
    let active = abs(exposure) > 0.001 || abs(shadows) > 0.5 || abs(highlights) > 0.5 || abs(contrast) > 0.5 || abs(warmth) > 0.5
    guard active else { return cg }
    var ci = CIImage(cgImage: cg)
    if abs(exposure) > 0.001, let f = CIFilter(name: "CIExposureAdjust") {
        f.setValue(ci, forKey: kCIInputImageKey)
        f.setValue(min(1.5, max(-1.0, exposure)), forKey: kCIInputEVKey)
        if let out = f.outputImage { ci = out }
    }
    if abs(shadows) > 0.5 || highlights < -0.5, let f = CIFilter(name: "CIHighlightShadowAdjust") {
        f.setValue(ci, forKey: kCIInputImageKey)
        f.setValue(min(1.0, max(0.0, shadows / 100.0)), forKey: "inputShadowAmount")
        // Highlights slider (-100..0): negative recovers bright skies/windows on glossy paper.
        let hl = min(1.0, max(0.3, 1.0 + (min(0.0, highlights) / 140.0)))
        f.setValue(hl, forKey: "inputHighlightAmount")
        if let out = f.outputImage { ci = out }
    }
    if abs(contrast) > 0.5, let f = CIFilter(name: "CIColorControls") {
        f.setValue(ci, forKey: kCIInputImageKey)
        f.setValue(min(1.4, max(0.7, 1.0 + (contrast / 100.0))), forKey: kCIInputContrastKey)
        if let out = f.outputImage { ci = out }
    }
    if abs(warmth) > 0.5, let f = CIFilter(name: "CITemperatureAndTint") {
        f.setValue(ci, forKey: kCIInputImageKey)
        // Raising inputNeutral above target 6500K shifts output warmer (amber); lowering shifts cooler.
        f.setValue(CIVector(x: 6500 + min(30.0, max(-30.0, warmth)) * 45.0, y: 0), forKey: "inputNeutral")
        f.setValue(CIVector(x: 6500, y: 0), forKey: "inputTargetNeutral")
        if let out = f.outputImage { ci = out }
    }
    let opts: [CIContextOption: Any] = CGColorSpace(name: CGColorSpace.sRGB).map { [.workingColorSpace: $0] } ?? [:]
    let ctx = CIContext(options: opts)
    return ctx.createCGImage(ci, from: CGRect(x: 0, y: 0, width: cg.width, height: cg.height)) ?? cg
}

/// A photo laid on a portrait sheet of exactly width × height pixels. Wide photos are turned to fill it.
func sheet(_ url: URL, width: Int, height: Int, x: Double, y: Double, whole: Bool, exposure: Double = 0, shadows: Double = 0, highlights: Double = 0, contrast: Double = 0, warmth: Double = 0) throws -> CGImage {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let rawPhoto = CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: max(width, height) * 2
          ] as CFDictionary) else { try fail("This photo could not be prepared for printing") }
    let photo = applyPrintTone(rawPhoto, exposure: exposure, shadows: shadows, highlights: highlights, contrast: contrast, warmth: warmth)
    let wide = photo.width > photo.height
    let w = Double(wide ? height : width), h = Double(wide ? width : height)
    let pw = Double(photo.width), ph = Double(photo.height)
    let scale = whole ? min(w / pw, h / ph) : max(w / pw, h / ph)
    let dw = pw * scale, dh = ph * scale
    guard let space = CGColorSpace(name: CGColorSpace.sRGB),
          let c = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { try fail("Not enough memory to prepare this photo") }
    c.setFillColor(CGColor(gray: 1, alpha: 1))
    c.fill(CGRect(x: 0, y: 0, width: width, height: height))
    c.interpolationQuality = .high
    if wide { c.translateBy(x: CGFloat(width), y: 0); c.rotate(by: .pi / 2) }
    let fx = whole ? 0.5 : min(1, max(0, x)), fy = whole ? 0.5 : min(1, max(0, y))
    c.draw(photo, in: CGRect(x: (w - dw) * fx, y: (h - dh) * (1 - fy), width: dw, height: dh))
    guard let image = c.makeImage() else { try fail("This photo could not be prepared for printing") }
    return image
}

// Apple Photos. Everything here only reads: nothing is added, changed or removed in the Photos library.
func photosState(ask: Bool) -> String {
    var status = PHPhotoLibrary.authorizationStatus(for: .readWrite)
    if status == .notDetermined && ask {
        let done = DispatchSemaphore(value: 0)
        PHPhotoLibrary.requestAuthorization(for: .readWrite) { status = $0; done.signal() }
        done.wait()
    }
    switch status {
    case .authorized: return "allowed"
    case .limited: return "limited"
    case .notDetermined: return "unasked"
    default: return "denied"
    }
}
func photosAllowed() throws { if !["allowed", "limited"].contains(photosState(ask: false)) { try fail("Shelf doesn't have permission to read Apple Photos") } }
func newestFirst() -> PHFetchOptions {
    let o = PHFetchOptions()
    o.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
    return o
}
func photosIn(_ album: String) throws -> PHFetchResult<PHAsset> {
    if album.isEmpty { return PHAsset.fetchAssets(with: newestFirst()) }
    guard let c = PHAssetCollection.fetchAssetCollections(withLocalIdentifiers: [album], options: nil).firstObject else { try fail("That album is no longer in Apple Photos") }
    return PHAsset.fetchAssets(in: c, options: newestFirst())
}
func original(_ asset: PHAsset) -> PHAssetResource? {
    let all = PHAssetResource.assetResources(for: asset)
    let wanted: [PHAssetResourceType] = asset.mediaType == .video ? [.fullSizeVideo, .video] : [.fullSizePhoto, .photo]
    for type in wanted { if let r = all.first(where: { $0.type == type }) { return r } }
    return nil
}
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
        let properties = facts(url)
        if let source = CGImageSourceCreateWithURL(url as CFURL, nil) {
            cg = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: pixels,
                kCGImageSourceShouldCacheImmediately: true
            ] as CFDictionary)
        }
        if cg == nil {
            let asset = AVURLAsset(url: url)
            let generator = AVAssetImageGenerator(asset: asset)
            generator.appliesPreferredTrackTransform = true
            generator.maximumSize = CGSize(width: pixels, height: pixels)
            cg = try generator.copyCGImage(at: .zero, actualTime: nil)
        }
        guard let image = cg, let output = CGImageDestinationCreateWithURL(URL(fileURLWithPath: args[3]) as CFURL, "public.jpeg" as CFString, 1, nil) else { try fail("No supported preview for this file") }
        CGImageDestinationAddImage(output, image, [kCGImageDestinationLossyCompressionQuality: 0.78] as CFDictionary)
        guard CGImageDestinationFinalize(output) else { try fail("Could not save preview") }
        try emit(properties)
    case "facts":
        // One line of JSON per path, so a file that can't be read never hides the others.
        for path in args[2...] { try autoreleasepool { try emit(facts(URL(fileURLWithPath: path))) } }
    case "print":
        guard args.count >= 9, let w = Int(args[4]), let h = Int(args[5]), let x = Double(args[6]), let y = Double(args[7]) else { try fail("Missing print size") }
        let exposure = args.count > 9 ? (Double(args[9]) ?? 0) : 0
        let shadows = args.count > 10 ? (Double(args[10]) ?? 0) : 0
        let highlights = args.count > 11 ? (Double(args[11]) ?? 0) : 0
        let contrast = args.count > 12 ? (Double(args[12]) ?? 0) : 0
        let warmth = args.count > 13 ? (Double(args[13]) ?? 0) : 0
        let page = try sheet(url, width: w, height: h, x: x, y: y, whole: args[8] == "whole", exposure: exposure, shadows: shadows, highlights: highlights, contrast: contrast, warmth: warmth)
        guard let output = CGImageDestinationCreateWithURL(URL(fileURLWithPath: args[3]) as CFURL, "public.jpeg" as CFString, 1, nil) else { try fail("Could not save the print") }
        CGImageDestinationAddImage(output, page, [kCGImageDestinationLossyCompressionQuality: 0.95, kCGImagePropertyDPIWidth: Double(w) / 4, kCGImagePropertyDPIHeight: Double(h) / 6] as CFDictionary)
        guard CGImageDestinationFinalize(output) else { try fail("Could not save the print") }
        try emit(["width": w, "height": h])
    case "photos-state":
        try emit(["state": photosState(ask: args[2] == "ask")])
    case "photos-albums":
        try photosAllowed()
        var albums: [[String: Any]] = [["id": "", "name": "All photos", "count": PHAsset.fetchAssets(with: nil).count]]
        func add(_ type: PHAssetCollectionType, _ subtype: PHAssetCollectionSubtype) {
            PHAssetCollection.fetchAssetCollections(with: type, subtype: subtype, options: nil).enumerateObjects { c, _, _ in
                let n = PHAsset.fetchAssets(in: c, options: nil).count
                if n > 0 { albums.append(["id": c.localIdentifier, "name": c.localizedTitle ?? "Untitled", "count": n]) }
            }
        }
        add(.smartAlbum, .smartAlbumFavorites)
        add(.album, .any)
        try emit(["albums": albums])
    case "photos-list":
        guard args.count == 4, let offset = Int(args[3]) else { try fail("Missing page") }
        try photosAllowed()
        let found = try photosIn(args[2]), day = ISO8601DateFormatter()
        let items: [[String: Any]] = (offset..<max(offset, min(found.count, offset + 60))).map { i in
            let a = found.object(at: i)
            return ["id": a.localIdentifier, "width": a.pixelWidth, "height": a.pixelHeight, "video": a.mediaType == .video, "date": a.creationDate.map { day.string(from: $0) } ?? ""]
        }
        try emit(["items": items, "total": found.count])
    case "photos-preview":
        guard args.count == 5, let pixels = Double(args[4]) else { try fail("Missing preview destination or size") }
        try photosAllowed()
        guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [args[2]], options: nil).firstObject else { try fail("This photo is no longer in Apple Photos") }
        let options = PHImageRequestOptions()
        options.isSynchronous = true; options.deliveryMode = .highQualityFormat; options.resizeMode = .fast; options.isNetworkAccessAllowed = true
        var image: NSImage?
        PHImageManager.default().requestImage(for: asset, targetSize: CGSize(width: pixels, height: pixels), contentMode: .aspectFit, options: options) { found, _ in image = found }
        guard let cg = image?.cgImage(forProposedRect: nil, context: nil, hints: nil),
              let output = CGImageDestinationCreateWithURL(URL(fileURLWithPath: args[3]) as CFURL, "public.jpeg" as CFString, 1, nil) else { try fail("No preview from Apple Photos") }
        CGImageDestinationAddImage(output, cg, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
        guard CGImageDestinationFinalize(output) else { try fail("Could not save preview") }
        try emit([:])
    case "photos-copy":
        // Writes the original beside, never over, what is already in the folder.
        guard args.count == 4 else { try fail("Missing photo") }
        try photosAllowed()
        guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [args[3]], options: nil).firstObject, let resource = original(asset) else { try fail("This photo is no longer in Apple Photos") }
        let name = resource.originalFilename as NSString, options = PHAssetResourceRequestOptions()
        options.isNetworkAccessAllowed = true
        var target = url.appendingPathComponent(name as String), n = 2
        while FileManager.default.fileExists(atPath: target.path) {
            target = url.appendingPathComponent("\(name.deletingPathExtension) \(n).\(name.pathExtension)"); n += 1
        }
        let part = url.appendingPathComponent(".shelf-\(UUID().uuidString)"), done = DispatchSemaphore(value: 0)
        var problem: Error?
        PHAssetResourceManager.default().writeData(for: resource, toFile: part, options: options) { problem = $0; done.signal() }
        done.wait()
        if let problem { try? FileManager.default.removeItem(at: part); throw problem }
        try FileManager.default.moveItem(at: part, to: target)
        try emit(["path": target.path])
    default: try fail("Unknown operation")
    }
} catch {
    FileHandle.standardError.write(Data(error.localizedDescription.utf8))
    exit(1)
}
