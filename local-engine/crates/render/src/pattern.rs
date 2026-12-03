//! The kinds of text a visitor can have looked for by their shape: an e-mail address, a
//! telephone number, the number of a card, a date.
//!
//! Each kind is written down as a pattern in the notation regular expressions have, and exactly
//! as the first version of this application wrote it, so that both find the same. Reading that
//! notation takes no library: the patterns use a small part of it - classes of characters,
//! groups, choices, counts, and looks ahead and behind that must fail - and that part is
//! matched here the way the notation is defined, by trying and going back.

/// The patterns by their names.
pub const PATTERNS: [(&str, &str); 7] = [
    ("email", r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}"),
    // Three shapes: (optional +country) area / exchange / number, +country with two or three
    // groups, or + and digits. The looks behind and ahead keep a match from starting or ending
    // inside a longer run of groups of digits (the number of a card, of an account).
    (
        "phone",
        concat!(
            r"(?<![\w+])(?<!\d[\s.\-])(?:\+\d{1,3}[\s.\-]?)?(?:\(\d{2,5}\)[\s.\-]?|\d{2,5}[\s.\-])\d{3,4}[\s.\-]\d{3,4}(?![\s.\-]?\d)",
            r"|(?<![\w+])\+\d{1,3}[\s.\-]?\d{2,5}[\s.\-]\d{3,8}(?:[\s.\-]\d{2,5})?(?![\s.\-]?\d)",
            r"|(?<![\w+])\+\d{8,15}(?!\d)",
        ),
    ),
    ("card", r"(?<!\d)(?:\d[ \-]?){12,18}\d(?!\d)"),
    ("ssn", r"(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)"),
    ("date", r"(?<!\d)(?:\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4}|\d{4}-\d{2}-\d{2})(?!\d)"),
    ("url", r#"(?:https?://|www\.)[^\s<>"']+"#),
    ("iban", r"(?<![A-Z0-9])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?(?![A-Z0-9])"),
];

/// Where the digits of the scripts start that count like ours: ten characters from each.
const DIGIT_ZEROS: [u32; 18] =
    [0x30, 0x660, 0x6F0, 0x7C0, 0x966, 0x9E6, 0xA66, 0xAE6, 0xB66, 0xBE6, 0xC66, 0xCE6, 0xD66, 0xE50, 0xED0, 0xF20, 0x1040, 0xFF10];

/// What a digit counts, in whatever script it is written.
pub fn digit_value(character: char) -> Option<u32> {
    let code = character as u32;
    DIGIT_ZEROS.iter().find(|zero| code >= **zero && code < **zero + 10).map(|zero| code - zero)
}

#[derive(Debug, Clone, PartialEq)]
enum Member {
    Range(char, char),
    Digit,
    Word,
    Space,
}

impl Member {
    fn holds(&self, character: char) -> bool {
        match self {
            Member::Range(low, high) => character >= *low && character <= *high,
            Member::Digit => digit_value(character).is_some(),
            Member::Word => character.is_alphanumeric() || character == '_',
            Member::Space => character.is_whitespace(),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
enum Node {
    /// One character out of some, or one that is none of them.
    Class { members: Vec<Member>, negated: bool },
    Any,
    /// One of several runs.
    Choice(Vec<Vec<Node>>),
    Repeat { node: Box<Node>, least: usize, most: Option<usize> },
    /// What stands before this place must not end with one of these runs ...
    NotBehind(Vec<Vec<Node>>),
    /// ... and what follows must not start with one.
    NotAhead(Vec<Vec<Node>>),
}

/// A pattern that has been read.
#[derive(Debug, Clone)]
pub struct Pattern {
    choices: Vec<Vec<Node>>,
}

struct Parser<'a> {
    text: &'a [char],
    at: usize,
}

impl Parser<'_> {
    fn peek(&self) -> Option<char> {
        self.text.get(self.at).copied()
    }

    fn eat(&mut self, wanted: char) -> bool {
        if self.peek() == Some(wanted) {
            self.at += 1;
            true
        } else {
            false
        }
    }

    fn starts_with(&self, words: &str) -> bool {
        words.chars().enumerate().all(|(offset, character)| self.text.get(self.at + offset) == Some(&character))
    }

    /// What a backslash and the character after it stand for.
    fn escaped(&mut self) -> Option<Member> {
        let character = self.peek()?;
        self.at += 1;
        Some(match character {
            'd' => Member::Digit,
            'w' => Member::Word,
            's' => Member::Space,
            'n' => Member::Range('\n', '\n'),
            't' => Member::Range('\t', '\t'),
            other if other.is_alphanumeric() => return None,
            other => Member::Range(other, other),
        })
    }

    fn class(&mut self) -> Option<Node> {
        let negated = self.eat('^');
        let mut members = Vec::new();
        loop {
            let character = self.peek()?;
            self.at += 1;
            let first = match character {
                ']' if !members.is_empty() => return Some(Node::Class { members, negated }),
                '\\' => self.escaped()?,
                other => Member::Range(other, other),
            };
            // "a-z": from one character to another.
            if let (Member::Range(low, _), Some('-'), Some(next)) = (&first, self.peek(), self.text.get(self.at + 1).copied()) {
                if next != ']' {
                    self.at += 1;
                    let high = match self.peek()? {
                        '\\' => {
                            self.at += 1;
                            match self.escaped()? {
                                Member::Range(high, _) => high,
                                _ => return None,
                            }
                        }
                        high => {
                            self.at += 1;
                            high
                        }
                    };
                    if high < *low {
                        return None;
                    }
                    members.push(Member::Range(*low, high));
                    continue;
                }
            }
            members.push(first);
        }
    }

    fn count(&mut self) -> Option<(usize, Option<usize>)> {
        let number = |parser: &mut Self| -> Option<usize> {
            let start = parser.at;
            while parser.peek().is_some_and(|character| character.is_ascii_digit()) {
                parser.at += 1;
            }
            (parser.at > start).then(|| parser.text[start..parser.at].iter().collect::<String>().parse().ok()).flatten()
        };
        let least = number(self)?;
        let most = if self.eat(',') {
            if self.peek() == Some('}') {
                None
            } else {
                Some(number(self)?)
            }
        } else {
            Some(least)
        };
        if !self.eat('}') || most.is_some_and(|most| most < least) {
            return None;
        }
        Some((least, most))
    }

    fn atom(&mut self) -> Option<Node> {
        let character = self.peek()?;
        self.at += 1;
        Some(match character {
            '(' => {
                let node = if self.starts_with("?:") {
                    self.at += 2;
                    Node::Choice(self.choices()?)
                } else if self.starts_with("?<!") {
                    self.at += 3;
                    Node::NotBehind(self.choices()?)
                } else if self.starts_with("?!") {
                    self.at += 2;
                    Node::NotAhead(self.choices()?)
                } else if self.peek() == Some('?') {
                    return None;
                } else {
                    // A group that would be remembered: nothing here asks what it held.
                    Node::Choice(self.choices()?)
                };
                if !self.eat(')') {
                    return None;
                }
                node
            }
            '[' => self.class()?,
            '.' => Node::Any,
            '\\' => Node::Class { members: vec![self.escaped()?], negated: false },
            ')' | '|' | '*' | '+' | '?' | '{' | '^' | '$' => return None,
            other => Node::Class { members: vec![Member::Range(other, other)], negated: false },
        })
    }

    fn run(&mut self) -> Option<Vec<Node>> {
        let mut nodes = Vec::new();
        while let Some(character) = self.peek() {
            if character == '|' || character == ')' {
                break;
            }
            let mut node = self.atom()?;
            loop {
                let (least, most) = match self.peek() {
                    Some('?') => (0, Some(1)),
                    Some('*') => (0, None),
                    Some('+') => (1, None),
                    Some('{') => {
                        self.at += 1;
                        let count = self.count()?;
                        self.at -= 1;
                        count
                    }
                    _ => break,
                };
                self.at += 1;
                node = Node::Repeat { node: Box::new(node), least, most };
            }
            nodes.push(node);
        }
        Some(nodes)
    }

    fn choices(&mut self) -> Option<Vec<Vec<Node>>> {
        let mut choices = vec![self.run()?];
        while self.eat('|') {
            choices.push(self.run()?);
        }
        Some(choices)
    }
}

/// No search takes more steps than this: a pattern that goes back and forth without end on some
/// text finds nothing there instead of never coming back.
const MOST_STEPS: usize = 4_000_000;

struct Matcher<'a> {
    text: &'a [char],
    steps: usize,
}

impl Matcher<'_> {
    /// Match `nodes` from `at`; `then` is asked where a way of matching them ends, and says
    /// whether the rest of the pattern matches from there.
    fn run(&mut self, nodes: &[Node], at: usize, then: &mut dyn FnMut(&mut Self, usize) -> bool) -> bool {
        self.steps += 1;
        if self.steps > MOST_STEPS {
            return false;
        }
        let Some((first, rest)) = nodes.split_first() else { return then(self, at) };
        match first {
            Node::Class { members, negated } => match self.text.get(at) {
                Some(&character) if members.iter().any(|member| member.holds(character)) != *negated => self.run(rest, at + 1, then),
                _ => false,
            },
            Node::Any => at < self.text.len() && self.text[at] != '\n' && self.run(rest, at + 1, then),
            Node::Choice(choices) => choices.iter().any(|choice| self.run(choice, at, &mut |matcher, end| matcher.run(rest, end, then))),
            Node::Repeat { node, least, most } => self.repeat(node, *least, *most, 0, at, rest, then),
            Node::NotBehind(choices) => {
                // The patterns look back a character or two; a few places are tried.
                let found = (at.saturating_sub(8)..=at).any(|start| choices.iter().any(|choice| self.run(choice, start, &mut |_, end| end == at)));
                !found && self.run(rest, at, then)
            }
            Node::NotAhead(choices) => {
                let found = choices.iter().any(|choice| self.run(choice, at, &mut |_, _| true));
                !found && self.run(rest, at, then)
            }
        }
    }

    /// As many as possible first, then fewer.
    #[allow(clippy::too_many_arguments)]
    fn repeat(&mut self, node: &Node, least: usize, most: Option<usize>, done: usize, at: usize, rest: &[Node], then: &mut dyn FnMut(&mut Self, usize) -> bool) -> bool {
        if most.is_none_or(|most| done < most) {
            let once = std::slice::from_ref(node);
            // One more - unless it would match nothing, which could go on for ever.
            if self.run(once, at, &mut |matcher, end| end > at && matcher.repeat(node, least, most, done + 1, end, rest, then)) {
                return true;
            }
        }
        done >= least && self.run(rest, at, then)
    }
}

impl Pattern {
    /// Read a pattern. Nothing for one that uses more of the notation than is read here.
    pub fn new(pattern: &str) -> Option<Self> {
        let text: Vec<char> = pattern.chars().collect();
        let mut parser = Parser { text: &text, at: 0 };
        let choices = parser.choices()?;
        (parser.at == text.len()).then_some(Self { choices })
    }

    /// The pattern of one of the kinds that have a name.
    pub fn named(name: &str) -> Option<Self> {
        PATTERNS.iter().find(|(known, _)| *known == name).and_then(|(_, pattern)| Self::new(pattern))
    }

    /// Every place the pattern matches, from the left, none inside another: where each starts
    /// and where it ends.
    pub fn find_all(&self, text: &[char]) -> Vec<(usize, usize)> {
        let mut found = Vec::new();
        let mut matcher = Matcher { text, steps: 0 };
        let mut start = 0;
        while start <= text.len() {
            let mut end = None;
            let matched = self.choices.iter().any(|choice| {
                matcher.run(choice, start, &mut |_, at| {
                    end = Some(at);
                    true
                })
            });
            match (matched, end) {
                (true, Some(end)) if end > start => {
                    found.push((start, end));
                    start = end;
                }
                _ => start += 1,
            }
            if matcher.steps > MOST_STEPS {
                break;
            }
        }
        found
    }
}

/// Whether the digits in a text pass the check the numbers of payment cards are made to pass.
pub fn passes_card_check(text: &[char]) -> bool {
    let digits: Vec<u32> = text.iter().filter_map(|character| digit_value(*character)).collect();
    if !(13..=19).contains(&digits.len()) {
        return false;
    }
    let total: u32 = digits
        .iter()
        .rev()
        .enumerate()
        .map(|(position, &digit)| {
            if position % 2 == 1 {
                let doubled = digit * 2;
                if doubled > 9 {
                    doubled - 9
                } else {
                    doubled
                }
            } else {
                digit
            }
        })
        .sum();
    total % 10 == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(pattern: &str, text: &str) -> Vec<String> {
        let characters: Vec<char> = text.chars().collect();
        Pattern::new(pattern).unwrap().find_all(&characters).into_iter().map(|(start, end)| characters[start..end].iter().collect()).collect()
    }

    #[test]
    fn the_notation_is_read_as_it_is_defined() {
        assert_eq!(found(r"a+b?", "aab ab b a"), ["aab", "ab", "a"]);
        assert_eq!(found(r"(?:ab|a)c", "abc ac abd"), ["abc", "ac"]);
        assert_eq!(found(r"\d{2,3}", "1 22 333 4444"), ["22", "333", "444"]);
        assert_eq!(found(r"[^\s,]+", "one, two"), ["one", "two"]);
        assert_eq!(found(r"(?<!\d)\d\d(?!\d)", "12 345 67"), ["12", "67"]);
        assert_eq!(found(r"x*", "xx"), ["xx"], "what matches nothing is no match");
        assert_eq!(found(r"a.c", "abc a\nc"), ["abc"]);
        assert_eq!(found(r"[a\-z]+", "a-z b"), ["a-z"]);
        // As many as possible first, and back when the rest then does not fit.
        assert_eq!(found(r"a*ab", "aaab"), ["aaab"]);
        assert_eq!(found(r"(?:\d[ \-]?){3}\d", "1 2-34 5"), ["1 2-34"]);
        for unread in [r"a{2,1}", r"(?=a)", r"(a", r"a)", r"[a", r"\b", r"*a", r"^a"] {
            assert!(Pattern::new(unread).is_none(), "{unread}");
        }
    }

    #[test]
    fn every_named_pattern_is_read() {
        for (name, _) in PATTERNS {
            assert!(Pattern::named(name).is_some(), "{name}");
        }
        assert!(Pattern::named("passport").is_none());
    }

    #[test]
    fn the_check_for_card_numbers() {
        let passes = |text: &str| passes_card_check(&text.chars().collect::<Vec<char>>());
        assert!(passes("4111 1111 1111 1111"));
        assert!(passes("5500-0000-0000-0004"));
        assert!(!passes("1234 5678 9012 3456"));
        assert!(!passes("4111 1111"), "too short for a card");
    }

    /// What the first version of this application found in these texts, with the same patterns:
    /// where every match starts and ends.
    #[test]
    fn the_patterns_find_what_they_found_before() {
        #[allow(clippy::type_complexity)]
        let expected: &[(&str, &[(&str, &[(usize, usize)])])] = &[
        ("Email: dana.whitfield@example.com, other: a_b%c+d-e@sub.domain.co.uk; not: x@y, @z.com, me@host.c", &[("email", &[(7, 33), (42, 68)]), ("phone", &[]), ("card", &[]), ("ssn", &[]), ("date", &[]), ("url", &[]), ("iban", &[])]),
        ("Phone: +1 415-555-0134 or (415) 555-0134 or 415.555.0134 or +49 30 1234567 or +4930123456789 or 555-0134", &[("email", &[]), ("phone", &[(7, 22), (26, 40), (44, 56), (60, 74), (78, 92)]), ("card", &[(79, 92)]), ("ssn", &[]), ("date", &[]), ("url", &[]), ("iban", &[])]),
        ("Card: 4111 1111 1111 1111 and 5500-0000-0000-0004 and 378282246310005; Not a card: 1234 5678 9012 3456", &[("email", &[]), ("phone", &[]), ("card", &[(6, 25), (30, 49), (54, 69), (83, 102)]), ("ssn", &[]), ("date", &[]), ("url", &[]), ("iban", &[])]),
        ("SSN: 123-45-6789, not 1123-45-67890, also 000-00-0000.", &[("email", &[]), ("phone", &[]), ("card", &[]), ("ssn", &[(5, 16), (42, 53)]), ("date", &[]), ("url", &[]), ("iban", &[])]),
        ("Dates 12/31/2024, 1.2.24, 2024-01-31, 31-12-2024, not 123/45/6789 nor 2024-1-31", &[("email", &[]), ("phone", &[]), ("card", &[]), ("ssn", &[]), ("date", &[(6, 16), (18, 24), (26, 36), (38, 48)]), ("url", &[]), ("iban", &[])]),
        ("See https://example.com/path?x=1&y=2 and www.example.org/a(b) or http://a.b \"https://quoted.example\" <https://angle.example>", &[("email", &[]), ("phone", &[]), ("card", &[]), ("ssn", &[]), ("date", &[]), ("url", &[(4, 36), (41, 61), (65, 75), (77, 99), (102, 123)]), ("iban", &[])]),
        ("IBAN DE89 3704 0044 0532 0130 00 and GB82WEST12345698765432 and FR1420041010050500013M02606 not XDE89 3704 0044", &[("email", &[]), ("phone", &[]), ("card", &[(7, 29), (45, 59), (66, 85)]), ("ssn", &[]), ("date", &[]), ("url", &[]), ("iban", &[(5, 32), (37, 59), (64, 91)])]),
        ("Order 2024-01-31 total 1,280.00 tel 020 7946 0958 ref 4111111111111111 x", &[("email", &[]), ("phone", &[(36, 49)]), ("card", &[(54, 70)]), ("ssn", &[]), ("date", &[(6, 16)]), ("url", &[]), ("iban", &[])]),
        ("+1 (415) 555-0134 / 0044 20 7946 0958 / +442079460958 / 1-800-555-0199 / 12-345-6789", &[("email", &[]), ("phone", &[(0, 17), (40, 53), (73, 84)]), ("card", &[(20, 37)]), ("ssn", &[]), ("date", &[]), ("url", &[]), ("iban", &[])]),
        ("a+1 415-555-0134 b 9 415-555-0134 c 415-555-01345", &[("email", &[]), ("phone", &[]), ("card", &[]), ("ssn", &[]), ("date", &[]), ("url", &[]), ("iban", &[])]),
        ("\u{661}\u{662}\u{663}-\u{664}\u{665}-\u{666}\u{667}\u{668}\u{669} arabic digits; fullwidth \u{ff11}\u{ff12}\u{ff13}-\u{ff14}\u{ff15}-\u{ff16}\u{ff17}\u{ff18}\u{ff19}", &[("email", &[]), ("phone", &[]), ("card", &[]), ("ssn", &[(0, 11), (37, 48)]), ("date", &[]), ("url", &[]), ("iban", &[])]),
        ("", &[("email", &[]), ("phone", &[]), ("card", &[]), ("ssn", &[]), ("date", &[]), ("url", &[]), ("iban", &[])]),
        ("no matches here at all", &[("email", &[]), ("phone", &[]), ("card", &[]), ("ssn", &[]), ("date", &[]), ("url", &[]), ("iban", &[])]),
        ("mixed: john@acme.io 2020-02-29 https://acme.io/x.pdf 4242424242424242 078-05-1120 NL91ABNA0417164300", &[("email", &[(7, 19)]), ("phone", &[]), ("card", &[(53, 73)]), ("ssn", &[(70, 81)]), ("date", &[(20, 30)]), ("url", &[(31, 52)]), ("iban", &[(82, 100)])]),
        ];
        for (text, kinds) in expected {
            let characters: Vec<char> = text.chars().collect();
            for (name, spans) in *kinds {
                assert_eq!(Pattern::named(name).unwrap().find_all(&characters), *spans, "{name} in {text}");
            }
        }
    }
}
