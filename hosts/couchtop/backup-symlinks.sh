#!/bin/sh
# Recreates the live paths that are symlinked into /bigdata/backup.
# Canonical source: hosts/couchtop/backup-symlinks.sh; NixOS activation
# installs it to /bigdata/backup/symlink.sh and runs it. Idempotent.
# Usage: symlink.sh [--check]
set -u
B=/bigdata/backup
mode=fix
[ "${1:-}" = "--check" ] && mode=check
fail=0

link() {
  dst=$1
  src=$B/$2
  if [ ! -e "$src" ]; then
    echo "missing backup target: $src" >&2
    fail=1
    return
  fi
  if [ -L "$dst" ]; then
    if [ "$(readlink "$dst")" = "$src" ]; then
      return 0
    fi
    if [ "$mode" = check ]; then
      echo "wrong symlink: $dst -> $(readlink "$dst") (want $src)"
      fail=1
      return
    fi
    ln -sfn "$src" "$dst"
    echo "updated: $dst -> $src"
    return
  fi
  if [ -e "$dst" ]; then
    echo "refusing: $dst is a real file/dir (move it into $src first)" >&2
    fail=1
    return
  fi
  if [ "$mode" = check ]; then
    echo "missing symlink: $dst -> $src"
    fail=1
    return
  fi
  ln -s "$src" "$dst"
  echo "linked: $dst -> $src"
}

link /bigdata/calibre               books/calibre
link /bigdata/calibre-config        books/calibre-config
link /bigdata/audiobooks            books/audiobooks
link /bigdata/phones                photos
link /bigdata/calibre-web           state/calibre-web
link /bigdata/audiobookshelf        state/audiobookshelf
link /bigdata/navidrome             state/navidrome
link /home/sawyer/Documents         documents
link /home/sawyer/Desktop           home/desktop
link /home/sawyer/Pictures          home/pictures
link /home/sawyer/Sync              home/sync
link /home/sawyer/.ssh              home/ssh
link /home/sawyer/.gnupg            home/gnupg
link /home/sawyer/.config/calibre   home/config-calibre
link "/home/sawyer/.local/share/Bay 12 Games/Dwarf Fortress" games/df

exit "$fail"
