#!/bin/sh
set -eu
cd "$(dirname "$0")"
export BLOOD_CALLS=off BLOOD_TOOLCHAIN_AUTO=0
compiler=${BLOOD:-blood}
"$compiler" --version
"$compiler" check
"$compiler" lint
"$compiler" build scancat --target wasm32-unknown-unknown --emit cdylib --release --opt 3 -o ../js/scancat.wasm

chmod 644 ../js/scancat.wasm
