// tools/pdf-margins.swift — measure a PDF's white margins.
//
//   swiftc -O tools/pdf-margins.swift -o <bin>; <bin> <file.pdf> [png-prefix]
//
// For every page: the paper size, and the white space between the paper's edge and the
// first ink on each side, in inches. Ink is any pixel darker than 245 in any channel at
// 100 dpi, so light gray rules (#ddd) count. Writes a PNG per page when a prefix is given.
// Used by tools/print-check.mjs. Checked 1 November 2026 on a page with known margins
// (0.25, 1.00, 0.50 and 1.50 in): it read them exactly.
import Foundation
import PDFKit
import AppKit

let args = CommandLine.arguments
guard args.count >= 2, let doc = PDFDocument(url: URL(fileURLWithPath: args[1])) else {
  print("cannot open \(args.count >= 2 ? args[1] : "(no file)")"); exit(2)
}
let prefix: String? = args.count > 2 ? args[2] : nil
let dpi: CGFloat = 100
print("\((args[1] as NSString).lastPathComponent): \(doc.pageCount) page(s)")
for i in 0..<doc.pageCount {
  guard let page = doc.page(at: i) else { continue }
  let box = page.bounds(for: .mediaBox)
  let w = Int((box.width / 72 * dpi).rounded()), h = Int((box.height / 72 * dpi).rounded())
  let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                      space: CGColorSpaceCreateDeviceRGB(),
                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
  ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
  ctx.saveGState()
  ctx.scaleBy(x: dpi / 72, y: dpi / 72)
  ctx.translateBy(x: -box.origin.x, y: -box.origin.y)
  page.draw(with: .mediaBox, to: ctx)
  ctx.restoreGState()
  let px = ctx.data!.bindMemory(to: UInt8.self, capacity: w * h * 4)
  var minX = w, minY = h, maxX = -1, maxY = -1
  for y in 0..<h {
    for x in 0..<w {
      let o = (y * w + x) * 4
      if px[o] < 245 || px[o + 1] < 245 || px[o + 2] < 245 {
        if x < minX { minX = x }; if x > maxX { maxX = x }
        if y < minY { minY = y }; if y > maxY { maxY = y }
      }
    }
  }
  let size = String(format: "%.2f x %.2f in", box.width / 72, box.height / 72)
  if maxX < 0 {
    print("  page \(i + 1): \(size), BLANK")
  } else {
    let d = Double(dpi)
    print(String(format: "  page %d: %@, white space  left %.2f  top %.2f  right %.2f  bottom %.2f in",
                 i + 1, size, Double(minX) / d, Double(minY) / d, Double(w - 1 - maxX) / d, Double(h - 1 - maxY) / d))
  }
  if let prefix, let img = ctx.makeImage() {
    let rep = NSBitmapImageRep(cgImage: img)
    try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "\(prefix)-p\(i + 1).png"))
  }
}
