// Renders the macOS app icon (1024px): the F1P logo on a dark rounded square.
// Usage: swift scripts/desktop/make-icon.swift public/favicon.png src-tauri/app-icon.png
import AppKit

let args = CommandLine.arguments
let logo = NSImage(contentsOfFile: args[1])!
let size = 1024
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8,
                           samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                           colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)

// macOS icon grid: 824px body inset 100px, ~185px corner radius.
let body = NSRect(x: 100, y: 100, width: 824, height: 824)
let path = NSBezierPath(roundedRect: body, xRadius: 185, yRadius: 185)
NSGradient(starting: NSColor(calibratedRed: 0.13, green: 0.13, blue: 0.15, alpha: 1),
           ending: NSColor(calibratedRed: 0.03, green: 0.03, blue: 0.035, alpha: 1))!.draw(in: path, angle: -90)
NSColor(calibratedWhite: 1, alpha: 0.08).setStroke()
path.lineWidth = 4
path.stroke()

// Racing-red stripe along the bottom edge.
NSGraphicsContext.current?.saveGraphicsState()
path.addClip()
NSColor(calibratedRed: 0.882, green: 0.024, blue: 0, alpha: 1).setFill()
NSRect(x: 100, y: 100, width: 824, height: 36).fill()
NSGraphicsContext.current?.restoreGraphicsState()

logo.draw(in: NSRect(x: 197, y: 207, width: 630, height: 630))
NSGraphicsContext.restoreGraphicsState()
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: args[2]))
