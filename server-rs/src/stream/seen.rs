use std::collections::{HashSet, VecDeque};
use std::hash::{DefaultHasher, Hasher};

const KEPT: usize = 5000;

/// The last trade ids, to drop the repeats of overlapping reads. It keeps hashes: ids are long texts.
#[derive(Default)]
pub struct Seen {
    order: VecDeque<u64>,
    ids: HashSet<u64>,
}

impl Seen {
    pub fn is_new(&mut self, id: &str) -> bool {
        let mut hasher = DefaultHasher::new();
        hasher.write(id.as_bytes());
        let hash = hasher.finish();
        if !self.ids.insert(hash) {
            return false;
        }
        self.order.push_back(hash);
        if self.order.len() > KEPT
            && let Some(oldest) = self.order.pop_front()
        {
            self.ids.remove(&oldest);
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forgets_the_oldest() {
        let mut seen = Seen::default();
        assert!(seen.is_new("0"));
        assert!(!seen.is_new("0"));
        for id in 1..=KEPT {
            assert!(seen.is_new(&id.to_string()));
        }
        assert!(!seen.is_new("1"));
        assert!(seen.is_new("0"));
        assert_eq!(seen.ids.len(), KEPT);
    }
}
