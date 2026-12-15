#!/usr/bin/env bash
set -euo pipefail

UUID="desknote@local"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC_DIR="$ROOT_DIR/extension"
DEST_DIR="$HOME/.local/share/gnome-shell/extensions/$UUID"

usage() {
    cat <<EOF
Usage: $(basename "$0") [OPTION]

Options:
  (default)     Compile schema and copy extension to $DEST_DIR
  --link        Compile schema and symlink $SRC_DIR -> $DEST_DIR (dev mode)
  --enable      Install (if missing) and enable extension via gnome-extensions
  --disable     Disable extension
  --prefs       Open DeskNote preferences window
  --uninstall   Disable and remove installed extension
  -h, --help    Show this help
EOF
}

compile_schema() {
    echo "[DeskNote] Compiling GSettings schema..."
    glib-compile-schemas --strict "$SRC_DIR/schemas"
}

install_copy() {
    compile_schema
    mkdir -p "$(dirname "$DEST_DIR")"
    rm -rf "$DEST_DIR"
    cp -a "$SRC_DIR" "$DEST_DIR"
    echo "[DeskNote] Installed to: $DEST_DIR"
}

install_link() {
    compile_schema
    mkdir -p "$(dirname "$DEST_DIR")"
    rm -rf "$DEST_DIR"
    ln -s "$SRC_DIR" "$DEST_DIR"
    echo "[DeskNote] Symlinked: $DEST_DIR -> $SRC_DIR"
}

ACTION="${1:-copy}"
case "$ACTION" in
    copy)
        install_copy
        echo "[DeskNote] Run: gnome-extensions enable $UUID"
        echo "[DeskNote] Note: On Wayland, if GNOME Shell doesn't list $UUID yet, log out and log back in once."
        ;;
    --link)
        install_link
        echo "[DeskNote] Run: gnome-extensions enable $UUID"
        ;;
    --enable)
        if [[ ! -e "$DEST_DIR" ]]; then
            install_copy
        fi
        gnome-extensions enable "$UUID"
        echo "[DeskNote] Enabled: $UUID"
        ;;
    --disable)
        gnome-extensions disable "$UUID"
        echo "[DeskNote] Disabled: $UUID"
        ;;
    --prefs)
        gnome-extensions prefs "$UUID"
        ;;
    --uninstall)
        gnome-extensions disable "$UUID" 2>/dev/null || true
        rm -rf "$DEST_DIR"
        echo "[DeskNote] Uninstalled: $UUID"
        ;;
    -h|--help)
        usage
        ;;
    *)
        echo "Unknown option: $ACTION" >&2
        usage >&2
        exit 1
        ;;
esac
