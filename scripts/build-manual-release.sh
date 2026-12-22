#!/usr/bin/env bash
# Native, manually installed fork builds. No signing secrets or upstream feeds.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(node -p "require('./package.json').version")
host=$(rustc -vV | awk '/^host:/ {print $2}' | tr -d '\r')
ext=
case "$host" in
  aarch64-apple-darwin) platform=macos-arm64; bundles=app ;;
  x86_64-unknown-linux-gnu) platform=linux-x64; bundles=deb,rpm ;;
  x86_64-pc-windows-msvc) platform=windows-x64; bundles=nsis; ext=.exe ;;
  *) echo "Unsupported release host: $host" >&2; exit 1 ;;
esac

export VITE_MANUAL_UPDATES=true VITE_SENTRY_DSN=''
unset APPLE_SIGNING_IDENTITY TAURI_SIGNING_PRIVATE_KEY
export CARGO_TARGET_DIR="$PWD/src-tauri/target"
if [[ -n "$ext" ]]; then CARGO_TARGET_DIR=$(cygpath -w "$CARGO_TARGET_DIR"); fi
target=src-tauri/target
release="$target/release"
out="release-artifacts/$version/$platform"
mkdir -p "$target/manual" "$out"
(cd src-tauri && cargo build --locked --release --bin codex_monitor_daemon --bin codex_monitor_daemonctl)
for bin in codex_monitor_daemon codex_monitor_daemonctl; do
  cp "$release/$bin$ext" "$target/manual/$bin-$host$ext"
done
npm run tauri -- build --ci --no-sign --config src-tauri/tauri.manual.conf.json --bundles "$bundles" -- --locked
git diff --exit-code -- src-tauri/Cargo.lock package-lock.json
base="$out/CodexMonitor_${version}_$platform"
case "$platform" in
  macos-arm64)
    app="$release/bundle/macos/Codex Monitor.app"
    test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")" = "$version"
    for bin in codex-monitor codex_monitor_daemon codex_monitor_daemonctl; do
      exe="$app/Contents/MacOS/$bin"
      lipo -verify_arch arm64 "$exe"
      if otool -L "$exe" | grep -E '^[[:space:]]+/(opt|usr/local|Users)/'; then
        echo "Non-system library in $bin" >&2; exit 1
      fi
      codesign --force --sign - "$exe"
    done
    codesign --force --sign - --entitlements src-tauri/Entitlements.plist "$app"
    codesign --verify --deep --strict "$app"
    root=$(mktemp -d)
    ditto "$app" "$root/Codex Monitor.app"
    ln -s /Applications "$root/Applications"
    hdiutil create -ov -format UDZO -volname "Codex Monitor" -srcfolder "$root" "$base.dmg"
    hdiutil verify "$base.dmg"
    ;;
  linux-x64)
    cp "$release"/bundle/deb/*_"$version"_amd64.deb "$base.deb"
    cp "$release"/bundle/rpm/*-"$version"-*.rpm "$base.rpm"
    test "$(dpkg-deb -f "$base.deb" Version)" = "$version"
    test "$(rpm -qp --queryformat '%{VERSION}' "$base.rpm")" = "$version"
    dpkg-deb -c "$base.deb" > "$target/manual/deb.files"
    rpm -qlp "$base.rpm" > "$target/manual/rpm.files"
    for bin in codex-monitor codex_monitor_daemon codex_monitor_daemonctl; do
      grep "/bin/$bin$" "$target/manual/deb.files"
      grep "/bin/$bin$" "$target/manual/rpm.files"
    done
    ;;
  windows-x64)
    cp "$release"/bundle/nsis/*_"$version"_x64-setup.exe "$base-setup.exe"
    test "$(head -c 2 "$base-setup.exe")" = MZ
    ;;
esac
