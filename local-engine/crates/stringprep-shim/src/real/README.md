# stringprep 0.1.5, as published

The three source files in this folder are the crate [stringprep](https://crates.io/crates/stringprep)
version 0.1.5 by Steven Fackler, unchanged (`lib.rs` is called `mod.rs` here). They are under the
licences next to them: MIT or Apache-2.0, at your choice.

Why a copy: the crate around this folder takes the place of `stringprep` for the whole workspace
(see `../../Cargo.toml` and `[patch.crates-io]` in `local-engine/Cargo.toml`), so the published crate cannot be
a dependency of anything in it any more. To update, replace the three files with those of a newer
release and run the tests of this crate.
