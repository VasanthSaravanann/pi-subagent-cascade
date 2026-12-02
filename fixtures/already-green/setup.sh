#!/bin/sh
# C7 — the already-green branch: a gate that passes at HEAD, called with
# expect="green" (the default). No model may be dispatched and nothing may be
# spent; the run must return `alreadyGreen: true` with `$0` and no tier row.
#
# This fixture is why the hardcoded `expect === "red" && baselineGreen` guard
# was replaced by `preflightDecision` (2 Dec): on a green HEAD with expect
# "green" the old guard fell through to the ladder and billed $0.00271 for a
# PASS that changed nothing.
set -eu
DEST=${1:-/tmp/cascade-verify/c7}
rm -rf "$DEST"
mkdir -p "$DEST/src"
cd "$DEST"
git init -q .
printf '/target\nCargo.lock\n' > .gitignore
cat > Cargo.toml <<'TOML'
[package]
name = "c7"
version = "0.1.0"
edition = "2021"
TOML
cat > src/lib.rs <<'RS'
pub fn add(a: i32, b: i32) -> i32 {
    a + b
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
echo "assert: outcome=PASS, alreadyGreen=true, 0 ledger rows, \$0 spent, tree untouched"
echo "also: -- the same repo with expect=\"red\" -- also already-green, \$0 (the premise holds already)"
