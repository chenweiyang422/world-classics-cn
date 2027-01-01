import Foundation
import PDFKit

struct LineBox: Codable {
    let x: Double
    let y: Double
    let h: Double
    let text: String
}

struct PageData: Codable {
    let page: Int
    let width: Double
    let height: Double
    let text: String
    let lines: [LineBox]
}

struct OutlineItem: Codable {
    let title: String
    let page: Int
    let level: Int
}

struct BookRawPDF: Codable {
    let filename: String
    let pageCount: Int
    let outline: [OutlineItem]
    let pages: [PageData]
}

func collectOutline(_ node: PDFOutline, doc: PDFDocument, level: Int, into result: inout [OutlineItem]) {
    if let label = node.label, !label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        var pageNum = 0
        if let dest = node.destination, let page = dest.page {
            pageNum = doc.index(for: page) + 1
        }
        result.append(OutlineItem(title: label.trimmingCharacters(in: .whitespacesAndNewlines), page: pageNum, level: level))
    }
    for i in 0..<node.numberOfChildren {
        if let child = node.child(at: i) {
            collectOutline(child, doc: doc, level: level + 1, into: &result)
        }
    }
}

let dir = "/Users/yang/my projects/translation"
let outPath = "/Users/yang/my projects/translation/platform/data/raw_pdfs.json"
let fm = FileManager.default
let files = try fm.contentsOfDirectory(atPath: dir).filter { $0.hasSuffix(".pdf") }.sorted()

var books: [BookRawPDF] = []
for f in files {
    let path = dir + "/" + f
    guard let doc = PDFDocument(url: URL(fileURLWithPath: path)) else {
        fputs("Failed to open \(f)\n", stderr)
        continue
    }
    var outlineItems: [OutlineItem] = []
    if let root = doc.outlineRoot {
        collectOutline(root, doc: doc, level: 0, into: &outlineItems)
    }
    var pages: [PageData] = []
    for i in 0..<doc.pageCount {
        guard let pg = doc.page(at: i) else { continue }
        let b = pg.bounds(for: .mediaBox)
        let txt = pg.string ?? ""
        var lineBoxes: [LineBox] = []
        if let sel = pg.selection(for: b) {
            // Merge fragments that share the same visual baseline (within 2.5pt vertically, e.g. "[1]" + "【译注】...")
            var rawItems: [(x: Double, y: Double, h: Double, text: String)] = []
            for ln in sel.selectionsByLine() {
                let s = (ln.string ?? "").replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespaces)
                if s.isEmpty { continue }
                let r = ln.bounds(for: pg)
                rawItems.append((x: Double(r.minX), y: Double(r.minY), h: Double(r.height), text: s))
            }
            for item in rawItems {
                if let last = lineBoxes.last, abs(last.y - item.y) <= 2.5 && abs(last.h - item.h) <= 2.5 && item.x > last.x {
                    let merged = LineBox(
                        x: (min(last.x, item.x) * 10).rounded() / 10,
                        y: (last.y * 10).rounded() / 10,
                        h: (max(last.h, item.h) * 10).rounded() / 10,
                        text: last.text + " " + item.text
                    )
                    lineBoxes[lineBoxes.count - 1] = merged
                } else {
                    lineBoxes.append(LineBox(
                        x: (item.x * 10).rounded() / 10,
                        y: (item.y * 10).rounded() / 10,
                        h: (item.h * 10).rounded() / 10,
                        text: item.text
                    ))
                }
            }
        }
        pages.append(PageData(
            page: i + 1,
            width: Double(b.width),
            height: Double(b.height),
            text: txt,
            lines: lineBoxes
        ))
    }
    books.append(BookRawPDF(filename: f, pageCount: doc.pageCount, outline: outlineItems, pages: pages))
    print("Extracted \(f): \(doc.pageCount) pages, \(outlineItems.count) outline items")
}

let encoder = JSONEncoder()
let data = try encoder.encode(books)
try data.write(to: URL(fileURLWithPath: outPath))
print("Wrote \(outPath) (\(data.count) bytes)")
