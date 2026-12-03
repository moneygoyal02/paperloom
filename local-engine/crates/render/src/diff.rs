//! What two lists have in common, and what was changed to get from one to the other.
//!
//! The way of matching is the one known as "gestalt pattern matching" (Ratcliff and Obershelp):
//! the longest stretch the two lists share is found first, then the same is done to the left
//! and to the right of it. It gives the differences a person would point out, which need not be
//! the fewest possible. The engine this one replaces compared documents the same way, through
//! the `difflib` of its language; the tests here hold what that gives for the same lists.

use std::collections::HashMap;
use std::hash::Hash;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Tag {
    Equal,
    /// The stretch of the first list was replaced by the stretch of the second.
    Replace,
    /// The stretch of the first list is not in the second.
    Delete,
    /// The stretch of the second list is not in the first.
    Insert,
}

/// One step from the first list to the second: `first.0..first.1` of the first list against
/// `second.0..second.1` of the second.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Change {
    pub tag: Tag,
    pub first: (usize, usize),
    pub second: (usize, usize),
}

struct Matcher<'a> {
    first: &'a [u32],
    second: &'a [u32],
    /// Where each item stands in the second list.
    places: HashMap<u32, Vec<usize>>,
    /// The lengths of the stretches that end at each place of the second list: for the item
    /// of the first list before the one that is looked at, and for that one.
    before: Vec<usize>,
    now: Vec<usize>,
    set_before: Vec<usize>,
    set_now: Vec<usize>,
}

impl Matcher<'_> {
    /// The longest stretch that `first[a.0..a.1]` and `second[b.0..b.1]` share: where it
    /// starts in each, and how long it is. Of several, the one that starts earliest in the
    /// first list, and of those the one that starts earliest in the second.
    fn longest(&mut self, a: (usize, usize), b: (usize, usize)) -> (usize, usize, usize) {
        let (mut best_first, mut best_second, mut best) = (a.0, b.0, 0);
        for index in a.0..a.1 {
            if let Some(places) = self.places.get(&self.first[index]) {
                for &place in places {
                    if place < b.0 {
                        continue;
                    }
                    if place >= b.1 {
                        break;
                    }
                    // The length that ends at `place` is kept one further on, so that place 0
                    // has something before it.
                    let length = self.before[place] + 1;
                    self.now[place + 1] = length;
                    self.set_now.push(place + 1);
                    if length > best {
                        (best_first, best_second, best) = (index + 1 - length, place + 1 - length, length);
                    }
                }
            }
            for &place in &self.set_before {
                self.before[place] = 0;
            }
            std::mem::swap(&mut self.before, &mut self.now);
            std::mem::swap(&mut self.set_before, &mut self.set_now);
            self.set_now.clear();
        }
        for &place in &self.set_before {
            self.before[place] = 0;
        }
        self.set_before.clear();
        (best_first, best_second, best)
    }
}

/// The steps that lead from `first` to `second`, in order; stretches that are the same are
/// steps too.
pub fn changes<T: Eq + Hash>(first: &[T], second: &[T]) -> Vec<Change> {
    // Every different item gets a number, so that comparing is cheap.
    let mut numbers: HashMap<&T, u32> = HashMap::new();
    let mut numbered: Vec<u32> = Vec::with_capacity(first.len() + second.len());
    for item in first.iter().chain(second) {
        let next = numbers.len() as u32;
        numbered.push(*numbers.entry(item).or_insert(next));
    }
    let (first_numbers, second_numbers) = numbered.split_at(first.len());
    changes_of(first_numbers, second_numbers)
}

fn changes_of(first: &[u32], second: &[u32]) -> Vec<Change> {
    let mut places: HashMap<u32, Vec<usize>> = HashMap::new();
    for (place, item) in second.iter().enumerate() {
        places.entry(*item).or_default().push(place);
    }
    let mut matcher = Matcher { first, second, places, before: vec![0; second.len() + 1], now: vec![0; second.len() + 1], set_before: Vec::new(), set_now: Vec::new() };

    // The stretches both lists share.
    let mut shared: Vec<(usize, usize, usize)> = Vec::new();
    let mut waiting = vec![((0, first.len()), (0, second.len()))];
    while let Some((a, b)) = waiting.pop() {
        let (at_first, at_second, length) = matcher.longest(a, b);
        if length == 0 {
            continue;
        }
        shared.push((at_first, at_second, length));
        if a.0 < at_first && b.0 < at_second {
            waiting.push(((a.0, at_first), (b.0, at_second)));
        }
        if at_first + length < a.1 && at_second + length < b.1 {
            waiting.push(((at_first + length, a.1), (at_second + length, b.1)));
        }
    }
    shared.sort_unstable();
    // Stretches that follow each other without a gap are one.
    let mut joined: Vec<(usize, usize, usize)> = Vec::with_capacity(shared.len() + 1);
    for (at_first, at_second, length) in shared {
        match joined.last_mut() {
            Some(last) if last.0 + last.2 == at_first && last.1 + last.2 == at_second => last.2 += length,
            _ => joined.push((at_first, at_second, length)),
        }
    }
    joined.push((first.len(), second.len(), 0));
    debug_assert!(matcher.second.len() == second.len());

    let mut steps = Vec::new();
    let (mut in_first, mut in_second) = (0, 0);
    for (at_first, at_second, length) in joined {
        let tag = match (in_first < at_first, in_second < at_second) {
            (true, true) => Some(Tag::Replace),
            (true, false) => Some(Tag::Delete),
            (false, true) => Some(Tag::Insert),
            (false, false) => None,
        };
        if let Some(tag) = tag {
            steps.push(Change { tag, first: (in_first, at_first), second: (in_second, at_second) });
        }
        (in_first, in_second) = (at_first + length, at_second + length);
        if length > 0 {
            steps.push(Change { tag: Tag::Equal, first: (at_first, in_first), second: (at_second, in_second) });
        }
    }
    steps
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_steps_are_those_of_the_engine_this_one_replaces() {
        // What Python's difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes()
        // answers for these pairs: e(qual), r(eplace), d(elete), i(nsert).
        let cases: Vec<(&str, &str, Vec<(char, usize, usize, usize, usize)>)> = vec![
            ("abxcd", "abcd", vec![('e', 0, 2, 0, 2), ('d', 2, 3, 2, 2), ('e', 3, 5, 2, 4)]),
            ("qabxcd", "abycdf", vec![('d', 0, 1, 0, 0), ('e', 1, 3, 0, 2), ('r', 3, 4, 2, 3), ('e', 4, 6, 3, 5), ('i', 6, 6, 5, 6)]),
            ("private Thread currentThread;", "private volatile Thread currentThread;", vec![('e', 0, 6, 0, 6), ('i', 6, 6, 6, 15), ('e', 6, 29, 15, 38)]),
            ("", "abc", vec![('i', 0, 0, 0, 3)]),
            ("abc", "", vec![('d', 0, 3, 0, 0)]),
            ("", "", vec![]),
            ("aaaa", "aa", vec![('e', 0, 2, 0, 2), ('d', 2, 4, 2, 2)]),
            ("abcabcabc", "abcabc", vec![('e', 0, 6, 0, 6), ('d', 6, 9, 6, 6)]),
            ("the quick brown fox", "the quack brown box", vec![('e', 0, 6, 0, 6), ('r', 6, 7, 6, 7), ('e', 7, 16, 7, 16), ('r', 16, 17, 16, 17), ('e', 17, 19, 17, 19)]),
            ("xaxbxcx", "abc", vec![('d', 0, 1, 0, 0), ('e', 1, 2, 0, 1), ('d', 2, 3, 1, 1), ('e', 3, 4, 1, 2), ('d', 4, 5, 2, 2), ('e', 5, 6, 2, 3), ('d', 6, 7, 3, 3)]),
            ("abcdefg", "gfedcba", vec![('i', 0, 0, 0, 6), ('e', 0, 1, 6, 7), ('d', 1, 7, 7, 7)]),
            ("banana", "ananas", vec![('d', 0, 1, 0, 0), ('e', 1, 6, 0, 5), ('i', 6, 6, 5, 6)]),
            ("bdaaacabaaddaba", "daabadababcdbacbabcaaa", vec![('d', 0, 1, 0, 0), ('e', 1, 4, 0, 3), ('d', 4, 7, 3, 3), ('e', 7, 9, 3, 5), ('d', 9, 11, 5, 5), ('e', 11, 15, 5, 9), ('i', 15, 15, 9, 22)]),
            ("bddcddccbbbacdcdcaadbcbd", "aacccddaacdaacdcdc", vec![('r', 0, 3, 0, 4), ('e', 3, 6, 4, 7), ('i', 6, 6, 7, 9), ('e', 6, 7, 9, 10), ('r', 7, 11, 10, 12), ('e', 11, 17, 12, 18), ('d', 17, 24, 18, 18)]),
            ("dcbad", "bcbbdd", vec![('r', 0, 1, 0, 1), ('e', 1, 3, 1, 3), ('r', 3, 4, 3, 4), ('e', 4, 5, 4, 5), ('i', 5, 5, 5, 6)]),
            ("abddcbdcdcdbbabbbbad", "bccabdccbadddddaddababd", vec![('i', 0, 0, 0, 3), ('e', 0, 3, 3, 6), ('r', 3, 4, 6, 7), ('e', 4, 6, 7, 9), ('i', 6, 6, 9, 10), ('e', 6, 7, 10, 11), ('d', 7, 8, 11, 11), ('e', 8, 9, 11, 12), ('d', 9, 10, 12, 12), ('e', 10, 11, 12, 13), ('r', 11, 12, 13, 19), ('e', 12, 15, 19, 22), ('d', 15, 19, 22, 22), ('e', 19, 20, 22, 23)]),
            ("acaaabacaa", "dbcccdaaddd", vec![('r', 0, 1, 0, 2), ('e', 1, 2, 2, 3), ('i', 2, 2, 3, 6), ('e', 2, 4, 6, 8), ('r', 4, 10, 8, 11)]),
            ("cabaccdbabcbacaccbcb", "cbbbdbbdcaacdcbcdccaba", vec![('i', 0, 0, 0, 18), ('e', 0, 4, 18, 22), ('d', 4, 20, 22, 22)]),
        ];
        for (first, second, wanted) in cases {
            let first_letters: Vec<char> = first.chars().collect();
            let second_letters: Vec<char> = second.chars().collect();
            let steps: Vec<(char, usize, usize, usize, usize)> = changes(&first_letters, &second_letters)
                .into_iter()
                .map(|step| {
                    let letter = match step.tag {
                        Tag::Equal => 'e',
                        Tag::Replace => 'r',
                        Tag::Delete => 'd',
                        Tag::Insert => 'i',
                    };
                    (letter, step.first.0, step.first.1, step.second.0, step.second.1)
                })
                .collect();
            assert_eq!(steps, wanted, "{first} -> {second}");
        }
    }

    #[test]
    fn lists_of_anything_can_be_compared() {
        let old = ["one line", "two lines", "three lines"];
        let new = ["one line", "three lines", "four lines"];
        let steps = changes(&old, &new);
        assert_eq!(steps.iter().map(|step| step.tag).collect::<Vec<_>>(), vec![Tag::Equal, Tag::Delete, Tag::Equal, Tag::Insert]);
    }
}
