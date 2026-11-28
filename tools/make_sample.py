"""Build a small, DRM-free classic MOBI from original Chinese text."""

from pathlib import Path
from struct import pack_into


title = "雨夜书店"
chapters = [
    ("第一章 纸灯",
     [
         "下过两场雨，巷子里的石板亮得像刚洗过。书店门口挂着一盏纸灯，灯上只写了两个字：「纸间」。",
         "阿禾推门进来，问老板有没有一本讲旧城的书。老板从架上取下一册，说这册书里有地图，也有住在街角的人留下的话。",
         "桌上摆着计算机和一部旧收音机。她打开软件，抄下书页边缘的字句，又在自己的笔记本里画了一条窄窄的河。",
         "「从右边第一列开始读。」老板把书转了半圈，让窗灯照亮那两页。「慢一点，句号也有自己的位置。」",
         "茶杯旁有一张船票，写着 12 号渡口。票背是她没有见过的字迹，像一封信刚刚开头，另有半行藏在折痕里。",
         "窗外有人踩过积水，一阵脚步声停在门前。阿禾记住了这一页，决定明天再来。",
         "临走前，她看见书架顶上还有一排蓝皮小册子。每本的书脊都贴着同样的纸条，上面用手写着不同的年份。",
         "店主说，靠门那张椅子白天有人坐，夜里归那只爱趴在窗边的猫。阿禾点头，把包往里挪了挪。",
         "她把没有看完的地图折好，却舍不得用旧船票当书签。店主递来一根棉线，说细一点的书签，合上书时不会压坏纸页。",
         "已经很晚了，门外的雨势总算轻下来。她在门廊下撑开伞，抬头时又看了一眼写着「纸间」的灯。",
     ]),
    ("第二章 渡口",
     [
         "第二天下午，阿禾沿着地图找到河边。水退了一截，台阶上晒着一条长长的竹席。",
         "渡口守着看船的人。他指指远处的旧街，说每逢雨夜，书店的灯会先于渡船亮起来。",
         "阿禾想起纸灯和搁在书页里的线。回到店里时，她带来两只橘子，把其中一只放在那张靠门的椅子边。",
     ]),
]

chapter_markup = []
for heading, paragraphs in chapters:
    lines = "".join("<p>" + paragraph + "</p>" for paragraph in paragraphs)
    chapter_markup.append("<h1>" + heading + "</h1>" + lines)
body = ("<html><head><title>" + title + "</title></head><body>"
        + "<mbp:pagebreak/>".join(chapter_markup) + "</body></html>").encode("utf-8")
records = [body[index:index + 4096] for index in range(0, len(body), 4096)]
encoded_title = title.encode("utf-8")

book_header = bytearray(264 + len(encoded_title))
pack_into(">HHIHHHH", book_header, 0, 1, 0, len(body), len(records), 4096, 0, 0)
book_header[16:20] = b"MOBI"
pack_into(">IIIII", book_header, 20, 248, 2, 65001, 20261128, 6)
pack_into(">II", book_header, 84, 264, len(encoded_title))
book_header[95] = 4
pack_into(">I", book_header, 108, 1 + len(records))
pack_into(">I", book_header, 244, 0xFFFFFFFF)
book_header[264:] = encoded_title

records.insert(0, book_header)
database = bytearray(78 + 8 * len(records) + 2)
database[:len(encoded_title)] = encoded_title
database[60:68] = b"BOOKMOBI"
pack_into(">H", database, 76, len(records))
offset = len(database)
for index, record in enumerate(records):
    pack_into(">II", database, 78 + 8 * index, offset, index)
    offset += len(record)

destination = Path(__file__).resolve().parents[1] / "app" / "assets" / "ui" / "sample.mobi"
destination.write_bytes(bytes(database) + b"".join(records))
