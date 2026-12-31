// swift-tools-version:5.9
import PackageDescription

let package = Package(
  name: "MacControl",
  platforms: [.macOS(.v14)],
  targets: [
    .target(name: "ControlCore"),
    .executableTarget(name: "MacControl", dependencies: ["ControlCore"]),
    .executableTarget(name: "ControlChecks", dependencies: ["ControlCore"]),
  ]
)
