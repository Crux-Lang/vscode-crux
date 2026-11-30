#!/usr/bin/env python3
"""Package the Crux VS Code extension into an OPC-compliant .vsix archive."""

import json
import os
import struct
import xml.sax.saxutils as xml_utils
import zipfile
import zlib

EXT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

CONTENT_TYPES_XML = """<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".json" ContentType="application/json"/>
  <Default Extension=".js" ContentType="application/javascript"/>
  <Default Extension=".md" ContentType="text/markdown"/>
  <Default Extension=".png" ContentType="image/png"/>
  <Default Extension=".svg" ContentType="image/svg+xml"/>
  <Default Extension=".code-snippets" ContentType="application/json"/>
  <Default Extension=".vsixmanifest" ContentType="text/xml"/>
  <Default Extension="" ContentType="text/plain"/>
</Types>
"""

PACKAGE_FILES = [
    "package.json",
    "README.md",
    "CHANGELOG.md",
    "LICENSE",
    "NOTICE",
    "assets/crux-logo.png",
    "assets/crux-file.svg",
    "assets/rxd-file.svg",
    "assets/generic-file.svg",
    "assets/folder.svg",
    "assets/folder-open.svg",
    "icons/crux-icon-theme.json",
    "language-configuration/crux.language-configuration.json",
    "language-configuration/rxd.language-configuration.json",
    "syntaxes/crux.tmLanguage.json",
    "syntaxes/rxd.tmLanguage.json",
    "snippets/crux.code-snippets",
    "snippets/rxd.code-snippets",
    "src/extension.js",
    "src/binary.js",
    "src/lsp_client.js",
    "src/providers.js",
    "src/test_explorer.js",
    "src/web/extension.js",
]


def _png_chunk(tag: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(tag + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)


def generate_logo_png(out_path: str, size: int = 128) -> None:
    """Render a minimal 128x128 RGBA PNG icon without requiring Pillow."""
    cx = size / 2.0
    cy = size / 2.0
    radius = 22.0
    raw = bytearray()

    for y in range(size):
        raw.append(0)
        for x in range(size):
            dx = abs(x - cx)
            dy = abs(y - cy)
            bx = max(dx - (cx - radius - 4), 0.0)
            by = max(dy - (cy - radius - 4), 0.0)
            dist = (bx * bx + by * by) ** 0.5
            if dist > radius:
                raw.extend((0, 0, 0, 0))
                continue

            t = (x + y) / float(size * 2)
            r = int(56 + t * (99 - 56))
            g = int(189 + t * (102 - 189))
            b = int(248 + t * (241 - 248))

            center_dist = ((x - cx) ** 2 + (y - cy) ** 2) ** 0.5
            if dist > radius - 5.0:
                raw.extend((r, g, b, 255))
            elif center_dist < 9.0:
                raw.extend((248, 250, 252, 255))
            elif dx < 36.0 and dy < 36.0 and abs(dx - dy) < 7.5:
                raw.extend((r, g, b, 255))
            else:
                raw.extend((15, 23, 42, 255))

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    png = (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + _png_chunk(b"IEND", b"")
    )
    with open(out_path, "wb") as f:
        f.write(png)


def build_manifest(pkg: dict) -> str:
    pub = xml_utils.escape(pkg["publisher"])
    name = xml_utils.escape(pkg["name"])
    ver = xml_utils.escape(pkg["version"])
    display = xml_utils.escape(pkg["displayName"])
    desc = xml_utils.escape(pkg["description"])
    tags = xml_utils.escape(",".join(pkg.get("keywords", [])))
    categories = xml_utils.escape(",".join(pkg.get("categories", [])))
    engine = xml_utils.escape(pkg["engines"]["vscode"])

    return f"""<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="{name}" Version="{ver}" Publisher="{pub}"/>
    <DisplayName>{display}</DisplayName>
    <Description xml:space="preserve">{desc}</Description>
    <Tags>{tags}</Tags>
    <Categories>{categories}</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="{engine}"/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value=""/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value=""/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="ui,workspace,web"/>
    </Properties>
    <License>extension/LICENSE</License>
    <Icon>extension/assets/crux-logo.png</Icon>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code"/>
  </Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.Changelog" Path="extension/CHANGELOG.md" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="extension/assets/crux-logo.png" Addressable="true"/>
  </Assets>
</PackageManifest>
"""


def main() -> None:
    logo_path = os.path.join(EXT_ROOT, "assets", "crux-logo.png")
    if not os.path.exists(logo_path):
        generate_logo_png(logo_path)

    with open(os.path.join(EXT_ROOT, "package.json"), "r", encoding="utf-8") as f:
        pkg = json.load(f)

    vsix_path = os.path.join(EXT_ROOT, f"{pkg['name']}-{pkg['version']}.vsix")
    manifest_xml = build_manifest(pkg)

    with zipfile.ZipFile(vsix_path, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", CONTENT_TYPES_XML)
        zf.writestr("extension.vsixmanifest", manifest_xml)
        for rel_path in PACKAGE_FILES:
            zf.write(os.path.join(EXT_ROOT, rel_path), f"extension/{rel_path}")

    size_bytes = os.path.getsize(vsix_path)
    print(f"[PASS] Packaged {vsix_path} ({size_bytes} bytes, {len(PACKAGE_FILES)} files)")


if __name__ == "__main__":
    main()
