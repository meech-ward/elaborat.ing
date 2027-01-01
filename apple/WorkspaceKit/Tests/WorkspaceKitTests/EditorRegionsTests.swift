import CoreGraphics
import Testing
import WorkspaceKit

struct EditorRegionsTests {
  @Test func divisionTracksTheSamePaneAsTheSharedEditor() {
    let wide = CGRect(x: 0, y: 0, width: 900, height: 620)
    let tall = CGRect(x: 0, y: 0, width: 620, height: 900)
    let vertical = CGRect(x: 430, y: 0, width: 40, height: 620)
    let horizontal = CGRect(x: 0, y: 430, width: 620, height: 40)
    let folds = EditorRegions(divisions: [vertical])
    #expect(folds.pane(in: wide) == CGRect(x: 0, y: 0, width: 430, height: 620))
    let turns = EditorRegions(divisions: [horizontal])
    #expect(turns.pane(in: tall) == CGRect(x: 0, y: 0, width: 620, height: 430))
    let right = EditorRegions(divisions: [vertical.offsetBy(dx: -30, dy: 0)])
    #expect(right.pane(in: wide) == CGRect(x: 440, y: 0, width: 460, height: 620))
    let lower = EditorRegions(divisions: [horizontal.offsetBy(dx: 0, dy: -30)])
    #expect(lower.pane(in: tall) == CGRect(x: 0, y: 440, width: 620, height: 460))
    #expect(EditorRegions().pane(in: wide) == wide)
  }

  @Test func centralIslandLeavesBothCornersReachable() {
    let bounds = CGRect(x: 0, y: 0, width: 393, height: 830)
    let island = CGRect(x: 130, y: 0, width: 133, height: 59)
    let regions = EditorRegions(occlusions: [island])
    for x in [20, 325] {
      let control = CGRect(x: x, y: 20, width: 48, height: 48)
      #expect(regions.clearOcclusions(control, within: bounds, fromTop: true) == control)
    }
  }

  @Test func onlyOverlappingTargetsMoveOnRotation() {
    let panel = CGRect(x: 0, y: 0, width: 466, height: 678)
    let camera = CGRect(x: 405, y: -4, width: 65, height: 55)
    let more = CGRect(x: 398, y: 20, width: 48, height: 48)
    let exit = CGRect(x: 402, y: 614, width: 48, height: 48)
    let upper = EditorRegions(occlusions: [camera])
    let lower = EditorRegions(occlusions: [camera.offsetBy(dx: 0, dy: 630)])
    #expect(upper.clearOcclusions(more, within: panel, fromTop: true).minY == 67)
    #expect(upper.clearOcclusions(exit, within: panel, fromTop: false) == exit)
    #expect(lower.clearOcclusions(more, within: panel, fromTop: true) == more)
    #expect(lower.clearOcclusions(exit, within: panel, fromTop: false).maxY == 610)
  }
}
