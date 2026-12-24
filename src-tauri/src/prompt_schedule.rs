//! A1111-style prompt scheduling (`[from:to:when]`, `[from::when]`, `[to:when]`).
//!
//! Semantics follow AUTOMATIC1111's `prompt_parser.py` (modern scheduling):
//! - Brackets split on top-level `:` (outside `(...)` and nested `[...]`, ignoring `\:` escapes).
//! - Two fields `[to:when]` add `to` after `when`; three fields `[from:to:when]` use
//!   `from` through logical step `when` (1-based) and `to` from step `when + 1`.
//!   An empty `to` (`[from::when]`) removes `from` after `when`.
//! - A `when` token containing `.` is a fraction of total steps (`floor(when * steps)`);
//!   otherwise it is an absolute integer step. Values are clamped to `0..=steps`.
//! - Non-schedule brackets such as `[tag]` (de-emphasis) or `[a:b]` with non-numeric `b`
//!   are left untouched for the engine's normal attention parser.

use std::collections::BTreeSet;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PromptStage {
    /// Inclusive 1-based logical step where this stage ends (`<= total steps`).
    pub end_step: u32,
    pub prompt: String,
}

/// A stage mapped onto the local logical steps of a `sample()` call.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalStage {
    pub after_steps: u32,
    pub prompt: String,
}

#[derive(Debug, Clone)]
enum Node {
    Raw(String),
    PlainBracket(Vec<Node>),
    Schedule {
        before: Vec<Node>,
        after: Vec<Node>,
        when: u32,
    },
}

fn is_valid_when_token(raw: &str) -> bool {
    let s = raw.trim();
    let b = s.as_bytes();
    if b.is_empty() {
        return false;
    }
    let mut i = 0;
    if b[0] == b'+' || b[0] == b'-' {
        i += 1;
    }
    let (mut digits, mut dots) = (0usize, 0usize);
    while i < b.len() {
        match b[i] {
            b'0'..=b'9' => digits += 1,
            b'.' => dots += 1,
            _ => return false,
        }
        if dots > 1 {
            return false;
        }
        i += 1;
    }
    digits > 0
}

fn parse_when_step(raw: &str, steps: u32) -> Option<u32> {
    if !is_valid_when_token(raw) {
        return None;
    }
    let tok = raw.trim();
    let v: f64 = tok.parse().ok()?;
    if !v.is_finite() {
        return None;
    }
    let scaled = if tok.contains('.') { (v * steps as f64).floor() } else { v.trunc() };
    let clamped = if !scaled.is_finite() || scaled <= 0.0 {
        0
    } else {
        (scaled as u64).min(steps as u64)
    };
    Some(clamped as u32)
}

fn find_matching_bracket(s: &str, open: usize) -> Option<usize> {
    let mut i = open + 1;
    let mut depth = 1usize;
    while i < s.len() {
        let ch = s[i..].chars().next()?;
        if ch == '\\' {
            i += 1;
            if i < s.len() {
                i += s[i..].chars().next()?.len_utf8();
            }
            continue;
        }
        if ch == '[' {
            depth += 1;
        } else if ch == ']' {
            depth = depth.saturating_sub(1);
            if depth == 0 {
                return Some(i);
            }
        }
        i += ch.len_utf8();
    }
    None
}

fn split_top_level_colons(inner: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let (mut start, mut bdepth, mut pdepth) = (0usize, 0usize, 0usize);
    let mut i = 0usize;
    while i < inner.len() {
        let ch = inner[i..].chars().next().unwrap();
        if ch == '\\' {
            i += 1;
            if i < inner.len() {
                i += inner[i..].chars().next().map_or(0, char::len_utf8);
            }
            continue;
        }
        match ch {
            '[' => bdepth += 1,
            ']' => bdepth = bdepth.saturating_sub(1),
            '(' => pdepth += 1,
            ')' => pdepth = pdepth.saturating_sub(1),
            ':' if bdepth == 0 && pdepth == 0 => {
                parts.push(&inner[start..i]);
                start = i + 1;
            }
            _ => {}
        }
        i += ch.len_utf8();
    }
    parts.push(&inner[start..]);
    parts
}

fn parse_nodes(s: &str, steps: u32) -> Vec<Node> {
    let mut out = Vec::new();
    let (mut i, mut raw_start) = (0usize, 0usize);
    while i < s.len() {
        let ch = s[i..].chars().next().unwrap();
        if ch == '\\' {
            i += 1;
            if i < s.len() {
                i += s[i..].chars().next().map_or(0, char::len_utf8);
            }
            continue;
        }
        if ch == '[' {
            if let Some(close) = find_matching_bracket(s, i) {
                if i > raw_start {
                    out.push(Node::Raw(s[raw_start..i].to_string()));
                }
                let inner = &s[i + 1..close];
                let parts = split_top_level_colons(inner);
                let sched = match parts.as_slice() {
                    [to, when] => parse_when_step(when, steps).map(|w| ("".to_string(), (*to).to_string(), w)),
                    [from, to, when] => {
                        parse_when_step(when, steps).map(|w| ((*from).to_string(), (*to).to_string(), w))
                    }
                    _ => None,
                };
                if let Some((b, a, when)) = sched {
                    out.push(Node::Schedule {
                        before: parse_nodes(&b, steps),
                        after: parse_nodes(&a, steps),
                        when,
                    });
                } else {
                    out.push(Node::PlainBracket(parse_nodes(inner, steps)));
                }
                i = close + 1;
                raw_start = i;
                continue;
            }
        }
        i += ch.len_utf8();
    }
    if raw_start < s.len() {
        out.push(Node::Raw(s[raw_start..].to_string()));
    }
    out
}

fn contains_schedule(nodes: &[Node]) -> bool {
    nodes.iter().any(|n| match n {
        Node::Schedule { .. } => true,
        Node::PlainBracket(inner) => contains_schedule(inner),
        Node::Raw(_) => false,
    })
}

fn collect_boundaries(nodes: &[Node], out: &mut BTreeSet<u32>) {
    for n in nodes {
        match n {
            Node::Schedule { before, after, when } => {
                out.insert(*when);
                collect_boundaries(before, out);
                collect_boundaries(after, out);
            }
            Node::PlainBracket(inner) => collect_boundaries(inner, out),
            Node::Raw(_) => {}
        }
    }
}

fn render_at(nodes: &[Node], step: u32, out: &mut String) {
    for n in nodes {
        match n {
            Node::Raw(s) => out.push_str(s),
            Node::PlainBracket(inner) => {
                out.push('[');
                render_at(inner, step, out);
                out.push(']');
            }
            Node::Schedule { before, after, when } => {
                if step <= *when {
                    render_at(before, step, out);
                } else {
                    render_at(after, step, out);
                }
            }
        }
    }
}

pub fn contains_schedule_syntax(raw: &str) -> bool {
    raw.contains('[') && contains_schedule(&parse_nodes(raw, 1))
}

/// Expand a prompt into contiguous `(end_step, prompt)` segments over logical steps `1..=steps`.
/// Adjacent segments producing identical prompt text are merged.
pub fn expand_prompt_stages(raw: &str, steps: u32) -> Vec<PromptStage> {
    let steps = steps.max(1);
    let nodes = parse_nodes(raw, steps);
    if !contains_schedule(&nodes) {
        return vec![PromptStage { end_step: steps, prompt: raw.to_string() }];
    }
    let mut bounds = BTreeSet::from([0u32, steps]);
    collect_boundaries(&nodes, &mut bounds);
    let bounds: Vec<u32> = bounds.into_iter().collect();
    let mut stages: Vec<PromptStage> = Vec::new();
    for pair in bounds.windows(2) {
        let (lo, hi) = (pair[0], pair[1]);
        if lo >= hi {
            continue;
        }
        let mut prompt = String::new();
        render_at(&nodes, lo + 1, &mut prompt);
        if let Some(last) = stages.last_mut() {
            if last.prompt == prompt {
                last.end_step = hi;
                continue;
            }
        }
        stages.push(PromptStage { end_step: hi, prompt });
    }
    if stages.is_empty() {
        return vec![PromptStage { end_step: steps, prompt: raw.to_string() }];
    }
    stages
}

/// Map stages defined on the full `1..=total_steps` timeline onto the local logical steps
/// of one `sample()` call, where local step `s` corresponds to global step `offset + s`.
pub fn localize_stages(stages: &[PromptStage], offset: u32, local_steps: u32) -> Vec<LocalStage> {
    let mut out: Vec<LocalStage> = Vec::new();
    for s in 1..=local_steps {
        let global_step = offset.saturating_add(s);
        let prompt = stages
            .iter()
            .find(|st| st.end_step >= global_step)
            .or_else(|| stages.last())
            .map(|st| st.prompt.as_str())
            .unwrap_or("");
        if let Some(last) = out.last_mut() {
            if last.prompt == prompt {
                last.after_steps = s;
                continue;
            }
        }
        out.push(LocalStage { after_steps: s, prompt: prompt.to_string() });
    }
    out
}

/// Collapse a possibly scheduled prompt to a single static string for auxiliary passes
/// (e.g. face/hand detailer crops) by taking the final stage's text.
pub fn final_stage_prompt(raw: &str, steps: u32) -> String {
    expand_prompt_stages(raw, steps)
        .last()
        .map(|s| s.prompt.clone())
        .unwrap_or_else(|| raw.to_string())
}

// --- Dynamic prompt wildcards: `{blue hat|red hat}` ---

fn find_matching_brace(s: &str, open: usize) -> Option<usize> {
    let mut i = open + 1;
    let mut depth = 1usize;
    while i < s.len() {
        let ch = s[i..].chars().next()?;
        if ch == '\\' {
            i += 1;
            if i < s.len() {
                i += s[i..].chars().next()?.len_utf8();
            }
            continue;
        }
        if ch == '{' {
            depth += 1;
        } else if ch == '}' {
            depth = depth.saturating_sub(1);
            if depth == 0 {
                return Some(i);
            }
        }
        i += ch.len_utf8();
    }
    None
}

fn top_level_pipe_spans(inner: &str) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    let (mut start, mut bdepth, mut sdepth, mut pdepth) = (0usize, 0usize, 0usize, 0usize);
    let mut i = 0usize;
    while i < inner.len() {
        let ch = inner[i..].chars().next().unwrap();
        if ch == '\\' {
            i += 1;
            if i < inner.len() {
                i += inner[i..].chars().next().map_or(0, char::len_utf8);
            }
            continue;
        }
        match ch {
            '{' => bdepth += 1,
            '}' => bdepth = bdepth.saturating_sub(1),
            '[' => sdepth += 1,
            ']' => sdepth = sdepth.saturating_sub(1),
            '(' => pdepth += 1,
            ')' => pdepth = pdepth.saturating_sub(1),
            '|' if bdepth == 0 && sdepth == 0 && pdepth == 0 => {
                spans.push((start, i));
                start = i + 1;
            }
            _ => {}
        }
        i += ch.len_utf8();
    }
    spans.push((start, inner.len()));
    spans
}

fn wildcard_pick(seed: i64, node_id: u64, len: usize) -> usize {
    let mut z = (seed as u64)
        .wrapping_add(0x9E37_79B9_7F4A_7C15)
        .wrapping_add(node_id.wrapping_mul(0xBF58_476D_1CE4_E5B9));
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^= z >> 31;
    (z % len as u64) as usize
}

fn expand_wildcard_range(s: &str, start: usize, end: usize, seed: i64, out: &mut String) {
    let mut i = start;
    let mut raw_start = start;
    while i < end {
        let ch = s[i..end].chars().next().unwrap();
        if ch == '\\' {
            i += 1;
            if i < end {
                i += s[i..end].chars().next().map_or(0, char::len_utf8);
            }
            continue;
        }
        if ch == '{' {
            if let Some(close) = find_matching_brace(s, i).filter(|c| *c < end) {
                out.push_str(&s[raw_start..i]);
                let inner_start = i + 1;
                let spans = top_level_pipe_spans(&s[inner_start..close]);
                if spans.len() >= 2 {
                    // Choice is a pure function of (seed, absolute group position):
                    // reproducible for a fixed seed, varied across seeds, and stable
                    // regardless of which outer branch is selected.
                    let idx = wildcard_pick(seed, i as u64, spans.len());
                    let (a, b) = spans[idx];
                    expand_wildcard_range(s, inner_start + a, inner_start + b, seed, out);
                } else {
                    out.push('{');
                    expand_wildcard_range(s, inner_start, close, seed, out);
                    out.push('}');
                }
                i = close + 1;
                raw_start = i;
                continue;
            }
        }
        i += ch.len_utf8();
    }
    out.push_str(&s[raw_start..end]);
}

/// Expand `{a|b}` choice groups deterministically for `seed`. Only braces with an
/// unescaped top-level `|` are treated as choices, so `{plain}` or JSON prompts stay intact.
/// Escapes `\{`, `\}` and `\|` are respected. Nested choice groups are supported.
pub fn expand_wildcards(raw: &str, seed: i64) -> String {
    if !raw.contains('{') || !raw.contains('|') {
        return raw.to_string();
    }
    let mut out = String::with_capacity(raw.len());
    expand_wildcard_range(raw, 0, raw.len(), seed, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stages(raw: &str, steps: u32) -> Vec<(u32, String)> {
        expand_prompt_stages(raw, steps)
            .into_iter()
            .map(|s| (s.end_step, s.prompt))
            .collect()
    }

    #[test]
    fn a1111_reference_cases() {
        // Matches AUTOMATIC1111 prompt_parser.py doctests.
        assert_eq!(stages("test", 10), vec![(10, "test".into())]);
        assert_eq!(stages("a [b:3]", 10), vec![(3, "a ".into()), (10, "a b".into())]);
        assert_eq!(stages("a [b:.5] c", 10), vec![(5, "a  c".into()), (10, "a b c".into())]);
        assert_eq!(stages("a [b: 3]", 10), vec![(3, "a ".into()), (10, "a b".into())]);
        assert_eq!(stages("a [[[b]]:2]", 10), vec![(2, "a ".into()), (10, "a [[b]]".into())]);
        assert_eq!(stages("[(a:2):3]", 10), vec![(3, "".into()), (10, "(a:2)".into())]);
        assert_eq!(stages("a[b:[c:d:2]:1]e", 10), vec![(1, "abe".into()), (2, "ace".into()), (10, "ade".into())]);
    }

    #[test]
    fn issue_syntax_variants() {
        // [from:to:when] swap
        assert_eq!(stages("landscape [red:blue:5]", 20), vec![(5, "landscape red".into()), (20, "landscape blue".into())]);
        // fraction
        assert_eq!(stages("[fantasy:cyberpunk:0.5]", 20), vec![(10, "fantasy".into()), (20, "cyberpunk".into())]);
        // [from::when] removal
        assert_eq!(stages("1girl, [red hair::10], dress", 20), vec![(10, "1girl, red hair, dress".into()), (20, "1girl, , dress".into())]);
        // [to:when] addition after step
        assert_eq!(stages("1girl [glasses:0.5]", 20), vec![(10, "1girl ".into()), (20, "1girl glasses".into())]);
        // when = 0 -> after applies from step 1; when >= steps -> before applies for the whole run
        assert_eq!(stages("[a:b:0]", 10), vec![(10, "b".into())]);
        assert_eq!(stages("[a:b:99]", 10), vec![(10, "a".into())]);
    }

    #[test]
    fn non_schedule_and_escapes_untouched() {
        assert!(!contains_schedule_syntax("[blue] and (red:1.2) and [a:b]"));
        assert_eq!(stages("[blue] and (red:1.2) and [a:b]", 10), vec![(10, "[blue] and (red:1.2) and [a:b]".into())]);
        assert!(!contains_schedule_syntax(r"\[a:b:5\]"));
        assert_eq!(stages(r"\[a:b:5\], [c:d:2]", 10), vec![(2, r"\[a:b:5\], c".into()), (10, r"\[a:b:5\], d".into())]);
        assert!(!contains_schedule_syntax("[unclosed:5"));
    }

    #[test]
    fn multiple_independent_schedules_merge_intervals() {
        assert_eq!(
            stages("[a:b:3] and [c:d:7]", 10),
            vec![(3, "a and c".into()), (7, "b and c".into()), (10, "b and d".into())]
        );
    }

    #[test]
    fn localize_maps_img2img_strength_offset() {
        let st = expand_prompt_stages("[a:b:4] tail", 10);
        // strength = 0.5 on 10 steps -> DGL retained = floor(5)+1 = 6 local steps (7 sigmas),
        // global offset = 10 - 6 = 4, so local step 1 maps to global step 5.
        let local = localize_stages(&st, 4, 6);
        // Global steps 5..10 are all in stage 2 (b), so no local switch remains.
        assert_eq!(local, vec![LocalStage { after_steps: 6, prompt: "b tail".into() }]);
        let local2 = localize_stages(&st, 2, 5); // global steps 3..7 -> a tail for 3..4, b tail for 5..7
        assert_eq!(local2, vec![
            LocalStage { after_steps: 2, prompt: "a tail".into() },
            LocalStage { after_steps: 5, prompt: "b tail".into() },
        ]);
    }

    #[test]
    fn comment_stripping_preserves_schedule() {
        let mut req: crate::pipeline::GenerateRequest = serde_json::from_value(serde_json::json!({
            "prompt": "1girl, [red hair:blue hair:0.5] // note\n[glasses:8]",
            "negativePrompt": "bad", "recipe": "anima", "modelLabel": "m",
            "modelSlots": {}, "width": 512, "height": 512, "steps": 16, "cfgScale": 4.5,
            "samplingMethod": "euler", "scheduler": "discrete", "clipSkip": -1, "seed": 1,
            "batchCount": 1, "loras": [], "strength": 1.0, "preview": "none"
        })).unwrap();
        req.prepare().unwrap();
        assert_eq!(req.prompt, "1girl, [red hair:blue hair:0.5]\n[glasses:8]");
    }

    #[test]
    fn wildcard_choices_are_seeded_and_reproducible() {
        let raw = "{blue hat|red hat}, 1girl";
        let a1 = expand_wildcards(raw, 42);
        let a2 = expand_wildcards(raw, 42);
        assert_eq!(a1, a2);
        assert!(a1 == "blue hat, 1girl" || a1 == "red hat, 1girl");
        let mut seen = std::collections::HashSet::new();
        for seed in 1..64 {
            seen.insert(expand_wildcards(raw, seed));
        }
        assert_eq!(seen.len(), 2, "both alternatives should appear across seeds: {seen:?}");
    }

    #[test]
    fn empty_branches_are_allowed() {
        // [purple theme::0.5] removes "purple theme" after floor(0.5 * steps).
        assert_eq!(
            stages("1girl, [purple theme::0.5]", 10),
            vec![(5, "1girl, purple theme".into()), (10, "1girl, ".into())]
        );
        // {:to:when} with empty from also works.
        assert_eq!(
            stages("[:glasses:0.5]", 10),
            vec![(5, "".into()), (10, "glasses".into())]
        );
        // {red hat|} and {|red hat} pick between text and an empty option.
        let mut seen = std::collections::HashSet::new();
        for seed in 1..64 {
            seen.insert(expand_wildcards("{red hat|}", seed));
        }
        assert_eq!(seen.into_iter().collect::<std::collections::BTreeSet<_>>(), std::collections::BTreeSet::from(["".to_string(), "red hat".to_string()]));
        let mut seen2 = std::collections::HashSet::new();
        for seed in 1..64 {
            seen2.insert(expand_wildcards("{|red hat}", seed));
        }
        assert_eq!(seen2.len(), 2);
        assert_eq!(expand_wildcards("{|}", 1), "");
        // Combined empty option + removal schedule stays deterministic per seed.
        let combined = "{red hat|}, [purple theme::0.5]";
        assert_eq!(expand_wildcards(combined, 12), expand_wildcards(combined, 12));
    }

    #[test]
    fn wildcard_escapes_nesting_and_non_choices() {
        assert_eq!(expand_wildcards(r"\{a|b\}, {plain}, {k: 1}", 7), r"\{a|b\}, {plain}, {k: 1}");
        assert_eq!(expand_wildcards("{plain {a|b} tail}", 7).chars().next().unwrap(), '{');
        let nested = expand_wildcards("{red|{sky|navy} blue}", 3);
        assert!(matches!(nested.as_str(), "red" | "sky blue" | "navy blue"), "{nested}");
        // Pipes inside [...] or (...) are not choice separators for an outer brace.
        assert_eq!(expand_wildcards("{[a|b]:weight}", 1), "{[a|b]:weight}");
    }

    #[test]
    fn wildcards_compose_with_prompt_scheduling() {
        let expanded = expand_wildcards("{[red|crimson] hat|blue hat} [short:long:5]", 5);
        let stages = expand_prompt_stages(&expanded, 10);
        assert_eq!(stages.len(), 2);
        assert!(stages[0].prompt.ends_with("short"));
        assert!(!stages[0].prompt.contains('{') && !stages[1].prompt.contains('{'));
        // Wildcard expansion + scheduling is deterministic per seed.
        assert_eq!(expand_wildcards("{red|blue}", 99), expand_wildcards("{red|blue}", 99));
    }
}
