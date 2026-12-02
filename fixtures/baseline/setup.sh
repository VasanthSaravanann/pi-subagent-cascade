#!/bin/sh
# C8 — the PREEXISTING branch: the gate already fails at HEAD, but the caller
# said the gate is expected to be *green*, i.e. they believe the breakage came
# from their own change. Nothing may be routed: a red baseline cannot be
# attributed to a model. Assert exactly one ledger row (tier="baseline",
# outcome=PREEXISTING, costUsd=0) and `escalatedTo: null`.
#
# Compare with `fixtures/rust-t0`, which is the same red-at-HEAD repo shape but
# calls with expect="red" — there the red baseline is the target.
set -eu
DEST=${1:-/tmp/cascade-verify/c8}
rm -rf "$DEST"
mkdir -p "$DEST/src"
cd "$DEST"
git init -q .
printf '/target\nCargo.lock\n' > .gitignore
cat > Cargo.toml <<'TOML'
[package]
name = "c8"
version = "0.1.0"
edition = "2021"
TOML
cat > src/lib.rs <<'RS'
pub fn add(a: i32, b: i32) -> i32 {
    a - b
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adds() {
        assert_eq!(add(1, 1), 2);
    }
}
RS
git add -A
git -c user.name=fixture -c user.email=fixture@local commit -qm base
echo "fixture ready at $DEST"
echo "call: gate=\"cargo test --quiet\" expect=\"green\""
echo "assert: outcome=PREEXISTING, 1 row tier=baseline costUsd=0, escalatedTo=null, no model dispatched"
