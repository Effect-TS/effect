use std::path::Path;

use dprint_core::configuration::{ConfigKeyMap, ConfigKeyValue};
use effect_dprint::{Configuration, format, resolve_config};
use oxc_allocator::Allocator;

fn config(json: &[(&str, ConfigKeyValue)]) -> Configuration {
  let (config, diagnostics) = resolve_config(json.iter().cloned().map(|(key, value)| (key.to_string(), value)).collect());
  assert!(
    diagnostics.is_empty(),
    "{}",
    diagnostics.iter().map(|diagnostic| diagnostic.message.as_str()).collect::<Vec<_>>().join(", ")
  );
  config
}

fn format_with(config: &Configuration, input: &str) -> String {
  format(&Allocator::default(), Path::new("file.ts"), input, config).unwrap_or_else(|| input.to_string())
}

fn patterns(groups: &[&[&str]]) -> ConfigKeyValue {
  ConfigKeyValue::Array(
    groups
      .iter()
      .map(|group| ConfigKeyValue::Array(group.iter().map(|pattern| ConfigKeyValue::String(pattern.to_string())).collect()))
      .collect(),
  )
}

#[test]
fn stacks_chains_of_two_or_more_method_calls_and_leaves_the_rest_as_written() {
  let input = r##"const view = h.div.class("a").children(
  Button(h, { onPress }).class(
    BUTTON_CLASS
  ).children("-"),
  h.header.children("x")
)
const steps = scene.fire(a).emitted(b).expect(c)
const joined = h
  .p
  .class("b").children("c")
expect(x).toBe(y)
Effect.gen(f).pipe(g)
const commented = h.div.class( // spacing (
  "a"
).children("b")
const fixed = 1 .toFixed().trim().toString()
const noted = x.a() /* .b */ .b().c()
const first = model.rows.filter(visible)[0].render()
"##;
  let expected = r##"const view = h.div
.class("a")
.children(
  Button(h, { onPress })
.class(BUTTON_CLASS)
.children("-"),
  h.header.children("x")
)
const steps = scene.fire(a)
.emitted(b)
.expect(c)
const joined = h.p
  .class("b")
.children("c")
expect(x).toBe(y)
Effect.gen(f).pipe(g)
const commented = h.div
.class( // spacing (
  "a"
)
.children("b")
const fixed = 1 .toFixed()
.trim()
.toString()
const noted = x.a() /* .b */ .b()
.c()
const first = model.rows
.filter(visible)[0]
.render()
"##;
  assert_eq!(format_with(&Configuration::default(), input), expected);
}

#[test]
fn groups_imports_and_moves_comments_with_them() {
  let input = r##"#!/usr/bin/env node
/**
 * File docs.
 */
import { TellRoom } from "./commands.ts"
// Sibling first in source.
import * as Sibling from "."
import { titlebar } from "../titlebar.ts" // trailing
import type { Race } from "#domain"

import { Array } from "effect"
import * as Fs from "node:fs"
import "./styles.css"
import { b } from "./b.ts"
import { a } from "@scope/a"
const x = 1
"##;
  let expected = r##"#!/usr/bin/env node
/**
 * File docs.
 */
import { Array } from "effect"
import * as Fs from "node:fs"

import type { Race } from "#domain"

import { titlebar } from "../titlebar.ts" // trailing

import { TellRoom } from "./commands.ts"
// Sibling first in source.
import * as Sibling from "."
import "./styles.css"
import { a } from "@scope/a"

import { b } from "./b.ts"
const x = 1
"##;
  assert_eq!(format_with(&config(&[("stackChains", ConfigKeyValue::Bool(false))]), input), expected);
}

#[test]
fn keeps_headers_and_an_import_under_a_line_comment_first() {
  let groups = config(&[]);
  let input = r##"// @ts-expect-error
import { legacy } from "./legacy.ts"
import { Effect } from "effect"
"##;
  let expected = r##"// @ts-expect-error
import { legacy } from "./legacy.ts"

import { Effect } from "effect"
"##;
  assert_eq!(format_with(&groups, input), expected);
  let joined = r##"/// <reference types="node" />
import { Effect } from "effect"
import { local } from "./local.ts"
import { Schema } from "effect"
"##;
  let expected = r##"/// <reference types="node" />
import { Effect } from "effect"
import { Schema } from "effect"

import { local } from "./local.ts"
"##;
  assert_eq!(format_with(&groups, joined), expected);
  let pragma = r##"/* @jsxImportSource preact */ import x from "./x.ts"
import { Effect } from "effect"
"##;
  let expected = r##"/* @jsxImportSource preact */ import { Effect } from "effect"

import x from "./x.ts"
"##;
  assert_eq!(format_with(&groups, pragma), expected);
}

#[test]
fn matches_custom_groups_by_the_most_literal_pattern() {
  let groups = config(&[(
    "importGroups",
    patterns(&[&["@effect/*"], &["*", "r*"], &["effect", "effect/*", "*t"], &["./*"]]),
  )]);
  let input = r##"import { local } from "./local.ts"
import { Effect } from "effect"
import { Array } from "effect/Array"
import { react } from "react"
import { Rpc } from "@effect/rpc"
import { parent } from "../parent.ts"
"##;
  let expected = r##"import { Rpc } from "@effect/rpc"

import { react } from "react"
import { parent } from "../parent.ts"

import { Effect } from "effect"
import { Array } from "effect/Array"

import { local } from "./local.ts"
"##;
  assert_eq!(format_with(&groups, input), expected);
  let groups = config(&[("importGroups", patterns(&[&["*"], &["ab*"], &["*界"]]))]);
  let input = r##"import { b } from "ab界"
import { a } from "a"
import { c } from "c界"
"##;
  let expected = r##"import { a } from "a"

import { b } from "ab界"

import { c } from "c界"
"##;
  assert_eq!(format_with(&groups, input), expected);
}

#[test]
fn leaves_unparseable_files_and_imports_sharing_a_line_unchanged() {
  let groups = config(&[]);
  for shared in [
    "import { b } from \"./b.ts\"; import { a } from \"a\"\n",
    "run(); import { b } from \"./b.ts\"\nimport { a } from \"a\"\n",
  ] {
    assert_eq!(format(&Allocator::default(), Path::new("file.ts"), shared, &groups), None);
  }
  let broken = "import { b } from \"./b.ts\"\nimport { a } from \"a\"\nconst = x.a().b().c()\n";
  assert_eq!(format(&Allocator::default(), Path::new("file.ts"), broken, &groups), None);
}

#[test]
fn reports_invalid_configuration() {
  let map = |entries: Vec<(&str, ConfigKeyValue)>| entries.into_iter().map(|(key, value)| (key.to_string(), value)).collect::<ConfigKeyMap>();
  let properties = |config: ConfigKeyMap| {
    resolve_config(config)
      .1
      .into_iter()
      .map(|diagnostic| diagnostic.property_name)
      .collect::<Vec<_>>()
  };
  assert_eq!(
    properties(map(vec![("importGroups", patterns(&[&["./*"]])), ("sort", ConfigKeyValue::Bool(true))])),
    ["importGroups", "sort"]
  );
}
