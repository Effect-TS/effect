//! A dprint plugin that stacks fluent method chains and groups imports ahead
//! of `dprint-plugin-typescript`.

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::path::Path;

use dprint_core::configuration::{ConfigKeyMap, ConfigKeyValue, ConfigurationDiagnostic, get_unknown_property_diagnostics, get_value};
use oxc_allocator::Allocator;
use oxc_parser::Parser;
use oxc_span::SourceType;

mod import_groups;
#[cfg(target_arch = "wasm32")]
mod plugin;
mod stack_chains;

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Configuration {
  pub stack_chains: bool,
  /// Ordered groups of specifier patterns. Empty turns the pass off.
  pub import_groups: Vec<Vec<String>>,
}

impl Default for Configuration {
  fn default() -> Self {
    Self {
      stack_chains: true,
      import_groups: default_groups(),
    }
  }
}

fn default_groups() -> Vec<Vec<String>> {
  [&["*"][..], &["#*"], &["..", "../*"], &[".", "./*"]]
    .iter()
    .map(|group| group.iter().map(|pattern| pattern.to_string()).collect())
    .collect()
}

pub fn resolve_config(mut config: ConfigKeyMap) -> (Configuration, Vec<ConfigurationDiagnostic>) {
  let mut diagnostics = Vec::new();
  let stack_chains = get_value(&mut config, "stackChains", true, &mut diagnostics);
  let import_groups = match config.shift_remove("importGroups") {
    None | Some(ConfigKeyValue::Null) | Some(ConfigKeyValue::Bool(true)) => Ok(default_groups()),
    Some(ConfigKeyValue::Bool(false)) => Ok(Vec::new()),
    Some(ConfigKeyValue::Array(entries)) => parse_groups(entries),
    Some(_) => Err("Expected a boolean or an array of groups"),
  };
  let import_groups = import_groups.unwrap_or_else(|message| {
    diagnostics.push(ConfigurationDiagnostic {
      property_name: "importGroups".to_string(),
      message: message.to_string(),
    });
    default_groups()
  });
  diagnostics.extend(get_unknown_property_diagnostics(config));
  (Configuration { stack_chains, import_groups }, diagnostics)
}

fn parse_groups(entries: Vec<ConfigKeyValue>) -> Result<Vec<Vec<String>>, &'static str> {
  const MESSAGE: &str = "Expected each group to be a pattern or a non-empty array of patterns";
  let groups = entries
    .into_iter()
    .map(|entry| match entry {
      ConfigKeyValue::String(pattern) => Ok(vec![pattern]),
      ConfigKeyValue::Array(patterns) if !patterns.is_empty() => patterns
        .into_iter()
        .map(|pattern| match pattern {
          ConfigKeyValue::String(pattern) => Ok(pattern),
          _ => Err(MESSAGE),
        })
        .collect(),
      _ => Err(MESSAGE),
    })
    .collect::<Result<Vec<_>, _>>()?;
  if !groups.iter().flatten().any(|pattern| pattern == "*") {
    return Err("Expected a \"*\" pattern so every import has a group");
  }
  Ok(groups)
}

/// Replacements keyed by start offset: `start => (end, text)`. A later edit
/// at the same start replaces an earlier one.
type Edits = BTreeMap<usize, (usize, Cow<'static, str>)>;

/// Formats a file, or returns `None` when nothing changes or the file doesn't
/// parse, leaving the error to the TypeScript plugin.
pub fn format(allocator: &Allocator, path: &Path, source: &str, config: &Configuration) -> Option<String> {
  if !config.stack_chains && config.import_groups.is_empty() {
    return None;
  }
  let source_type = SourceType::from_path(path).ok()?;
  let parsed = Parser::new(allocator, source, source_type).parse();
  if !parsed.diagnostics.is_empty() {
    return None;
  }
  let newline = if source.find('\n').is_some_and(|index| source[..index].ends_with('\r')) {
    "\r\n"
  } else {
    "\n"
  };
  let mut edits = Edits::new();
  if !config.import_groups.is_empty() {
    import_groups::run(&parsed.program, source, &config.import_groups, newline, &mut edits);
  }
  if config.stack_chains {
    stack_chains::run(&parsed.program, source, newline, &mut edits);
  }
  if edits.is_empty() {
    return None;
  }
  let mut output = String::with_capacity(source.len() + edits.len() * 2);
  let mut copied = 0;
  for (start, (end, text)) in edits {
    if start < copied {
      continue;
    }
    output.push_str(&source[copied..start]);
    output.push_str(&text);
    copied = end;
  }
  output.push_str(&source[copied..]);
  (output != source).then_some(output)
}
