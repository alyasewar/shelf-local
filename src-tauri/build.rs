fn main() {
    println!("cargo:rerun-if-changed=native/Media.swift");
    println!("cargo:rerun-if-changed=Info.plist");
    let output = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("shelf-media");
    let status = std::process::Command::new("/usr/bin/swiftc")
        .args([
            "-O",
            "-module-cache-path",
            "/private/tmp/shelf-swift-cache",
            "native/Media.swift",
            // macOS reads why Photos access is wanted from the program itself.
            "-Xlinker",
            "-sectcreate",
            "-Xlinker",
            "__TEXT",
            "-Xlinker",
            "__info_plist",
            "-Xlinker",
            "Info.plist",
            "-o",
        ])
        .arg(&output)
        .status()
        .expect("Swift compiler is required on macOS");
    assert!(status.success(), "Native media helper compilation failed");
    tauri_build::build()
}
