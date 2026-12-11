fn main() {
    println!("cargo:rerun-if-changed=ui/build/icon.ico");
    let mut res = winresource::WindowsResource::new();
    res.set_icon("ui/build/icon.ico")
        .set("FileDescription", "note+")
        .set("ProductName", "note+")
        .set("OriginalFilename", "noteplus.exe");
    res.compile()
        .expect("Run npm run build before compiling the Windows resources.");
}
