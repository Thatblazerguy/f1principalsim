fn main() {
  // Facts the in-app updater needs about the build it lives in. They are set by
  // scripts/desktop/build.mjs; a plain `tauri build` leaves them empty and the
  // updater then reports that it is not set up.
  for key in ["F1M_PROJECT_DIR", "F1M_BUILD_FINGERPRINT", "F1M_BUILD_COMMIT", "F1M_BUILD_TIME", "F1M_TOOL_PATH"] {
    println!("cargo:rerun-if-env-changed={key}");
    println!("cargo:rustc-env={key}={}", std::env::var(key).unwrap_or_default());
  }
  tauri_build::build()
}
