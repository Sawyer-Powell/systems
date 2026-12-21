lint:
    cargo clippy --manifest-path internal/Cargo.toml --all-targets -- -D unsafe_code

check *args:
    #!/usr/bin/env sh
    set -eu
    if [ -n "${ALLOY_BIN:-}" ] || command -v alloy6 >/dev/null 2>&1; then
        cargo run --quiet --manifest-path internal/Cargo.toml -- model check {{args}}
    else
        nix shell nixpkgs#alloy6 -c cargo run --quiet --manifest-path internal/Cargo.toml -- model check {{args}}
    fi

alloy *args:
    #!/usr/bin/env sh
    set -eu
    if [ -n "${ALLOY_BIN:-}" ] || command -v alloy6 >/dev/null 2>&1; then
        cargo run --quiet --manifest-path internal/Cargo.toml -- model gui {{args}}
    else
        nix shell nixpkgs#alloy6 -c cargo run --quiet --manifest-path internal/Cargo.toml -- model gui {{args}}
    fi

test:
    cargo test --manifest-path internal/Cargo.toml
