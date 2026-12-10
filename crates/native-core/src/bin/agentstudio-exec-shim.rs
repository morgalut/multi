//! Trusted resource-limit shim. Only entered inside the broker's bubblewrap sandbox.
fn main() {
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        let args: Vec<String> = std::env::args().skip(1).collect();
        if agentstudio_native_core::sandbox::shim_main(&args).is_err() {
            eprintln!("agentstudio-exec-shim: isolation or execution check failed");
            std::process::exit(69);
        }
    }
    #[cfg(not(all(target_os = "linux", target_arch = "x86_64")))]
    std::process::exit(69);
}
