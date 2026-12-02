fn main() {
    // The Windows icon resource is compiled from `icons/icon.ico` while the
    // build script runs. Without these lines Cargo only re-runs the script for
    // source changes, so regenerating the icon set (tools/make_icon.py) leaves
    // a stale icon embedded in the executable.
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/icon.png");
    println!("cargo:rerun-if-changed=icons/32x32.png");
    println!("cargo:rerun-if-changed=icons/128x128.png");
    println!("cargo:rerun-if-changed=icons/128x128@2x.png");
    println!("cargo:rerun-if-changed=tauri.conf.json");
    tauri_build::build()
}
