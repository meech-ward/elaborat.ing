// swift-tools-version: 6.4
import PackageDescription

let settings: [SwiftSetting] = [.enableUpcomingFeature("ApproachableConcurrency")]

let package = Package(
  name: "WorkspaceKit",
  platforms: [.iOS("16.4"), .macOS(.v13)],
  products: [.library(name: "WorkspaceKit", targets: ["WorkspaceKit"])],
  targets: [
    .target(name: "WorkspaceKit", swiftSettings: settings),
    .testTarget(name: "WorkspaceKitTests", dependencies: ["WorkspaceKit"], swiftSettings: settings),
  ]
)
