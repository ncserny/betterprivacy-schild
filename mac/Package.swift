// swift-tools-version:5.9
// The Mac app. build.sh builds the Rust core first (../target/release/libschild_core.a) and wraps the result
// into BetterPrivacy.app.
import PackageDescription

let package = Package(
    name: "BetterPrivacy",
    defaultLocalization: "en",
    platforms: [.macOS(.v13)],
    targets: [
        // The C interface of the Rust core (../core/include/schild.h).
        .systemLibrary(name: "CSchild", path: "Sources/CSchild"),
        .target(
            name: "SchildKit",
            dependencies: ["CSchild"],
            path: "Sources/SchildKit",
            linkerSettings: [
                .unsafeFlags(["-L", "../target/release"]),
                .linkedLibrary("schild_core"),
                // what the Rust standard library and its TLS binding need
                .linkedLibrary("iconv"),
                .linkedFramework("Security"),
                .linkedFramework("CoreFoundation"),
            ]
        ),
        .executableTarget(name: "BetterPrivacy", dependencies: ["SchildKit"], path: "Sources/BetterPrivacy"),
        .testTarget(name: "SchildKitTests", dependencies: ["SchildKit"], path: "Tests/SchildKitTests"),
    ]
)
