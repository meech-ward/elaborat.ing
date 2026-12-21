import CoreGraphics

/// Active regions in the editor's coordinates. The shared workbench receives
/// the same frames, including negative origins for a partially covered edge.
public struct EditorRegions: Equatable, Sendable {
  public let occlusions: [CGRect]
  public let divisions: [CGRect]

  public init(occlusions: [CGRect] = [], divisions: [CGRect] = []) {
    self.occlusions = occlusions
    self.divisions = divisions
  }

  /// Match foldInsets in mobileGeometry.ts. Keep a continuous document on
  /// the larger side of a hinge. Equal panes prefer the left or upper side.
  public func pane(in bounds: CGRect) -> CGRect {
    var pane = bounds
    for region in divisions where bounds.intersects(region) {
      let segment: CGRect
      if region.height > region.width {
        let left = region.minX - bounds.minX
        let right = bounds.maxX - region.maxX
        segment = bounds.divided(atDistance: max(left, right), from: left >= right ? .minXEdge : .maxXEdge).slice
      }
      else {
        let above = region.minY - bounds.minY
        let below = bounds.maxY - region.maxY
        segment = bounds.divided(atDistance: max(above, below), from: above >= below ? .minYEdge : .maxYEdge).slice
      }
      let next = pane.intersection(segment)
      if !next.isEmpty { pane = next }
    }
    return pane
  }

  /// The margin applies to the whole touch target. Leave a button at its
  /// original edge if the camera is elsewhere, including a central island.
  public func clearOcclusions(_ target: CGRect, within pane: CGRect, fromTop: Bool) -> CGRect {
    var frame = target
    for blocked in occlusions.sorted(by: { fromTop ? $0.minY < $1.minY : $0.maxY > $1.maxY }) {
      guard frame.intersects(blocked) else { continue }
      frame.origin.y = fromTop ? blocked.maxY + 16 : blocked.minY - 16 - frame.height
    }
    return pane.contains(frame) ? frame : target
  }
}
