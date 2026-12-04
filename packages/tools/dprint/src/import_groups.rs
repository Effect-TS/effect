//! Partitions each run of imports into blank-line-separated groups, keeping
//! source order inside a group for the TypeScript plugin to sort.

use std::borrow::Cow;

use oxc_ast::ast::{Comment, CommentKind, ImportDeclaration, Program, Statement};
use oxc_span::GetSpan;

use crate::Edits;

pub fn run(program: &Program, source: &str, groups: &[Vec<String>], newline: &'static str, edits: &mut Edits) {
  let grouper = Grouper {
    source,
    comments: &program.comments,
    groups,
    newline,
  };
  let mut boundary = program
    .directives
    .last()
    .map(|directive| directive.span.end)
    .or(program.hashbang.as_ref().map(|hashbang| hashbang.span.end))
    .unwrap_or(0) as usize;
  let mut imports = Vec::new();
  for statement in &program.body {
    // A run is consecutive imports that bind something.
    if let Statement::ImportDeclaration(import) = statement
      && import.specifiers.as_ref().is_some_and(|specifiers| !specifiers.is_empty())
    {
      imports.push(&**import);
      continue;
    }
    grouper.run(&imports, boundary, edits);
    imports.clear();
    boundary = statement.span().end as usize;
  }
  grouper.run(&imports, boundary, edits);
}

struct Grouper<'s> {
  source: &'s str,
  comments: &'s [Comment],
  groups: &'s [Vec<String>],
  newline: &'static str,
}

struct Chunk {
  start: usize,
  end: usize,
  group: usize,
}

impl Grouper<'_> {
  fn comment_at(&self, offset: usize) -> Option<&Comment> {
    let index = self.comments.binary_search_by_key(&(offset as u32), |comment| comment.span.start).ok()?;
    Some(&self.comments[index])
  }

  /// The end of the line `offset` is on when only comments follow it there.
  fn line_end(&self, mut offset: usize) -> Option<usize> {
    let bytes = self.source.as_bytes();
    loop {
      match bytes.get(offset) {
        None | Some(b'\n') => return Some(offset),
        Some(b'\r') if bytes.get(offset + 1) == Some(&b'\n') => return Some(offset),
        Some(b' ' | b'\t') => offset += 1,
        _ => offset = self.comment_at(offset)?.span.end as usize,
      }
    }
  }

  fn line_start(&self, offset: usize) -> usize {
    self.source[..offset].rfind('\n').map_or(0, |index| index + 1)
  }

  /// Whether `start..end` holds only whitespace and comments.
  fn is_trivia(&self, mut start: usize, end: usize) -> bool {
    while start < end {
      if self.source.as_bytes()[start].is_ascii_whitespace() {
        start += 1;
      } else if let Some(comment) = self.comment_at(start) {
        start = comment.span.end as usize;
      } else {
        return false;
      }
    }
    true
  }

  /// The group whose best pattern has the most literal characters, the earlier
  /// group on a tie.
  fn group(&self, specifier: &str) -> usize {
    let mut best = (0, None);
    for (index, group) in self.groups.iter().enumerate() {
      for pattern in group {
        let literal = pattern.chars().filter(|&char| char != '*').count();
        if best.1.is_none_or(|_| literal > best.0) && matches(pattern, specifier) {
          best = (literal, Some(index));
        }
      }
    }
    best.1.unwrap_or(0)
  }

  fn run(&self, imports: &[&ImportDeclaration], boundary: usize, edits: &mut Edits) {
    let [first, ..] = imports else { return };
    if imports.len() < 2 {
      return;
    }
    let first_start = first.span.start as usize;
    let line_start = self.line_start(first_start);
    // Leave a run alone when an import shares a line with other code.
    if line_start < boundary || !self.is_trivia(line_start, first_start) {
      return;
    }
    // `/// <reference>`, `// @ts-nocheck` and `// @ts-expect-error` look alike
    // and need opposite treatment, so an import under a line comment stays.
    let pinned = self
      .comments
      .iter()
      .rev()
      .find(|comment| comment.span.end as usize <= first_start)
      .is_some_and(|comment| {
        let gap = &self.source[comment.span.end as usize..first_start];
        comment.kind == CommentKind::Line && comment.span.start as usize >= boundary && gap.matches('\n').count() == 1 && gap.trim().is_empty()
      });

    // A comment before the first import on its line, such as a JSX pragma,
    // stays at the top.
    let mut previous_end = if self.source[line_start..first_start].trim().is_empty() {
      line_start
    } else {
      first_start
    };
    let mut chunks = Vec::with_capacity(imports.len());
    for import in imports {
      let import_start = import.span.start as usize;
      let Some(end) = self.line_end(import.span.end as usize) else { return };
      // Comments between the previous import and this one move with it.
      let leading = if chunks.is_empty() {
        import_start
      } else {
        self
          .comments
          .iter()
          .find(|comment| comment.span.start as usize > previous_end)
          .map_or(import_start, |comment| (comment.span.start as usize).min(import_start))
      };
      if leading < previous_end {
        return;
      }
      chunks.push(Chunk {
        start: self.line_start(leading).max(previous_end),
        end,
        group: self.group(import.source.value.as_str().unwrap_or_default()),
      });
      previous_end = end;
    }

    let (start, end) = (chunks[0].start, previous_end);
    let mut order: Vec<&Chunk> = chunks.iter().collect();
    order[usize::from(pinned)..].sort_by_key(|chunk| chunk.group);
    let mut text = String::with_capacity(end - start + chunks.len() * 2);
    for (index, chunk) in order.iter().enumerate() {
      if index > 0 {
        text.push_str(self.newline);
        if order[index - 1].group != chunk.group {
          text.push_str(self.newline);
        }
      }
      text.push_str(&self.source[chunk.start..chunk.end]);
    }
    if text != self.source[start..end] {
      edits.insert(start, (end, Cow::Owned(text)));
    }
  }
}

/// Matches a pattern where `*` stands for any run of characters.
fn matches(pattern: &str, text: &str) -> bool {
  let mut parts = pattern.split('*');
  let Some(mut rest) = text.strip_prefix(parts.next().unwrap_or_default()) else {
    return false;
  };
  let Some(mut part) = parts.next() else { return rest.is_empty() };
  for next in parts {
    let Some(index) = rest.find(part) else { return false };
    rest = &rest[index + part.len()..];
    part = next;
  }
  rest.ends_with(part)
}
