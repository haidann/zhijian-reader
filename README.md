# 纸间

纸间是一款面向 Galaxy S25 Ultra 的 Android 漫画和小说阅读器，支持本地导入和在线书源。[查看发布版本](https://github.com/haidann/zhijian-reader/releases)

## 书架与阅读界面

0.2.23-bangumi.5 在现有 Android WebView 上用本地 HTML 和 CSS 实现 shadcn/ui 风格，保留纯黑、浅色、跟随阅读背景和自定义强调色。无外部字体、CDN 或在线组件依赖。

「正在阅读」显示上次阅读位置和进度条。点「全部藏书」可排序或更换视图，旁边的数字随搜索和分类变化。没有结果时，点「查看全部藏书」即可清空搜索并重置分类。

## Bangumi 作品资料

打开在线作品详情或本地书籍的「…」菜单时，未绑定的作品会自动用书名向 Bangumi 搜索书籍。不会批量检索书架或上传书籍文件。根据书名、原名和别名的相似度排序，同分时参考类别、作者与系列标记。卡片显示匹配书名和条目编号，点「修改匹配」可编辑检索词并确认更正。未找到接近的书籍时显示「未匹配到，暂无数据」，可手动匹配。已有绑定会保留。

绑定按书源、类别和作品 ID 或本机书目 ID 保存。简介与评分缓存约 24 小时，过期时先显示旧资料并尝试更新。详情中的评分、收藏统计、书目、角色、创作与出版及关联书籍来自 [Bangumi v0](https://github.com/bangumi/api/blob/master/open-api/v0.yaml)。

「评价」直接显示公开短评，「讨论」列出公开长评并可展开正文。切入栏目时通过 [Bangumi 前端接口](https://github.com/bangumi/dev-docs/blob/master/api.yaml) 匿名读取评论、长评列表或单篇正文。这些 p1 接口可能变化或限制访问，无法加载时可在栏目内重试。评论只在当前作品页面临时展示，目录、阅读和下载独立运行。

## 试读

打开应用，点「试读 MOBI」。在右上角「设置」里选「繁体」和「直排 · 右起」。直排正文从上往下读，每列从右向左排列，底部左侧是「下一页」。简繁切换仅改变显示，原始书籍内容可随时恢复。

「导入」使用系统文件选择器，支持多选、逐项进度和取消。「图片目录」批量复制目录中的漫画图片。导入后的文件副本存放在应用私有空间，移除藏书时保留原文件。卸载时系统会清除这个私有书库及本机进度。

书架会显示电子书中内嵌的封面。没有独立封面的漫画和 PDF 使用第一页，有封面信息的旧藏书也会在列出时生成缩略图。没有配图的书使用书名卡片。实际内容为 EPUB 的 `.equb` 文件可直接导入。

| 类型 | 首版支持 |
| --- | --- |
| 小说 | 无 DRM 的 MOBI、KF8／AZW3、EPUB 2／3 和 TXT。TXT 自动读取 UTF-8、带 BOM 的 UTF-16 和常见 GBK／GB18030，也可手动选择 Big5。 |
| 漫画 | 图片目录、CBZ／ZIP、CBR／RAR、CB7／7Z，以及含内嵌图片的无 DRM MOBI／KF8。支持左右翻页、条漫滚动、图片缩放和跳页。可按书中的翻页方向阅读。 |
| PDF | 固定版面按页显示，复用漫画的页面导航和缩放。 |

小说支持目录搜索、书签增删、字号和行距。书架顶部可继续上次阅读。升级到 v0.2.20 后手机竖屏默认显示三列封面，点「全部藏书」右侧图标可切换列表和网格，之后会记住选择。点「全部藏书」可按最近阅读、书名或导入时间排序。复杂 EPUB 原始样式可能简化。加密书籍、分卷压缩包、FB2 和 DjVu 等待后续评估。测试版单项导入上限 350 MB，RAR／7Z 打开上限 150 MB，MOBI／AZW3 文件上限 125 MB，TXT 上限 32 MB。

Android 版按书保存进度、书签和阅读方向。从旧版覆盖安装会迁移现有记录。

## 在线书源

底部导航提供「书架」「在线阅读」「下载」「设置」。在线阅读可切换漫画或轻小说，查看最近更新和人气推荐，并按书名搜索。分类可按题材及排序方式筛选。漫画排行提供日、周、月、总榜和男频、女频切换，轻小说提供人气榜和更新榜。

作品详情页点「加入书架」可收藏整部作品。书架按小说、漫画、本地和在线筛选，点在线封面打开目录，点「正在阅读」卡片继续上次的章节。需要离线阅读时，可在目录下载章节。取消收藏会保留已下载的文件和章节进度。

作品目录支持在线阅读、单章下载和多选入队。下载管理可看进度、取消、重试及离线打开，未完成的队列会在下次打开应用时恢复。漫画按话保存为 CBZ，轻小说文字正文按卷保存为 UTF-8 TXT。在线阅读和已下载副本共用进度。在线漫画工具栏的「超分」可以即时切换原图和上次选择的超分档位。

### 漫画画质

「设置 → 阅读默认 → 漫画画质」或漫画阅读设置可选原图、流畅 S（默认）、高清 M（实验）。S 和 M 来自 Anime4K.js 1.1.9 的 Upscale CNN x2。原图先显示，增强只在本机内存中进行。双页按页串行处理，条漫仅处理当前页，预加载页不推理。超过原有尺寸和内存保护限制时保留原图，超长条漫的重叠分块留待第二阶段。

阅读设置内显示最近一次的毫秒数。启动包括模块及 Worker 调度，解码为模型输入解码，初始化为模型准备，推理含 GPU 同步，PNG 为输出编码。可见耗时从启动增强到图片解码后两次动画帧回调估算，不代表屏幕硬件上屏时间。Worker 空闲 12 秒释放。最近结果只缓存压缩 PNG，最多 3 页共 12 MiB，另有 GPU 和当前显示图像占用。切书或收到内存压力通知时清理。S25 Ultra 的画质与性能待真机验收。

书源接口和目录流程参考 [Copycopy](https://github.com/sui1559/Copycopy) 的 MIT 实现，版权许可见 [Copycopy-MIT.txt](app/assets/ui/licenses/Copycopy-MIT.txt)。应用在使用在线书源时请求拷贝接口与已知 CDN。本地导入和书架阅读无需网络。

## 从系统打开文件与界面颜色

在三星「我的文件」或其他提供 Android「打开方式」的文件管理器中选择漫画或小说文件，再选择「纸间」。纸间读取文件管理器授予的文件访问权限，保存到本机书架后直接进入阅读。再次从系统打开同名且内容相同的文件时，会沿用原有书目及其进度。图片文件夹可在应用内通过「图片目录」导入。

书架的「设置」分为「通用」和「阅读默认」。阅读中点「设置」可从底部调整背景、字号或漫画阅读方向，并在页面上预览。「纯黑」将小说底色、漫画留白和 PDF 页边设为 #000000。夜间和纯黑模式都可以单独调整漫画压暗强度。

小说和漫画的上下工具栏在 3 秒后自动隐藏。轻触画面中央可显示或隐藏工具栏，轻触左右两侧或左右滑动可翻页。拖动阅读进度条可以跳转。全屏和常亮默认开启，可在阅读设置中关闭，也可开关音量键翻页。双击或双指放大后可拖动漫画，条漫模式可上下滚动。

「设置 → 导入 MOBI 漫画」可选择保留 MOBI，或在导入时将识别出的图片漫画转换为 CBZ。转换成功后书库保留 CBZ，转换失败时保留原有书库副本。手机里选择的原文件不会被修改。转换期间需要额外空间保存新文件。

漫画向下滑动可为当前书选择双页方向。双页从第 2、3 页开始配对，首尾单页全宽显示。在页眉点「退出双页」或上滑可回到单页。小说可选「横排 · 左右翻页」、整列直排和跨章节的连续滚动。横排分页时向左划前进，向右划返回。漫画双击按当前画面放大约 1.75 倍，双指缩放以触点为中心。漫画画质可选择原图或基于 Anime4K 的轻量超分，受设备 GPU 支持情况与图像尺寸限制。

书架默认使用纯黑背景和三列书封，可在「设置 → 通用 → 书架外观」切换浅色或跟随阅读背景。漫画和小说各自记忆翻页特效，可在「设置 → 阅读默认」或阅读中的「设置」选择平移、覆盖、淡化、景深或无动画。漫画默认覆盖，小说默认平移。连续滚动和条漫沿用滚动手势。启用系统减少动态效果时关闭翻页动画。

## 构建

安装 JDK、Android SDK Platform 35 和 Build Tools 35.0.0。Windows PowerShell 7 的构建脚本直接调用 SDK 工具。项目已带上构建所需的阅读模块，构建过程无需下载运行时依赖。

```powershell
.\build.ps1 -AndroidJar "$env:ANDROID_HOME/platforms/android-35/android.jar" -BuildTools "$env:ANDROID_HOME/build-tools/35.0.0"
```

签名构建时传入自己的 `-SigningKey` 和 `-KeyAlias`，并在环境中提供 `PAPER_KEY_PASSWORD`。相同应用 ID、同一签名密钥和递增的版本号用于保留数据的覆盖升级。签名 APK 可从 [GitHub Releases](https://github.com/haidann/zhijian-reader/releases) 下载。

`app/java` 负责系统选文件、接收文件打开请求、私有书库及 Android PDF 渲染，`app/assets/ui` 包含阅读界面与格式处理。应用离线运行，进度和设置保存在手机本地。

## 参考与第三方组件

- 借鉴 [Readium CSS 的中文直排分页思路](https://readium.org/css/docs/CSS03-injection_and_pagination.html)，使用 CSS `vertical-rl`、Unicode 标点方向和右起翻页。
- 使用 [Foliate JS](https://github.com/johnfactotum/foliate-js/tree/78914aef4466eb960965702401634c2cb348e9b1) 解析 MOBI、KF8 和 EPUB。所用模块包含 Foliate 随附的 [zip.js](https://github.com/gildas-lormeau/zip.js) 和 [fflate](https://github.com/101arrowz/fflate)。
- 使用 [opencc-js 1.4.2](https://github.com/nk2028/opencc-js) 的 OpenCC 字典进行繁体和简体转换。
- 使用 [libarchive.js 2.0.2](https://github.com/nika-begiashvili/libarchivejs) 的 WebAssembly 解压 RAR 和 7Z，并以 [Mihon](https://github.com/mihonapp/mihon) 的本地漫画体验作为参考。
- 使用 [DOMPurify 3.5.0](https://github.com/cure53/DOMPurify) 清理第三方书籍的正文 HTML。上游许可位于 `app/assets/ui/licenses`。
- 使用 [Anime4K.js](https://github.com/monyone/Anime4K.js) 的 Anime4K 轻量 2 倍模型进行设备端画质增强，许可位于 `app/assets/ui/licenses`。
- 参考 [Readest 的主题设计](https://github.com/readest/readest/blob/main/apps/readest-app/DESIGN.md) 和 [Mihon](https://github.com/mihonapp/mihon) 的明暗主题设计界面颜色。

## 回归检查

内置 MOBI 试读由 `tools/make_sample.py` 生成。运行 `python tools/make_fixtures.py <样本目录>` 生成 TXT、EPUB 和漫画格式样本，随后运行 `node tools/smoke.mjs <样本目录>`。浏览器测试依赖 Playwright 和 Chromium，已有 Chromium 时可用 `PAPER_CHROMIUM` 指定其路径。浏览器测试覆盖阅读界面与解析模块，手机上的系统选择器、PDF 版式和侧载安装还需 Android 验收。
