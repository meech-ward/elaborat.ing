import SwiftUI
import UIKit

struct CanvasTools: Decodable, Equatable {
  let scope: UUID
  let editable, generated: Bool
  let tool: String
  let undo, redo: Bool
  let selection: UUID?
  let types: [String]
}

/// UIKit owns presentation and hit testing. Every action goes back to the
/// same mounted scene. Selection commands also require the original revision.
final class CanvasPalette: UIView {
  private struct Tool {
    let id, title, symbol: String
    init(_ id: String, _ title: String, _ symbol: String) {
      self.id = id
      self.title = title
      self.symbol = symbol
    }
  }

  private static let shapes = [
    Tool("rectangle", "Rectangle", "rectangle"), Tool("ellipse", "Ellipse", "circle"),
    Tool("diamond", "Diamond", "diamond"), Tool("arrow", "Arrow", "arrow.up.right"),
    Tool("line", "Line", "line.diagonal"),
  ]
  private static let extras = [
    Tool("text", "Text", "textformat"), Tool("image", "Image", "photo"),
    Tool("eraser", "Eraser", "eraser"), Tool("frame", "Frame", "square.dashed"),
    Tool("laser", "Laser pointer", "wand.and.rays"), Tool("library", "Library", "books.vertical"),
    Tool("lock", "Lock current tool", "lock"), Tool("mermaid", "Mermaid diagram", "chart.bar"),
  ]

  private let history = Strip()
  private let tools = Strip()
  private let selection = Strip()
  private var shape = shapes[0]
  private var state: CanvasTools?
  private var buttons: [String: UIButton] = [:]
  var send: ((CanvasTools, String, String?) -> Void)?
  var presentStyle: ((UIViewController) -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    tintColor = .label
    for strip in [tools, history, selection] { addSubview(strip) }
    addInteraction(UILargeContentViewerInteraction())
    add(Tool("hand", "Hand", "hand.raised"), to: tools)
    add(Tool("selection", "Select", "cursorarrow"), to: tools)
    let shapeButton = add(Tool("shape", "Shape", "rectangle"), to: tools)
    shapeButton.accessibilityHint = "Touch and hold to choose a shape"
    shapeButton.accessibilityCustomActions = Self.shapes.map { tool in
      UIAccessibilityCustomAction(name: tool.title) { [weak self] _ in
        self?.choose(tool)
        return self != nil
      }
    }
    add(Tool("freedraw", "Draw", "pencil.tip"), to: tools)
    add(Tool("extras", "More tools", "ellipsis"), to: tools).showsMenuAsPrimaryAction = true
    let fit = add(Tool("fit", "Fit drawing", "viewfinder"), to: tools)
    fit.accessibilityCustomActions = [("Zoom in", "zoom-in"), ("Zoom out", "zoom-out"), ("Reset zoom", "zoom-reset")]
      .map { label, command in
        UIAccessibilityCustomAction(name: label) { [weak self] _ in
          self?.tap(command)
          return self != nil
        }
      }
    add(Tool("undo", "Undo", "arrow.uturn.backward"), to: history)
    add(Tool("redo", "Redo", "arrow.uturn.forward"), to: history)
    add(Tool("style", "Style", "paintpalette"), to: selection)
    add(Tool("duplicate", "Duplicate selection", "plus.square.on.square"), to: selection)
    add(Tool("delete", "Delete selection", "trash"), to: selection).tintColor = .systemRed
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  @discardableResult private func add(_ tool: Tool, to strip: Strip) -> UIButton {
    let button = UIButton(type: .system)
    var style = UIButton.Configuration.plain()
    style.preferredSymbolConfigurationForImage = .init(pointSize: 18, weight: .medium)
    style.image = UIImage(systemName: tool.symbol)
    style.contentInsets = .zero
    style.cornerStyle = .capsule
    button.configuration = style
    button.accessibilityLabel = tool.title
    button.showsLargeContentViewer = true
    button.largeContentTitle = tool.title
    if tool.id != "extras" {
      button.addAction(UIAction { [weak self] _ in self?.tap(tool.id) }, for: .touchUpInside)
    }
    strip.stack.addArrangedSubview(button)
    buttons[tool.id] = button
    return button
  }

  private func tap(_ id: String) {
    guard let state else { return }
    if id == "style" {
      let sheet = UIHostingController(
        rootView: ObjectStyle(types: state.types) { [weak self] property, value in
          self?.send?(state, property, value)
        }
      )
      sheet.modalPresentationStyle = .formSheet
      sheet.sheetPresentationController?.detents = [.medium(), .large()]
      presentStyle?(sheet)
    }
    else {
      send?(state, id == "shape" ? shape.id : id, nil)
    }
  }

  private func choose(_ tool: Tool) {
    if Self.shapes.contains(where: { $0.id == tool.id }) {
      shape = tool
      updateShape()
    }
    tap(tool.id)
  }

  private func menu(_ items: [Tool]) -> UIMenu {
    let scope = state?.scope
    return UIMenu(
      children: items.map { tool in
        UIAction(
          title: tool.title,
          image: UIImage(systemName: tool.symbol),
          state: tool.id == state?.tool ? .on : .off
        ) { [weak self] _ in
          guard let self, state?.scope == scope else { return }
          choose(tool)
        }
      }
    )
  }

  private func updateShape() {
    buttons["shape"]?.configuration?.image = UIImage(systemName: shape.symbol)
    buttons["shape"]?.accessibilityValue = shape.title
    buttons["shape"]?.menu = menu(Self.shapes)
  }

  func apply(_ next: CanvasTools?) {
    guard state != next else { return }
    if next?.scope != state?.scope { shape = Self.shapes[0] }
    state = next
    guard let next else { return }
    history.isHidden = !next.editable
    selection.isHidden = !next.editable || next.selection == nil
    buttons["undo"]?.isEnabled = next.undo
    buttons["redo"]?.isEnabled = next.redo
    for (id, button) in buttons {
      let active = id == "shape" ? shape.id == next.tool : id == next.tool
      button.isSelected = active
      button.tintColor = active ? .systemBlue : id == "delete" ? .systemRed : .label
    }
    updateShape()
    buttons["extras"]?.menu = menu(Self.extras)
    setNeedsLayout()
  }

  func place(in area: CGRect, back: CGRect, exit: CGRect, safe: UIEdgeInsets, hasMode: Bool) {
    guard let state else { return }
    let left = max(area.minX + 14, safe.left) + (hasMode ? 56 : 0)
    let available = exit.minX - left - 8
    for name in ["hand", "selection", "shape", "freedraw", "extras"] {
      buttons[name]?.isHidden = !state.editable
    }
    if available < 272 { buttons["freedraw"]?.isHidden = true }
    if available < 228 { buttons["selection"]?.isHidden = true }
    let hidden = [Tool("selection", "Select", "cursorarrow"), Tool("freedraw", "Draw", "pencil.tip")]
      .filter { buttons[$0.id]?.isHidden == true }
    if buttons["extras"]?.menu?.children.count != Self.extras.count + hidden.count {
      buttons["extras"]?.menu = menu(hidden + Self.extras)
    }
    let count = tools.stack.arrangedSubviews.filter { !$0.isHidden }.count
    let width = min(available, 8 + CGFloat(count) * 48)
    tools.frame = CGRect(x: left, y: exit.minY, width: max(0, width), height: 52)
    selection.frame = CGRect(x: left, y: exit.minY - 60, width: 152, height: 52)
    // On narrow phones the island can occupy the space beside Back.
    let beside = safe.top < 48 || area.width >= 600
    history.frame = CGRect(
      x: beside ? back.maxX + 8 : back.minX,
      y: beside ? back.minY : back.maxY + 8,
      width: 100,
      height: 48
    )
  }

  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    subviews.contains { !$0.isHidden && $0.frame.contains(point) }
  }

  private final class Strip: UIVisualEffectView {
    let stack = UIStackView()
    init() {
      if #available(iOS 26, *) {
        super.init(effect: UIGlassEffect())
      }
      else {
        super.init(effect: UIBlurEffect(style: .systemMaterial))
      }
      clipsToBounds = true
      stack.distribution = .fillEqually
      contentView.addSubview(stack)
    }
    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }
    override func layoutSubviews() {
      super.layoutSubviews()
      layer.cornerRadius = bounds.height / 2
      stack.frame = bounds.insetBy(dx: 4, dy: 0)
    }
  }
}

private struct ObjectStyle: View {
  let types: [String]
  let choose: (String, String) -> Void
  @Environment(\.dismiss) private var dismiss

  private func options(_ title: String, _ property: String, _ values: [(String, String)]) -> some View {
    NavigationLink(title) {
      List(values, id: \.0) { name, value in
        Button {
          choose(property, value)
          dismiss()
        } label: {
          HStack {
            if value.hasPrefix("#"), let rgb = UInt32(value.dropFirst(), radix: 16) {
              Circle().fill(
                Color(
                  red: Double(rgb >> 16) / 255,
                  green: Double((rgb >> 8) & 255) / 255,
                  blue: Double(rgb & 255) / 255
                )
              ).overlay(Circle().stroke(.secondary, lineWidth: 0.5)).frame(width: 22, height: 22)
            }
            Text(name)
          }
        }
      }
      .navigationTitle(title)
      .navigationBarTitleDisplayMode(.inline)
    }
  }

  var body: some View {
    let colors = [
      ("Ink", "#1b1b1f"), ("Red", "#e03131"), ("Blue", "#1971c2"),
      ("Green", "#2f9e44"), ("Violet", "#6741d9"), ("White", "#ffffff"),
    ]
    NavigationStack {
      Form {
        if !types.contains("image") {
          options("Stroke colour", "strokeColor", colors)
          if !types.contains("text") {
            options("Stroke width", "strokeWidth", [("Thin", "1"), ("Medium", "2"), ("Thick", "4")])
            options("Roughness", "roughness", [("Precise", "0"), ("Sketch", "1"), ("Loose", "2")])
          }
          if types.allSatisfy({ ["rectangle", "ellipse", "diamond"].contains($0) }) {
            options("Fill colour", "backgroundColor", [("None", "transparent")] + colors)
          }
        }
        options("Opacity", "opacity", ["25", "50", "75", "100"].map { ($0 + "%", $0) })
        Button("All object properties") {
          choose("properties", "")
          dismiss()
        }
      }
      .navigationTitle("Style")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
      }
    }
  }
}
