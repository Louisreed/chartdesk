// Draws Chartdesk's app icon at every size macOS needs: a dark tile with candlesticks
// and a dashed path to the next stop.
//   swift make_icon.swift && iconutil -c icns AppIcon.iconset -o AppIcon.icns
import Cocoa

func rgb(_ r: Double, _ g: Double, _ b: Double, _ a: Double = 1) -> CGColor {
    CGColor(srgbRed: r, green: g, blue: b, alpha: a)
}

func draw(_ px: Int) -> Data {
    let s = CGFloat(px)
    let cs = CGColorSpace(name: CGColorSpace.sRGB)!
    let ctx = CGContext(data: nil, width: px, height: px, bitsPerComponent: 8, bytesPerRow: 0, space: cs,
                        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    // Tile with the standard macOS margin.
    let inset = s * 0.1
    let tile = CGRect(x: inset, y: inset, width: s - inset * 2, height: s - inset * 2)
    let path = CGPath(roundedRect: tile, cornerWidth: tile.width * 0.225, cornerHeight: tile.width * 0.225, transform: nil)
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -s * 0.012), blur: s * 0.03, color: rgb(0, 0, 0, 0.35))
    ctx.addPath(path)
    ctx.setFillColor(rgb(0.07, 0.08, 0.11))
    ctx.fillPath()
    ctx.restoreGState()
    ctx.saveGState()
    ctx.addPath(path)
    ctx.clip()
    let grad = CGGradient(colorsSpace: cs, colors: [rgb(0.13, 0.15, 0.20), rgb(0.05, 0.06, 0.08)] as CFArray, locations: [0, 1])!
    ctx.drawLinearGradient(grad, start: CGPoint(x: 0, y: tile.maxY), end: CGPoint(x: 0, y: tile.minY), options: [])
    // Faint grid.
    ctx.setStrokeColor(rgb(1, 1, 1, 0.06))
    ctx.setLineWidth(max(1, s * 0.004))
    for i in 1..<4 {
        let y = tile.minY + tile.height * CGFloat(i) / 4
        ctx.move(to: CGPoint(x: tile.minX, y: y)); ctx.addLine(to: CGPoint(x: tile.maxX, y: y))
    }
    ctx.strokePath()
    // Candles: (body low, body high, wick low, wick high, up?) as fractions of the tile.
    let candles: [(Double, Double, Double, Double, Bool)] = [
        (0.30, 0.42, 0.24, 0.47, false),
        (0.26, 0.38, 0.20, 0.43, true),
        (0.36, 0.52, 0.31, 0.57, true),
        (0.44, 0.56, 0.40, 0.61, false),
        (0.46, 0.66, 0.42, 0.71, true)
    ]
    let up = rgb(0.18, 0.75, 0.56)
    let down = rgb(0.90, 0.33, 0.29)
    let step = tile.width * 0.13
    let bodyW = step * 0.56
    for (i, c) in candles.enumerated() {
        let x = tile.minX + tile.width * 0.17 + step * CGFloat(i)
        let color = c.4 ? up : down
        ctx.setStrokeColor(color)
        ctx.setLineWidth(max(1, s * 0.012))
        ctx.move(to: CGPoint(x: x, y: tile.minY + tile.height * c.2))
        ctx.addLine(to: CGPoint(x: x, y: tile.minY + tile.height * c.3))
        ctx.strokePath()
        ctx.setFillColor(color)
        let body = CGRect(x: x - bodyW / 2, y: tile.minY + tile.height * c.0, width: bodyW, height: tile.height * (c.1 - c.0))
        ctx.addPath(CGPath(roundedRect: body, cornerWidth: bodyW * 0.18, cornerHeight: bodyW * 0.18, transform: nil))
        ctx.fillPath()
    }
    // Dashed projection to the next stop, and its level.
    let from = CGPoint(x: tile.minX + tile.width * 0.17 + step * 4, y: tile.minY + tile.height * 0.66)
    let to = CGPoint(x: tile.minX + tile.width * 0.86, y: tile.minY + tile.height * 0.80)
    ctx.setStrokeColor(rgb(0.98, 0.72, 0.25))
    ctx.setLineWidth(max(1, s * 0.016))
    ctx.setLineCap(.round)
    ctx.setLineDash(phase: 0, lengths: [s * 0.03, s * 0.025])
    ctx.move(to: from); ctx.addLine(to: to)
    ctx.strokePath()
    ctx.setLineDash(phase: 0, lengths: [])
    ctx.setStrokeColor(rgb(0.98, 0.72, 0.25, 0.45))
    ctx.setLineWidth(max(1, s * 0.008))
    ctx.move(to: CGPoint(x: tile.minX + tile.width * 0.1, y: to.y)); ctx.addLine(to: CGPoint(x: tile.maxX - tile.width * 0.06, y: to.y))
    ctx.strokePath()
    ctx.setFillColor(rgb(0.98, 0.72, 0.25))
    let r = s * 0.028
    ctx.fillEllipse(in: CGRect(x: to.x - r, y: to.y - r, width: r * 2, height: r * 2))
    ctx.restoreGState()
    let rep = NSBitmapImageRep(cgImage: ctx.makeImage()!)
    return rep.representation(using: .png, properties: [:])!
}

let dir = URL(fileURLWithPath: "AppIcon.iconset")
try? FileManager.default.removeItem(at: dir)
try! FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
for base in [16, 32, 128, 256, 512] {
    try! draw(base).write(to: dir.appendingPathComponent("icon_\(base)x\(base).png"))
    try! draw(base * 2).write(to: dir.appendingPathComponent("icon_\(base)x\(base)@2x.png"))
}
print("Wrote AppIcon.iconset")
