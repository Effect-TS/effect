use dprint_core::configuration::{ConfigKeyMap, GlobalConfiguration};
use dprint_core::generate_plugin_code;
use dprint_core::plugins::{
  CheckConfigUpdatesMessage, ConfigChange, FileMatchingInfo, FormatError, FormatResult, PluginInfo, PluginResolveConfigurationResult, SyncFormatRequest,
  SyncHostFormatRequest, SyncPluginHandler,
};
use oxc_allocator::Allocator;

use crate::Configuration;

struct Handler {
  allocator: Allocator,
}

impl SyncPluginHandler<Configuration> for Handler {
  fn resolve_config(&mut self, config: ConfigKeyMap, _global_config: &GlobalConfiguration) -> PluginResolveConfigurationResult<Configuration> {
    let (config, diagnostics) = crate::resolve_config(config);
    PluginResolveConfigurationResult {
      config,
      diagnostics,
      file_matching: FileMatchingInfo {
        file_extensions: ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"].map(String::from).to_vec(),
        file_names: Vec::new(),
        additive: true,
      },
    }
  }

  fn plugin_info(&mut self) -> PluginInfo {
    PluginInfo {
      name: "@effect/dprint".to_string(),
      // Set by pnpm when it runs the package's build script.
      version: env!("npm_package_version").to_string(),
      config_key: "effect".to_string(),
      help_url: "https://github.com/Effect-TS/effect/tree/main/packages/tools/dprint#readme".to_string(),
      config_schema_url: String::new(),
      update_url: None,
      supports_range_formatting: false,
      skip_stable_format: false,
    }
  }

  fn license_text(&mut self) -> String {
    include_str!("../LICENSE").to_string()
  }

  fn check_config_updates(&self, _message: CheckConfigUpdatesMessage) -> Result<Vec<ConfigChange>, FormatError> {
    Ok(Vec::new())
  }

  fn format(&mut self, request: SyncFormatRequest<Configuration>, _format_with_host: impl FnMut(SyncHostFormatRequest) -> FormatResult) -> FormatResult {
    if request.range.is_some() {
      return Ok(None);
    }
    let Ok(source) = std::str::from_utf8(&request.file_bytes) else {
      return Ok(None);
    };
    let output = crate::format(&self.allocator, request.file_path, source, request.config);
    self.allocator.reset();
    Ok(output.map(String::into_bytes))
  }
}

generate_plugin_code!(
  Handler,
  Handler {
    allocator: Allocator::default()
  }
);
