"""Download pinned pandoc and Typst releases and layout fonts, check their SHA-256 and install them.

Used by Dockerfile.worker; stdlib only, so the image needs no curl or xz.
Update versions and checksums together.

    python3 -I deploy/fetch_tools.py               # pandoc and Typst into /usr/local/bin, fonts too
    python3 -I deploy/fetch_tools.py --fonts-only  # only the fonts
    python3 -I deploy/fetch_tools.py --fonts DIR   # fonts into DIR instead of the default
    python3 -I deploy/fetch_tools.py --harper DIR  # only the Harper grammar checker, into DIR
    python3 -I deploy/fetch_tools.py --browser-tex DIR     # LaTeX as WebAssembly; needs the lz4 program
    python3 -I deploy/fetch_tools.py --browser-render DIR  # pandoc and Typst as WebAssembly, and the fonts

Typst runs with --ignore-system-fonts; the render jobs add the fonts folder below to its font
path (server/dokwizard/render/design.py), so every layout can use these fonts.
"""

import hashlib
import http.client
import io
import json
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

# Waits between tries: GitHub answers 429 for a while when several builds download at once.
RETRY_SECONDS = (5, 15, 45, 90)
MAX_WAIT = 120

PANDOC = "3.9"
TYPST = "0.14.2"
# Harper (writewithharper.com), the grammar checker the editor runs in the browser (ARCHITECTURE.md §6.8).
# Its files go to web/vendor/harper/, which the app or the proxy serves as static files.
HARPER = ("3.2.0", "https://registry.npmjs.org/harper.js/-/harper.js-3.2.0.tgz",
          "99bbcbb4cbd630d2e802fd693a826926b1726ca1ac40ef109127a215d9fa2da6")
HARPER_FILES = ("dist/index.js", "dist/binary.js", "dist/harper_wasm_bg.wasm", "LICENSE")

# Previews rendered in the browser (ARCHITECTURE.md §6.4): pandoc's own WebAssembly build, the same
# version as the worker's, Typst as WebAssembly (typst.ts, on the worker's Typst 0.14) and the small
# WASI layer pandoc needs. Its files go to web/vendor/browser-render/ next to the fonts.
BROWSER_RENDER = [
    ("pandoc", f"https://github.com/jgm/pandoc/releases/download/{PANDOC}/pandoc-{PANDOC}.wasm.zip",
     "db4e31bc0c665cee724a0be507f47a7cbce99eceee15b2165babbb3bcb1fb1a7", {"pandoc.wasm": "pandoc.wasm"}),
    ("typst", "https://registry.npmjs.org/@myriaddreamin/typst-ts-web-compiler/-/typst-ts-web-compiler-0.7.0.tgz",
     "07aa4e9a92632eba4898df1e09c9b91456e3c0c6e0ac8d44375979f2375e4cca",
     {"package/pkg/typst_ts_web_compiler.mjs": "typst_ts_web_compiler.mjs",
      "package/pkg/typst_ts_web_compiler_bg.wasm": "typst_ts_web_compiler_bg.wasm"}),
    ("wasi", "https://registry.npmjs.org/@bjorn3/browser_wasi_shim/-/browser_wasi_shim-0.4.2.tgz",
     "9c0281520d0e99f027ec7c1c79b4036c0f8168ed9bf98aba19db4737a1333782",
     {f"package/dist/{n}": f"wasi/{n}" for n in ("index.js", "wasi.js", "wasi_defs.js", "fd.js", "fs_mem.js",
                                                 "fs_opfs.js", "debug.js", "strace.js")} | {"package/LICENSE-MIT": "wasi/LICENSE"}),
]

TOOLS = {
    "x86_64": [
        ("pandoc", f"https://github.com/jgm/pandoc/releases/download/{PANDOC}/pandoc-{PANDOC}-linux-amd64.tar.gz",
         "872a10c7ec29d5278831d855b11bd4ade0df4d5ec9a089a3197bc63a37eb4003"),
        ("typst", f"https://github.com/typst/typst/releases/download/v{TYPST}/typst-x86_64-unknown-linux-musl.tar.xz",
         "a6044cbad2a954deb921167e257e120ac0a16b20339ec01121194ff9d394996d"),
    ],
    "aarch64": [
        ("pandoc", f"https://github.com/jgm/pandoc/releases/download/{PANDOC}/pandoc-{PANDOC}-linux-arm64.tar.gz",
         "e09b97d7313bd417a35bde6c747c458486ec84f696e1cfd0f8c527cd69c89433"),
        ("typst", f"https://github.com/typst/typst/releases/download/v{TYPST}/typst-aarch64-unknown-linux-musl.tar.xz",
         "491b101aa40a3a7ea82a3f8a6232cabb4e6a7e233810082e5ac812d43fdcd47a"),
    ],
}


FONTS_DIR = Path("/usr/local/share/dokwizard/fonts")
GOOGLE_FONTS = "https://raw.githubusercontent.com/google/fonts/7af0d90b4d532ffa4b041937b560c6df4e7b1e95/ofl"
NOTO = "https://github.com/notofonts/latin-greek-cyrillic/releases/download"
# Static fonts under the SIL Open Font License: (file, url, sha256).
FONT_FILES = [
    ("Tinos-Regular.ttf", f"{GOOGLE_FONTS}/tinos/Tinos-Regular.ttf",
     "60a0e8ef0c04dd5dd69ffe91025fa2ae5836cbd35600a82ba031977557e2cb61"),
    ("Tinos-Bold.ttf", f"{GOOGLE_FONTS}/tinos/Tinos-Bold.ttf",
     "393269dbab8899f938db19783eca5eac92eb431f7ae0ab45b8349ca895f1a06b"),
    ("Tinos-Italic.ttf", f"{GOOGLE_FONTS}/tinos/Tinos-Italic.ttf",
     "5942266ed398b155d7dc23e36833e7ec6be988f2439bdbeb8ef1bede808eaa91"),
    ("Tinos-BoldItalic.ttf", f"{GOOGLE_FONTS}/tinos/Tinos-BoldItalic.ttf",
     "a5de79f0fe863ea0954757acb3d47b3ccd0a930ce3dd5b97230cd3866790a06e"),
    ("Carlito-Regular.ttf", f"{GOOGLE_FONTS}/carlito/Carlito-Regular.ttf",
     "f6418f708baede9789daef5d458c0f53d2a888af9820e8062934e504fedc6595"),
    ("Carlito-Bold.ttf", f"{GOOGLE_FONTS}/carlito/Carlito-Bold.ttf",
     "bb5d20f79b82599ec72983597437373a80f2d2085fa91fc144fd74e876a594db"),
    ("Carlito-Italic.ttf", f"{GOOGLE_FONTS}/carlito/Carlito-Italic.ttf",
     "0b019225e58d702bfedcbd35c21696769f8ee115cb6343f84c2f240312450d1c"),
    ("Carlito-BoldItalic.ttf", f"{GOOGLE_FONTS}/carlito/Carlito-BoldItalic.ttf",
     "b32928186c119599e03ca6a1ffc680fdcb7fac95772f4b95d989cf6cd3861517"),
    ("Cousine-Regular.ttf", f"{GOOGLE_FONTS}/cousine/Cousine-Regular.ttf",
     "1da22250675fc4c42fcf3a9736c44bc0570516105331443b663fd5cfbd1412fe"),
    ("Cousine-Bold.ttf", f"{GOOGLE_FONTS}/cousine/Cousine-Bold.ttf",
     "17c8a7245156d2253531c9e529474937b09d9f641c5ae7695c5e33f22822eef4"),
    ("Cousine-Italic.ttf", f"{GOOGLE_FONTS}/cousine/Cousine-Italic.ttf",
     "ea2a76ae3d0ece9cd59f0d30fdc08dd70e8f5f457beee5b0852a7b50c2286c7c"),
    ("Cousine-BoldItalic.ttf", f"{GOOGLE_FONTS}/cousine/Cousine-BoldItalic.ttf",
     "848e858726fee0ae27b754e4cd6a2755209bf1428a8c91f747696d58c33906c3"),
]
# The fonts built into the typst program, from the same release. The WebAssembly build has none of
# them, so the browser renderer gets them as files.
TYPST_ASSETS = "https://raw.githubusercontent.com/typst/typst-assets/38eadb63561c7481e08520732a3f10b926473d1f/files/fonts"
TYPST_FONT_FILES = [
    ("DejaVuSansMono.ttf", f"{TYPST_ASSETS}/DejaVuSansMono.ttf",
     "b4a6c3e4faab8773f4ff761d56451646409f29abedd68f05d38c2df667d3c582"),
    ("DejaVuSansMono-Bold.ttf", f"{TYPST_ASSETS}/DejaVuSansMono-Bold.ttf",
     "bce60f1b4421acd9ea51ba6623d7024ecbe6817a953e3654df62a5e6bdf8f769"),
    ("DejaVuSansMono-Oblique.ttf", f"{TYPST_ASSETS}/DejaVuSansMono-Oblique.ttf",
     "742097840c541870e8d6dc5c9b37bb1ceeea6c0dedd1d475faf903ef9df734b0"),
    ("DejaVuSansMono-BoldOblique.ttf", f"{TYPST_ASSETS}/DejaVuSansMono-BoldOblique.ttf",
     "91713a71d550bba22c2a6b2bb2a9ad8f9a159e12e4e9f0a5b2677998ba21213e"),
    ("LibertinusSerif-Regular.otf", f"{TYPST_ASSETS}/LibertinusSerif-Regular.otf",
     "fcf06307a77367394fcb0ccb241e59eea70dba3d732be309647611224679c733"),
    ("LibertinusSerif-Bold.otf", f"{TYPST_ASSETS}/LibertinusSerif-Bold.otf",
     "0264914210ed51b3231ebc92ce529e9f2e166ba9eebf0cd4a579558690a27b64"),
    ("LibertinusSerif-Italic.otf", f"{TYPST_ASSETS}/LibertinusSerif-Italic.otf",
     "9a393d63d6e05f620d3dc0190dfd35a8ede58c0808cf0fc9de7fcb9c723e4c24"),
    ("LibertinusSerif-BoldItalic.otf", f"{TYPST_ASSETS}/LibertinusSerif-BoldItalic.otf",
     "47a665259f09f554f5d133d7718cdad43ff462c6a6b2328f38023465e62d57ce"),
    ("LibertinusSerif-Semibold.otf", f"{TYPST_ASSETS}/LibertinusSerif-Semibold.otf",
     "a4b3f28e85881db34695c1f005e4c79233a6caf3a2bd286c9b418c025fb99308"),
    ("LibertinusSerif-SemiboldItalic.otf", f"{TYPST_ASSETS}/LibertinusSerif-SemiboldItalic.otf",
     "397f0d7aba35ae6a988948ae046c14c6b1e0d270fcc6e292b8bc29fd625c6101"),
    ("NewCM10-Regular.otf", f"{TYPST_ASSETS}/NewCM10-Regular.otf",
     "79feac95755b8df2f0be45f55bdaf6c2b3b08f58b1f67518401cf235423e0b84"),
    ("NewCM10-Bold.otf", f"{TYPST_ASSETS}/NewCM10-Bold.otf",
     "d86a61b9956e038b51d172f0030660caf404e1adf5a3d93266ef1790c37c1a99"),
    ("NewCM10-Italic.otf", f"{TYPST_ASSETS}/NewCM10-Italic.otf",
     "ecc561ea03eb21f9623a7c99a6a17e371cf8eddc53039bc347380f40ce6c4d77"),
    ("NewCM10-BoldItalic.otf", f"{TYPST_ASSETS}/NewCM10-BoldItalic.otf",
     "ad0b8aa45ef116f5016d51aeb90aca2a7fa3640a14d3ef9c15b9e74d1a51a041"),
    ("NewCMMath-Regular.otf", f"{TYPST_ASSETS}/NewCMMath-Regular.otf",
     "ad746f5307fed53d8e5d7d201f5054abe73f1f47c51040767d898e3481c6e648"),
    ("NewCMMath-Book.otf", f"{TYPST_ASSETS}/NewCMMath-Book.otf",
     "765b14d6f8a8d3e9b319f168cc1b10dd89df38d34108e75b44013904bb173218"),
    ("NewCMMath-Bold.otf", f"{TYPST_ASSETS}/NewCMMath-Bold.otf",
     "9cf39c5665ca73d4d5921628798126daa7eec4db3b83e0ca617c224d0c0ddd56"),
]
# Noto Serif (the University of Oxford's recommended font) and Noto Sans: static cuts from the release zips.
FONT_ZIPS = [
    (f"{NOTO}/NotoSerif-v2.015/NotoSerif-v2.015.zip",
     "0e9a43c8a4b94ac76f55069ed1d7385bbcaf6b99527a94deb5619e032b7e76c1", "NotoSerif/unhinted/ttf/",
     ["NotoSerif-Regular.ttf", "NotoSerif-Bold.ttf", "NotoSerif-Italic.ttf", "NotoSerif-BoldItalic.ttf"]),
    (f"{NOTO}/NotoSans-v2.015/NotoSans-v2.015.zip",
     "0c34df072a3fa7efbb7cbf34950e1f971a4447cffe365d3a359e2d4089b958f5", "NotoSans/unhinted/ttf/",
     ["NotoSans-Regular.ttf", "NotoSans-Bold.ttf", "NotoSans-Italic.ttf", "NotoSans-BoldItalic.ttf"]),
]


def _download(url: str, dest: Path, digest: str) -> None:
    for wait in (*RETRY_SECONDS, None):
        try:
            with urllib.request.urlopen(url, timeout=300) as resp, dest.open("wb") as out:
                shutil.copyfileobj(resp, out)
            break
        except (OSError, http.client.HTTPException) as exc:
            # Busy servers and broken connections pass; a wrong address (404) doesn't.
            code = exc.code if isinstance(exc, urllib.error.HTTPError) else None
            if wait is None or (code is not None and code not in (408, 429) and code < 500):
                raise
            asked = exc.headers.get("Retry-After", "") if code else ""
            wait = min(max(wait, int(asked) if asked.isdecimal() else 0), MAX_WAIT)
            print(f"{url}: {exc}; trying again in {wait} s", file=sys.stderr, flush=True)
            time.sleep(wait)
    actual = hashlib.sha256(dest.read_bytes()).hexdigest()
    if actual != digest:
        sys.exit(f"{url}: checksum mismatch ({actual})")


def install_fonts(dest: Path, extra: list[tuple[str, str, str]] = ()) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        for name, url, digest in [*FONT_FILES, *extra]:
            if (dest / name).is_file() and hashlib.sha256((dest / name).read_bytes()).hexdigest() == digest:
                continue
            _download(url, Path(tmp) / name, digest)
            shutil.copyfile(Path(tmp) / name, dest / name)
        for url, digest, prefix, names in FONT_ZIPS:
            if all((dest / n).is_file() for n in names):
                continue
            archive = Path(tmp) / "fonts.zip"
            _download(url, archive, digest)
            with zipfile.ZipFile(archive) as zf:
                for n in names:
                    (dest / n).write_bytes(zf.read(prefix + n))
            archive.unlink()
    for f in dest.iterdir():
        f.chmod(0o644)
    dest.chmod(0o755)
    print(f"installed {len(FONT_FILES) + len(extra) + sum(len(z[3]) for z in FONT_ZIPS)} fonts into {dest}")


def install(name: str, url: str, digest: str, dest: Path) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        archive = Path(tmp) / "archive"
        _download(url, archive, digest)
        with tarfile.open(archive) as tar:
            member = next(m for m in tar.getmembers() if m.isfile() and Path(m.name).name == name)
            src = tar.extractfile(member)
            target = dest / name
            with target.open("wb") as out:
                shutil.copyfileobj(src, out)
            target.chmod(0o755)
    print(f"installed {name} from {url}")


def install_harper(dest: Path) -> None:
    version, url, digest = HARPER
    dest.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        archive = Path(tmp) / "harper.tgz"
        _download(url, archive, digest)
        with tarfile.open(archive) as tar:
            for member in tar.getmembers():
                rel = member.name.removeprefix("package/")
                # The entry points and the module they share (its name carries a content hash).
                if member.isfile() and (rel in HARPER_FILES or (rel.startswith("dist/BinaryModule-")
                                                                and rel.endswith(".js"))):
                    target = dest / Path(rel).name
                    with tar.extractfile(member) as src, target.open("wb") as out:
                        shutil.copyfileobj(src, out)
                    target.chmod(0o644)
    (dest / "VERSION").write_text(version + "\n")
    print(f"installed Harper {version} into {dest}")


def install_browser_render(dest: Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        for name, url, digest, wanted in BROWSER_RENDER:
            archive = Path(tmp) / name
            _download(url, archive, digest)
            if url.endswith(".zip"):
                with zipfile.ZipFile(archive) as zf:
                    found = {n: zf.read(n) for n in zf.namelist() if n in wanted}
            else:
                with tarfile.open(archive) as tar:
                    found = {m.name: tar.extractfile(m).read() for m in tar.getmembers() if m.isfile() and m.name in wanted}
            missing = set(wanted) - set(found)
            if missing:
                sys.exit(f"{name}: missing {', '.join(sorted(missing))}")
            for src, rel in wanted.items():
                target = dest / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(found[src])
                target.chmod(0o644)
    install_fonts(dest / "fonts", TYPST_FONT_FILES)
    (dest / "VERSION").write_text(f"pandoc {PANDOC}, typst.ts 0.7.0 (Typst {TYPST}), browser_wasi_shim 0.4.2\n")
    print(f"installed the browser renderer into {dest}")


# TeX Live 2026 compiled to WebAssembly (BusyTeX, AGPL-3.0, github.com/TeXlyre/busytex): pdfTeX, XeTeX,
# LuaTeX, BibTeX and makeindex in one program, and biber. The browser fetches single files of the TeX tree
# when TeX opens them, so the tree is installed unpacked.
BUSYTEX = ("https://github.com/TeXlyre/busytex/releases/download/"
           "build_wasm_46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86_31802832436_1")
BUSYTEX_FILES = {
    "busytex.js": "875b87795162cb26b15bd93cffa2e8739bcb900d623ab904029b39402508a1a4",
    "busytex.wasm": "8d1988fc58cd1611c3cbd6bd986c3e607e5ff44f1d94252207ff7aae4cee72e0",
    "biber.js": "f097b241ec1dfaff8c43b7c3e242a85c535d4a24b6252288da869d1a8b465c08",
    "biber.wasm": "6c2ddccf3b95e06b419d4aee5f88ef10ddec658ce760fabb34d7145371ff18c5",
    "biber.data": "9ea1357e6180477479b5edfe17538ba655ebebc03142a195d85fb1d47899df21",
}
BUSYTEX_TREE = {
    "texlive-extra.js": "6c935b358ababde879aa2c62b48601d6e6be4ee7f3f9ed86c7f49136b803d618",
    "texlive-extra.data": "9ae117b8fd7eacc13430296278d63603070f083c6f1e647937a6866874c726ae",
}
# Journal classes, algorithms and languages the tree above lacks, from the packages the worker image has.
TEX_DEBS = [
    ("texlive-extra/texlive-science_2024.20250309-2_all.deb", "20250315T025205Z",
     "452596eb7ab5ee08ff1664a8586e243e561ff675abb88d2f764b38113c688adc"),
    ("texlive-extra/texlive-publishers_2024.20250309-2_all.deb", "20250315T025205Z",
     "213656c0c3e6014f99bc3c5da07196501fb9b9bc748d32c92a30c2b8050c1b34"),
    ("texlive-lang/texlive-lang-german_2024.20250309-1_all.deb", "20250314T145501Z",
     "f36cb5306e619f7c6c77cdc57317fd47bbcb5d7e2ed6fea18bb9d89a2bc377ae"),
    ("texlive-lang/texlive-lang-french_2024.20250309-1_all.deb", "20250314T145501Z",
     "2e2573bb70c6d2d03c46fd7fa5d21a2c421c0d9971a695d239a09104431973aa"),
    ("texlive-lang/texlive-lang-spanish_2024.20250309-1_all.deb", "20250314T145501Z",
     "c4f35a0bdea084ac0f5ce8cc9e2f39cf48e6451f90dd189999dfc0fc4cc170f2"),
    ("texlive-lang/texlive-lang-italian_2024.20250309-1_all.deb", "20250314T145501Z",
     "beacb3478dfcb688b33be935a83b76d41d7134a5f34a8cd82b577a553286a05a"),
    ("texlive-lang/texlive-lang-portuguese_2024.20250309-1_all.deb", "20250314T145501Z",
     "35e466e29040fbc07d75662df9872f32cb9c5f57e0e623f9cd79b290bbd48c07"),
    ("texlive-lang/texlive-lang-european_2024.20250309-1_all.deb", "20250314T145501Z",
     "306002fa3aa3b987739fe87dac369ad90a31a54843e33aa74396263681c283df"),
]
TEX_DIST = "texlive/texmf-dist/"
# What building a document never opens, and the large icon and flag collections.
TEX_SKIP = re.compile(r"/fonts/(afm|source|pk|gf)/|/(xdvi|metapost|metafont|mft|psutils|texconfig|ttf2pk)/|\.log$|/ls-R$"
                      r"|/tex/latex/(openmoji|hwemoji|utfsym|worldflags|twemojis|tablericons|vscodeicons|euromoney)/")
TEX_DEB_KEEP = re.compile(r"(tex|bibtex/(bst|bib|csf)|makeindex|fonts/(tfm|vf|type1|enc|opentype))/")
TEX_FONTS_CONF = """<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
<!-- The families XeTeX finds by name. Fonts asked for by file name need no entry here. -->
<dir>/texlive/texmf-dist/fonts/opentype/public/lm</dir>
<dir>/texlive/texmf-dist/fonts/opentype/public/lm-math</dir>
<dir>/texlive/texmf-dist/fonts/opentype/public/tex-gyre</dir>
<dir>/texlive/texmf-dist/fonts/opentype/public/tex-gyre-math</dir>
<dir>/project</dir>
</fontconfig>
"""


def _lz4_blocks(data: bytes, table: dict) -> bytes:
    """The packed tree is a row of bare LZ4 blocks. The standard library has no LZ4, so they are put into
    an LZ4 frame for the lz4 program."""
    out = bytearray(bytes.fromhex("04224d18604082"))
    for start, size, packed in zip(table["offsets"], table["sizes"], table["successes"], strict=True):
        out += (size if packed else size | 0x80000000).to_bytes(4, "little") + data[start:start + size]
    out += bytes(4)
    return subprocess.run(["lz4", "-dc"], input=bytes(out), stdout=subprocess.PIPE, check=True).stdout


def _deb_files(path: Path):
    """(name below texmf-dist, contents) of a Debian package, which is an ar archive with a tar in it."""
    with path.open("rb") as f:
        f.seek(8)
        while len(head := f.read(60)) == 60:
            size = int(head[48:58])
            if head[:16].startswith(b"data.tar"):
                with tarfile.open(fileobj=io.BytesIO(f.read(size))) as tar:
                    for member in tar:
                        name = member.name.removeprefix("./").removeprefix("usr/share/texlive/texmf-dist/")
                        if member.isfile() and name != member.name.removeprefix("./"):
                            yield name, lambda member=member: tar.extractfile(member).read()
                return
            f.seek(size + size % 2, 1)


def install_browser_tex(dest: Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    tree = dest / "tree"
    index: dict[str, int] = {}

    def put(rel: str, data: bytes) -> None:
        target = tree / rel
        if tree.resolve() not in target.resolve().parents:
            sys.exit(f"unexpected path {rel}")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        index[rel] = len(data)

    with tempfile.TemporaryDirectory() as tmp:
        for name, digest in BUSYTEX_FILES.items():
            _download(f"{BUSYTEX}/{name}", dest / name, digest)
        for name, digest in BUSYTEX_TREE.items():
            _download(f"{BUSYTEX}/{name}", Path(tmp) / name, digest)
        script = (Path(tmp) / "texlive-extra.js").read_text(encoding="utf-8")
        decode = json.JSONDecoder().raw_decode
        table, _ = decode(script, script.index("compressedData = ") + len("compressedData = "))
        files, _ = decode(script, script.rindex("loadPackage(") + len("loadPackage("))
        data = _lz4_blocks((Path(tmp) / "texlive-extra.data").read_bytes(), table)
        if len(data) != files["files"][-1]["end"]:
            sys.exit("the TeX tree didn't unpack to its full size")
        for f in files["files"]:
            if not TEX_SKIP.search(f["filename"]):
                put(f["filename"].lstrip("/"), data[f["start"]:f["end"]])
        del data
        have = {rel.rsplit("/", 1)[-1] for rel in index}
        maps = []
        for pool, stamp, digest in TEX_DEBS:
            deb = Path(tmp) / "package.deb"
            try:
                _download(f"https://deb.debian.org/debian/pool/main/t/{pool}", deb, digest)
            except (OSError, http.client.HTTPException):  # replaced in the pool: the archive keeps every version
                _download(f"https://snapshot.debian.org/archive/debian/{stamp}/pool/main/t/{pool}", deb, digest)
            for name, contents in _deb_files(deb):
                base = name.rsplit("/", 1)[-1]
                if name.startswith("fonts/map/") and base.endswith(".map") and base not in have:
                    maps.append(contents())
                elif TEX_DEB_KEEP.match(name) and base not in have:
                    put(TEX_DIST + name, contents())
            have = {rel.rsplit("/", 1)[-1] for rel in index}
    for name in ("pdftex.map", "psfonts.map"):
        for rel in [r for r in index if r.endswith("/" + name)]:
            put(rel, b"\n".join([(tree / rel).read_bytes(), *maps]))
    put("texlive/fonts.conf", TEX_FONTS_CONF.encode())
    # kpathsea looks files up in ls-R, and the browser in index.json: {folder: [name, size, name, size, …]}.
    folders: dict[str, list] = {}
    for rel in sorted(index):
        folder, _, name = rel.rpartition("/")
        folders.setdefault(folder, []).append(name)
    for root in (TEX_DIST, TEX_DIST + "texmf-var/"):
        lines = ["% ls-R -- filename database for kpathsea; do not change this line."]
        for folder, names in folders.items():
            if (folder + "/").startswith(root) and (root != TEX_DIST or "/texmf-var" not in folder):
                lines += ["", f"./{(folder + '/')[len(root):]}".rstrip("/") + ":", *names]
        put(root + "ls-R", ("\n".join(lines) + "\n").encode())
    folders = {}
    for rel in sorted(index):
        folder, _, name = rel.rpartition("/")
        folders.setdefault(folder, []).extend([name, index[rel]])
    listing = json.dumps(folders, separators=(",", ":"))
    (dest / "index.json").write_text(listing)
    write_browser_tex_version(dest)
    for f in dest.rglob("*"):
        f.chmod(0o755 if f.is_dir() else 0o644)
    print(f"installed TeX for the browser into {dest}: {len(index)} files, {sum(index.values()) >> 20} MB")


def write_browser_tex_version(dest: Path) -> None:
    """The version names the browser's store of TeX files. It says what goes into the tree, so the app
    image, which has no tree, gets the same one."""
    dest.mkdir(parents=True, exist_ok=True)
    parts = [BUSYTEX, BUSYTEX_FILES, BUSYTEX_TREE, TEX_DEBS, TEX_SKIP.pattern, TEX_DEB_KEEP.pattern, TEX_FONTS_CONF]
    digest = hashlib.sha256(json.dumps(parts).encode()).hexdigest()[:12]
    (dest / "VERSION").write_text(f"texlive-2026-{digest}\n")


def main() -> None:
    args = sys.argv[1:]
    if "--browser-tex-version" in args:
        write_browser_tex_version(Path(args[args.index("--browser-tex-version") + 1]))
        return
    if "--browser-tex" in args:
        install_browser_tex(Path(args[args.index("--browser-tex") + 1]))
        return
    if "--browser-render" in args:
        install_browser_render(Path(args[args.index("--browser-render") + 1]))
        return
    if "--harper" in args:
        install_harper(Path(args[args.index("--harper") + 1]))
        return
    fonts = FONTS_DIR
    if "--fonts" in args:
        fonts = Path(args[args.index("--fonts") + 1])
    install_fonts(fonts)
    if "--fonts-only" in args or "--fonts" in args:
        return
    arch = platform.machine()
    if arch not in TOOLS:
        sys.exit(f"unsupported architecture {arch}")
    for name, url, digest in TOOLS[arch]:
        install(name, url, digest, Path("/usr/local/bin"))


if __name__ == "__main__":
    main()
