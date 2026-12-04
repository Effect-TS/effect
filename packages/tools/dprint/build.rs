// The plugin reports the npm package version to dprint.
fn main() {
  println!("cargo::rerun-if-changed=package.json");
  let manifest: serde_json::Value = serde_json::from_str(&std::fs::read_to_string("package.json").unwrap()).unwrap();
  println!("cargo::rustc-env=EFFECT_DPRINT_VERSION={}", manifest["version"].as_str().unwrap());
}
