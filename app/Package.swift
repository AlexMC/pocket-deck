// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "PocketDeck",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(name: "PocketDeck", path: "Sources/PocketDeck"),
    ]
)
