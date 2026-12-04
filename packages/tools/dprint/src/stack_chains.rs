//! Stacks method chains: the start of a chain stays on the first line and each
//! method call after it starts its own line.

use std::borrow::Cow;
use std::collections::HashSet;

use oxc_ast::ast::{Argument, CallExpression, Expression, MemberExpression, Program};
use oxc_ast_visit::{Visit, walk};
use oxc_span::{GetSpan, Span};

use crate::Edits;

pub fn run(program: &Program, source: &str, newline: &'static str, edits: &mut Edits) {
  let mut stacker = Stacker {
    source,
    newline,
    edits,
    inner: HashSet::new(),
    stacked: HashSet::new(),
    chain_calls: Vec::new(),
    breaks: Vec::new(),
  };
  stacker.visit_program(program);
  stacker.finish();
}

#[derive(Clone, Copy)]
enum Link<'x, 'a> {
  Call(&'x CallExpression<'a>),
  Member { object: Span, property: u32, computed: bool },
}

/// A call in a stacked chain, kept to put its arguments back on one line.
struct ChainCall {
  /// Where to look for the opening parenthesis.
  callee_end: usize,
  arguments: Vec<Span>,
  end: usize,
}

struct Stacker<'s> {
  source: &'s str,
  newline: &'static str,
  edits: &'s mut Edits,
  /// Links of chains already visited from their outermost node.
  inner: HashSet<Span>,
  stacked: HashSet<Span>,
  chain_calls: Vec<ChainCall>,
  /// Calls that take a stacked chain: `(callee end, first argument start, last argument end, end)`.
  breaks: Vec<(usize, usize, usize, usize)>,
}

fn member_link<'x, 'a>(member: &'x MemberExpression<'a>) -> (Link<'x, 'a>, &'x Expression<'a>) {
  let (property, computed) = match member {
    MemberExpression::StaticMemberExpression(node) => (node.property.span.start, false),
    MemberExpression::PrivateFieldExpression(node) => (node.field.span.start, false),
    MemberExpression::ComputedMemberExpression(node) => (node.expression.span().start, true),
  };
  (
    Link::Member {
      object: member.object().span(),
      property,
      computed,
    },
    member.object(),
  )
}

fn is_integer(text: &str) -> bool {
  text.starts_with(|c: char| c.is_ascii_digit()) && text.chars().all(|c| c.is_ascii_digit() || c == '_')
}

impl Stacker<'_> {
  fn break_at(&mut self, start: usize) {
    self.edits.insert(start, (start, Cow::Borrowed(self.newline)));
  }

  fn chain<'x, 'a>(&mut self, top: Span, first: Link<'x, 'a>, mut node: &'x Expression<'a>) {
    if self.inner.contains(&top) {
      return;
    }
    let mut links = vec![first];
    loop {
      match node {
        Expression::CallExpression(call) => {
          self.inner.insert(call.span);
          links.push(Link::Call(call));
          node = &call.callee;
        }
        Expression::TSNonNullExpression(non_null) => node = &non_null.expression,
        _ => {
          let Some(member) = node.as_member_expression() else { break };
          self.inner.insert(member.span());
          let (link, object) = member_link(member);
          links.push(link);
          node = object;
        }
      }
    }
    links.reverse();

    // The start of a chain stays on the first line: a call (`Button(h)`), a name
    // with its properties (`h.box`), or a first method call (`$.evolve(...)`).
    // A chain needs two more method calls after it to be stacked.
    let is_method = |index: usize| match (links[index], links.get(index + 1)) {
      (Link::Member { computed: false, .. }, Some(Link::Call(call))) => call.callee.is_member_expression(),
      _ => false,
    };
    let mut methods = (0..links.len()).filter(|&index| is_method(index));
    let Some(first) = methods.next() else { return };
    if methods.count() + 1 - usize::from(first == 0) < 2 {
      return;
    }
    let start = if matches!(links[0], Link::Call(_)) {
      0
    } else if first == 0 {
      1
    } else {
      first - 1
    };
    self.stacked.insert(top);
    for link in &links {
      if let Link::Call(call) = link {
        self.chain_calls.push(ChainCall {
          callee_end: call.type_arguments.as_ref().map_or(call.callee.span().end, |types| types.span.end) as usize,
          arguments: call.arguments.iter().map(GetSpan::span).collect(),
          end: call.span.end as usize,
        });
      }
    }

    // A line break waits after the start and after each call, past any `[index]`.
    let source = self.source;
    let mut pending = false;
    for (index, link) in links.iter().enumerate() {
      if index == start || matches!(link, Link::Call(_)) {
        pending = index >= start;
      }
      let Link::Member {
        object,
        property,
        computed: false,
      } = *link
      else {
        continue;
      };
      let (object_end, property) = (object.end as usize, property as usize);
      let between = &source[object_end..property];
      if index <= start {
        // `1 .toFixed()` needs its space: `1.` would read as a decimal point.
        let operator = between.trim();
        let operator = match operator {
          "." => ".",
          "?." => "?.",
          _ => continue,
        };
        if between != operator && !is_integer(object.source_text(source)) {
          self.edits.insert(object_end, (property, Cow::Borrowed(operator)));
        }
      } else if pending {
        pending = false;
        // Each later call starts a line, along with any properties before it. A
        // gap holding a comment (the only thing with a `/` there) stays as written.
        let operator = between.find(|c: char| !c.is_whitespace()).unwrap_or(between.len());
        if !between.contains('/') && !between[..operator].contains('\n') {
          self.break_at(object_end + operator);
        }
      }
    }
  }

  fn finish(mut self) {
    let source = self.source;
    let holds_stacked = |span: &Span| self.stacked.iter().any(|chain| chain.start >= span.start && chain.end <= span.end);
    let blank = |text: &str| text.chars().all(|c| c.is_whitespace() || c == ',');

    // A call in a stacked chain whose arguments each fit on one line gets them
    // back on one line, and dprint wraps them again if they don't fit.
    for call in std::mem::take(&mut self.chain_calls) {
      let arguments = &call.arguments;
      let (Some(first), Some(last)) = (arguments.first(), arguments.last()) else {
        continue;
      };
      if arguments
        .iter()
        .any(|argument| holds_stacked(argument) || argument.source_text(source).contains('\n'))
      {
        continue;
      }
      let Some(paren) = source[call.callee_end..].find('(') else { continue };
      let mut gaps = vec![(call.callee_end + paren + 1, first.start as usize, "")];
      gaps.extend(arguments.windows(2).map(|pair| (pair[0].end as usize, pair[1].start as usize, ", ")));
      gaps.push((last.end as usize, call.end - 1, ""));
      if gaps.iter().any(|gap| !blank(&source[gap.0..gap.1])) || !gaps.iter().any(|gap| source[gap.0..gap.1].contains('\n')) {
        continue;
      }
      for (start, end, text) in gaps {
        self.edits.insert(start, (end, Cow::Borrowed(text)));
      }
    }

    // A call that takes a stacked chain puts its arguments on their own lines.
    for (callee_end, first, last_end, end) in std::mem::take(&mut self.breaks) {
      if !source[callee_end..first].contains('\n') {
        self.break_at(first);
      }
      let last = end - 1;
      let tail = &source[last_end..last];
      if !tail.rfind('\n').is_some_and(|index| tail[index..].trim().is_empty()) {
        self.break_at(last);
      }
    }
  }
}

impl<'a> Visit<'a> for Stacker<'_> {
  fn visit_call_expression(&mut self, call: &CallExpression<'a>) {
    self.chain(call.span, Link::Call(call), &call.callee);
    walk::walk_call_expression(self, call);
    // Chains in the arguments are visited by now.
    let takes_stacked = call.arguments.iter().any(
      |argument| { matches!(argument, Argument::CallExpression(_)) || argument.as_member_expression().is_some() } && self.stacked.contains(&argument.span()),
    );
    if let (true, Some(first), Some(last)) = (takes_stacked, call.arguments.first(), call.arguments.last()) {
      self.breaks.push((
        call.callee.span().end as usize,
        first.span().start as usize,
        last.span().end as usize,
        call.span.end as usize,
      ));
    }
  }

  fn visit_member_expression(&mut self, member: &MemberExpression<'a>) {
    let (link, object) = member_link(member);
    self.chain(member.span(), link, object);
    walk::walk_member_expression(self, member);
  }
}
