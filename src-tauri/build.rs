fn main() {
    println!("cargo:rerun-if-changed=native/Media.swift");
    let output = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("shelf-media");
    let status = std::process::Command::new("/usr/bin/swiftc")
        .args([
            "-O",
            "-module-cache-path",
            "/private/tmp/shelf-swift-cache",
            "native/Media.swift",
            "-o",
        ])
        .arg(&output)
        .status()
        .expect("Swift compiler is required on macOS");
    assert!(status.success(), "Native media helper compilation failed");
    tauri_build::build()
}
