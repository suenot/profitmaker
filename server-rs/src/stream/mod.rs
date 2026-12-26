//! Live topics: one upstream per topic, however many clients follow it.

mod book;
mod follow;
mod footprints;
mod hub;
mod outbox;
mod pages;
mod seen;
mod source;
mod tape;
#[cfg(test)]
mod tests;
mod topic;

pub use hub::{Client, Hub, Task, Watch};
pub use outbox::{Frame, Outbox};
pub use pages::{Change, OpenPage, Pages, UiAnswer};
pub use topic::Event;
