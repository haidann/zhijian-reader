"""Generate offline reader smoke-test books and valid stored RAR4/RAR5 archives."""

from pathlib import Path
from struct import pack
import subprocess
import sys
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile
from zlib import compress, crc32


output = Path(sys.argv[1]).resolve()
output.mkdir(parents=True, exist_ok=True)


def png(width, rgb):
    def chunk(name, data):
        return pack(">I", len(data)) + name + data + pack(">I", crc32(name + data))
    height = 95
    pixels = (b"\0" + bytes(rgb) * width) * height
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", compress(pixels)) + chunk(b"IEND", b""))


def rar4(files):
    def header(value):
        return pack("<H", crc32(value) & 0xFFFF) + value
    out = bytearray(b"Rar!\x1a\x07\x00")
    out += header(pack("<BHHHI", 0x73, 0, 13, 0, 0))
    for name, content in files.items():
        name = name.encode()
        body = pack("<BHHIIBIIBBHI", 0x74, 0x8000, 32 + len(name), len(content), len(content),
                    3, crc32(content), 0x58210000, 20, 0x30, len(name), 0o100644)
        out += header(body + name) + content
    out += header(pack("<BHH", 0x7B, 0, 7))
    return out


def vint(value):
    result = bytearray()
    while value >= 128:
        result.append((value & 127) | 128)
        value >>= 7
    result.append(value)
    return bytes(result)


def rar5(files):
    def header(value):
        data = vint(len(value)) + value
        return pack("<I", crc32(data)) + data
    out = bytearray(b"Rar!\x1a\x07\x01\x00")
    out += header(b"\x01\x00\x00")
    for name, content in files.items():
        name = name.encode()
        body = b"\x02\x02" + vint(len(content)) + b"\x04" + vint(len(content)) + vint(0o100644)
        body += pack("<I", crc32(content)) + b"\x00\x01" + vint(len(name)) + name
        out += header(body) + content
    out += header(b"\x05\x00\x00")
    return out


files = {"10.png":png(82, (205, 117, 69)), "2.png":png(75, (168, 82, 53)), "1.png":png(62, (58, 105, 83))}
images = output / "images"
images.mkdir(exist_ok=True)
for name, content in files.items():
    (images / name).write_bytes(content)
with ZipFile(output / "ZIP排序.cbz", "w", ZIP_DEFLATED) as archive:
    for name, content in files.items():
        archive.writestr(name, content)
(output / "RAR4排序.cbr").write_bytes(rar4(files))
(output / "RAR5排序.cbr").write_bytes(rar5(files))
seven = output / "7Z排序.cb7"
temp_seven = output / "test.7z"
subprocess.run(["tar", "-a", "-cf", str(temp_seven), "-C", str(images), *files], check=True)
temp_seven.replace(seven)
(output / "简体测试.txt").write_text("第一章 山路\n简体小说的试读正文。", encoding="utf-8")
(output / "繁體測試.txt").write_bytes("第一章 山路\n图书和杂志。此文件用 GBK 编码。".encode("gbk"))

xml_root = """<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>"""
opf = """<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:zhijian:smoke</dc:identifier>
<dc:title>樣本小說</dc:title><dc:language>zh-TW</dc:language><meta property="dcterms:modified">2026-11-28T00:00:00Z</meta></metadata>
<manifest><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>
<item id="content" href="chapter.xhtml" media-type="application/xhtml+xml"/>
<item id="image" href="image.png" media-type="image/png"/></manifest><spine><itemref idref="content"/></spine></package>"""
nav = """<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目錄</title></head>
<body><nav epub:type="toc"><h1>目錄</h1><ol><li><a href="chapter.xhtml#chapter">第一章 山路</a></li></ol></nav></body></html>"""
chapter = """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>樣本</title></head>
<body><h1 id="chapter">第一章 山路</h1><p>電子書和軟體都可離線打開。</p><img src="image.png" alt="一張插圖" /></body></html>"""
with ZipFile(output / "樣本小說.epub", "w", ZIP_DEFLATED) as archive:
    archive.writestr("mimetype", "application/epub+zip", compress_type=ZIP_STORED)
    archive.writestr("META-INF/container.xml", xml_root)
    archive.writestr("OEBPS/book.opf", opf)
    archive.writestr("OEBPS/nav.xhtml", nav)
    archive.writestr("OEBPS/chapter.xhtml", chapter)
    archive.writestr("OEBPS/image.png", files["2.png"])
