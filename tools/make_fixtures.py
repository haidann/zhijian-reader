"""Generate offline reader smoke-test books and valid stored RAR4/RAR5 archives."""

from pathlib import Path
from struct import pack, pack_into
from urllib.parse import quote
import subprocess
import sys
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile
from zlib import compress, crc32


output = Path(sys.argv[1]).resolve()
output.mkdir(parents=True, exist_ok=True)


def png(width, rgb, height=95):
    def chunk(name, data):
        return pack(">I", len(data)) + name + data + pack(">I", crc32(name + data))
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


def mobi(title, version, text, resources, indexes=(), pointers=None):
    records = [text[offset:offset + 4096] for offset in range(0, len(text), 4096)]
    encoded = title.encode("utf-8")
    tags = {122:b"true", 123:b"comic", 527:b"rtl"} if version == 8 else {}
    entries = b"".join(pack(">II", key, 8 + len(value)) + value for key, value in tags.items())
    exth = b"EXTH" + pack(">II", 12 + len(entries), len(tags)) + entries if entries else b""
    header = bytearray(264)
    pack_into(">HHIHHHH", header, 0, 1, 0, len(text), len(records), 4096, 0, 0)
    pack_into(">4sIIIII", header, 16, b"MOBI", 248, 2, 65001, 100001, version)
    pack_into(">II", header, 84, len(header) + len(exth), len(encoded))
    pack_into(">I", header, 108, 1 + len(records))
    pack_into(">I", header, 128, 64 if tags else 0)
    pack_into(">I", header, 244, 0xffffffff)
    if pointers:
        pack_into(">II", header, 192, 1 + len(records) + len(resources) + pointers["fdst"], 1)
        pack_into(">II", header, 248, 1 + len(records) + len(resources) + pointers["frag"],
                  1 + len(records) + len(resources) + pointers["skel"])
        pack_into(">I", header, 260, 0xffffffff)
    all_records = [header + exth + encoded, *records, *resources, *indexes]
    pdb = bytearray(80 + 8 * len(all_records))
    pdb[:len(encoded)] = encoded
    pdb[60:68] = b"BOOKMOBI"
    pack_into(">H", pdb, 76, len(all_records))
    offset = len(pdb)
    for index, record in enumerate(all_records):
        pack_into(">II", pdb, 78 + 8 * index, offset, index)
        offset += len(record)
    return bytes(pdb) + b"".join(all_records)


def index_number(number):
    groups = [128 | (number & 127)]
    while number >= 128:
        number >>= 7
        groups.append(number & 127)
    return bytes(reversed(groups))


def kf8_index(tags, rows):
    tagx = b"TAGX" + pack(">II", 16 + 4 * len(tags), 1)
    tagx += b"".join(bytes((tag, count, 1 << index, 0)) for index, (tag, count) in enumerate(tags))
    tagx += b"\x00\x00\x00\x01"
    header = bytearray(192)
    pack_into(">4sI", header, 0, b"INDX", len(header))
    pack_into(">II", header, 24, 1, 65001)
    data = bytearray(header)
    offsets = []
    for name, values in rows:
        offsets.append(len(data))
        data += bytes([len(name)]) + name.encode("ascii") + bytes([(1 << len(tags)) - 1])
        data += b"".join(index_number(value) for value in values)
    pack_into(">II", data, 20, len(data), len(rows))
    data += b"IDXT" + b"".join(pack(">H", value) for value in offsets)
    return [header + tagx, data]


resources = [files["1.png"], files["2.png"], files["10.png"], png(20, (0, 0, 0))]
legacy = b'<img recindex="00002"><mbp:pagebreak/><img recindex="00001"><mbp:pagebreak/><img recindex="00003">'
(output / "comic-mobi6.mobi").write_bytes(mobi("Traditional MOBI comic", 6, legacy, resources))
modern = [
    '<img src="kindle:embed:0002?mime=image/png" />',
    '<svg xmlns="http://www.w3.org/2000/svg"><image href="kindle:embed:0001?mime=image/png" /></svg>',
    '<div style="background-image: url(kindle:embed:0003?mime=image/png)"></div>',
]
head = b'<html xmlns="http://www.w3.org/1999/xhtml"><body>'
skeleton = head + b"</body></html>"
text = bytearray()
skels, frags = [], []
for index, tag in enumerate(modern):
    fragment = tag.encode("utf-8")
    skels.append((str(index), [1, len(text), len(skeleton)]))
    frags.append((str(len(text) + len(head)), [0, index, 0, len(fragment)]))
    text += skeleton + fragment
indexes = (kf8_index([(1, 1), (6, 2)], skels)
           + kf8_index([(2, 1), (4, 1), (6, 2)], frags)
           + [b"FDST" + pack(">IIII", 12, 1, 0, len(text))])
(output / "comic-kf8.azw3").write_bytes(
    mobi("Fixed layout KF8 comic", 8, text, resources, indexes, {"skel":0, "frag":2, "fdst":4}))

with ZipFile(output / "strip-resume.cbz", "w") as archive:
    archive.writestr("1.png", png(360, (30, 150, 80), height=12000))
    archive.writestr("2.png", files["2.png"])

with ZipFile(output / "qa-spreads.cbz", "w", ZIP_DEFLATED) as archive:
    for index, width in enumerate((130, 170, 240, 300), 1):
        archive.writestr(f"{index}.png", png(width, (35 * index, 95, 156), height=380))

# The oversized case needs only a header to verify rejection before image decoding.
large_header = bytearray(files["1.png"][:33])
pack_into(">II", large_header, 16, 20000, 20000)
pack_into(">I", large_header, 29, crc32(large_header[12:29]))
with ZipFile(output / "qa-size-guard.cbz", "w", ZIP_DEFLATED) as archive:
    archive.writestr("1.png", large_header)
    archive.writestr("2.png", files["2.png"])

scan = png(4000, (233, 219, 198), height=6000)
with ZipFile(output / "qa-strip-window.cbz", "w", ZIP_DEFLATED) as archive:
    for page in range(1, 301):
        archive.writestr(f"{page:04}.png", scan)

with ZipFile(output / "plain-files.zip", "w") as archive:
    archive.writestr("note.txt", "No comic pages in this archive.")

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
<item id="image" href="image.png" media-type="image/png"/>
<item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/></manifest>
<spine><itemref idref="content"/></spine></package>"""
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
    archive.writestr("OEBPS/cover.png", files["10.png"])

legacy_container = xml_root.replace('OEBPS/book.opf', quote('電子 書/小說.opf'))
legacy_opf = """<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:zhijian:legacy</dc:identifier>
<dc:title>舊版小說</dc:title><dc:language>zh-TW</dc:language><meta name="cover" content="cover-page"/></metadata>
<manifest><item id="nav" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
<item id="cover-page" href="cover.xhtml" media-type="application/xhtml+xml"/>
<item id="cover-image" href="art/forest.png" media-type="image/png"/>
<item id="ch1" href="chapter%20one.xhtml" media-type="application/xhtml+xml"/>
<item id="ch2" href="chapter-two.xhtml" media-type="application/xhtml+xml"/>
</manifest><spine toc="nav"><itemref idref="cover-page" linear="no"/><itemref idref="ch1"/><itemref idref="ch2"/></spine>
<guide><reference type="cover" title="封面" href="cover.xhtml"/></guide></package>"""
legacy_cover = """<html xmlns="http://www.w3.org/1999/xhtml"><head><title>封面</title></head><body>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 62 95">
<image width="62" height="95" xlink:href="art/forest.png"/></svg></body></html>"""
legacy_ncx = """<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="urn:zhijian:legacy"/></head>
<docTitle><text>舊版小說</text></docTitle><navMap>
<navPoint id="one" playOrder="1"><navLabel><text>第一章 夜雨</text></navLabel><content src="chapter%20one.xhtml#one"/></navPoint>
<navPoint id="two" playOrder="2"><navLabel><text>第二章 晴天</text></navLabel><content src="chapter-two.xhtml#two"/></navPoint>
</navMap></ncx>"""
legacy_one = """<?xml version="1.0" encoding="UTF-16"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>夜雨</title></head><body>
<h1 id="one">第一章 夜雨</h1><p>雨滴落在老車站的屋頂上。站長把一本舊書放到窗邊。</p></body></html>"""
legacy_two = """<html xmlns="http://www.w3.org/1999/xhtml"><head><title>晴天</title></head><body>
<h1 id="two">第二章 晴天</h1><p>列車駛過河谷，窗外的野花開了。</p></body></html>"""
with ZipFile(output / "旧版带封面.epub", "w", ZIP_DEFLATED) as archive:
    archive.writestr("mimetype", "application/epub+zip", compress_type=ZIP_STORED)
    archive.writestr("META-INF/container.xml", legacy_container)
    archive.writestr("電子 書/小說.opf", legacy_opf)
    archive.writestr("電子 書/toc.ncx", legacy_ncx)
    archive.writestr("電子 書/cover.xhtml", legacy_cover)
    archive.writestr("電子 書/art/forest.png", files["1.png"])
    archive.writestr("電子 書/chapter one.xhtml", legacy_one.encode("utf-16"))
    archive.writestr("電子 書/chapter-two.xhtml", legacy_two)
(output / "EPUB后缀兼容.equb").write_bytes((output / "旧版带封面.epub").read_bytes())

anchor_opf = opf.replace('<item id="image"', '''
<item id="middle" href="middle.xhtml" media-type="application/xhtml+xml"/>
<item id="end" href="end.xhtml" media-type="application/xhtml+xml"/>
<item id="image"''').replace('<itemref idref="content"/>',
                              '<itemref idref="content"/><itemref idref="middle"/><itemref idref="end"/>')


def anchor_chapter(title, body):
    return ('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>' + title +
            '</title></head><body><h1>' + title + '</h1>' + body + '</body></html>')


with ZipFile(output / "qa-illustrated-anchor.epub", "w", ZIP_DEFLATED) as archive:
    archive.writestr("mimetype", "application/epub+zip", compress_type=ZIP_STORED)
    archive.writestr("META-INF/container.xml", xml_root)
    archive.writestr("OEBPS/book.opf", anchor_opf)
    archive.writestr("OEBPS/nav.xhtml", nav)
    archive.writestr("OEBPS/chapter.xhtml", anchor_chapter("第一章 回程", '<img src="image.png" alt="插图" />' * 3))
    archive.writestr("OEBPS/middle.xhtml", anchor_chapter("第二章 山坡", '<p>山茶花开了，来往的旅人沿着河堤慢慢走着。</p>' * 72))
    archive.writestr("OEBPS/end.xhtml", anchor_chapter("第三章 归家", '<p>到家了。</p>' * 32))
    archive.writestr("OEBPS/image.png", png(600, (90, 107, 145), height=1200))
