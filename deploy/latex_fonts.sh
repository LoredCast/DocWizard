#!/bin/sh
# latex_fonts.sh FAMILY…: take these families from Debian's texlive-fonts-extra (1.7 GB) and register them,
# then list all fonts by name for LuaLaTeX. Everything goes below /usr/share, which is what the engines may
# read by full path (TEX_TREES in the worker).
set -eu
tree=/usr/share/texmf
work=$(mktemp -d)
cd "$work"
apt-get update
apt-get download texlive-fonts-extra
mkdir all
dpkg-deb --fsys-tarfile texlive-fonts-extra_*.deb | tar -x -C all ./usr/share/texlive/texmf-dist
cd all/usr/share/texlive/texmf-dist
mkdir -p "$tree"
for family in "$@"; do
  found=$(find fonts tex -type d -name "$family")
  [ -n "$found" ] || { echo "no such font family: $family" >&2; exit 1; }
  for dir in $found; do
    mkdir -p "$tree/$(dirname "$dir")"
    cp -r "$dir" "$tree/$dir"
  done
done
cd /
rm -rf "$work" /var/lib/apt/lists/*
mktexlsr
for family in "$@"; do
  find "$tree/fonts/map/dvips/$family" -name '*.map' -printf 'Map %f\n' 2>/dev/null || true
done | sort -u > /tmp/maps
mkdir -p /usr/local/share/texmf/web2c # updmap reads the updmap.cfg of every tree
mv /tmp/maps /usr/local/share/texmf/web2c/updmap.cfg
mktexlsr
updmap-sys
# A job can't make this list itself (openin_any = p); the worker gives each LaTeX job a copy.
luaotfload-tool --update --force
mkdir -p /usr/share/docwizard-tex
cp -r /var/lib/texmf/luatex-cache /usr/share/docwizard-tex/
