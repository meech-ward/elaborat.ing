import UIKit
import WorkspaceKit

final class EditorView: UIView {
  private(set) var regions = EditorRegions()
  var escape: (() -> Bool)?

  override func accessibilityPerformEscape() -> Bool {
    escape?() == true || super.accessibilityPerformEscape()
  }

  override func updateConstraints() {
    // UIKit tracks reads here even when folding leaves the view's bounds unchanged.
    refreshRegions()
    super.updateConstraints()
  }

  func refreshRegions() {
    if #available(iOS 27.1, *) {
      let current = EditorRegions(
        occlusions: reservedRegions(kind: .occlusion).map(\.frame),
        divisions: reservedRegions(kind: .division).map(\.frame)
      )
      if current != regions {
        regions = current
        setNeedsLayout()
      }
    }
  }
}

extension EditorRegions {
  var wire: [[String: Any]] {
    func frames(_ rects: [CGRect], kind: String) -> [[String: Any]] {
      rects.map { ["kind": kind, "x": $0.minX, "y": $0.minY, "width": $0.width, "height": $0.height] }
    }
    return frames(occlusions, kind: "occlusion") + frames(divisions, kind: "division")
  }
}
