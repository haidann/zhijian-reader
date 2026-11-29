# 纸间

纸间是一款面向 Galaxy S25 Ultra 的 Android 漫画和小说阅读器。[下载 v0.2.0](https://github.com/haidann/zhijian-reader/releases/tag/v0.2.0)

## 试读

打开应用，点「试读 MOBI」。在右上角「设置」里选「台灣繁體」和「直排 · 右起」。直排正文从上往下读，每列从右向左排列，底部左侧是「下一页」。简繁切换仅改变显示，原始书籍内容可随时恢复。

「导入」使用系统文件选择器，支持多选。「图片目录」批量复制目录中的漫画图片。导入后的文件副本存放在应用私有空间，移除藏书时保留原文件。卸载时系统会清除这个私有书库及本机进度。

| 类型 | 首版支持 |
| --- | --- |
| 小说 | 无 DRM 的 MOBI、KF8／AZW3、EPUB 2／3 和 TXT。TXT 自动读取 UTF-8、带 BOM 的 UTF-16 和常见 GBK／GB18030，也可手动选择 Big5。 |
| 漫画 | 图片目录、CBZ／ZIP、CBR／RAR、CB7／7Z。支持左右翻页、条漫滚动、图片缩放和跳页。 |
| PDF | 固定版面按页显示，复用漫画的页面导航和缩放。 |

小说支持目录、书签、字号、行距、日间／纸色／夜间主题。书架按最近阅读时间排序并自动记录进度。早期版本将小说正文放在统一阅读主题中，保留常见的插图、标题、强调和注音，复杂 EPUB 原始样式可能简化。加密书籍、分卷压缩包、FB2 和 DjVu 等待后续评估。测试版单项导入上限 350 MB，RAR／7Z 打开上限 150 MB，MOBI／AZW3 文件上限 125 MB，TXT 上限 32 MB。

## 在线书库与界面颜色

「在线」可查看文库8近期更新、搜索书名或粘贴文库8书页链接。公开目录与正文可在纸间按章打开、加入书架，并使用简繁转换、直排和续读。搜索如需登录，可使用「打开网站」在浏览器查找，再粘贴书页链接。网络适配仅在主动操作时请求文库8公开网页。当前在线阅读显示正文文字，插图可在源站查看。

「设置 → 界面颜色」提供四种配色和自选颜色。「阅读背景」单独保留日间、纸色和夜间选择，界面主色会调整到可读的对比度。书架筛选和搜索复用内存中的书目，导入或移除时才重新读取本地目录。

## 构建

安装 JDK、Android SDK Platform 35 和 Build Tools 35.0.0。Windows PowerShell 7 的构建脚本直接调用 SDK 工具。项目已带上构建所需的阅读模块，构建过程无需下载运行时依赖。

```powershell
.\build.ps1 -AndroidJar "$env:ANDROID_HOME/platforms/android-35/android.jar" -BuildTools "$env:ANDROID_HOME/build-tools/35.0.0"
```

签名构建时传入自己的 `-SigningKey` 和 `-KeyAlias`，并在环境中提供 `PAPER_KEY_PASSWORD`。相同应用 ID、同一签名密钥和递增的版本号用于保留数据的覆盖升级。版本 APK 下载见私有仓库 Releases。

`app/java` 负责系统选文件、私有书库、Android PDF 渲染与文库8请求，`app/assets/ui` 包含阅读器界面、格式与网页解析模块。互联网权限用于在线书库，本地阅读可在断网时使用。进度和设置保存在手机本地。

## 参考与第三方组件

- 借鉴 [Readium CSS 的中文直排分页思路](https://readium.org/css/docs/CSS03-injection_and_pagination.html)，使用 CSS `vertical-rl`、Unicode 标点方向和右起翻页。
- 使用 [Foliate JS](https://github.com/johnfactotum/foliate-js/tree/78914aef4466eb960965702401634c2cb348e9b1) 解析 MOBI、KF8 和 EPUB。所用模块包含 Foliate 随附的 [zip.js](https://github.com/gildas-lormeau/zip.js) 和 [fflate](https://github.com/101arrowz/fflate)。
- 使用 [opencc-js 1.4.2](https://github.com/nk2028/opencc-js) 的 OpenCC 字典进行台湾繁体和简体转换。
- 使用 [libarchive.js 2.0.2](https://github.com/nika-begiashvili/libarchivejs) 的 WebAssembly 解压 RAR 和 7Z，并以 [Mihon](https://github.com/mihonapp/mihon) 的本地漫画体验作为参考。
- 使用 [DOMPurify 3.5.0](https://github.com/cure53/DOMPurify) 清理第三方书籍的正文 HTML。上游许可位于 `app/assets/ui/licenses`。
- 参考 [Wenku8 Flutter](https://github.com/mikufoxxx/Wenku8_Flutter) 把在线来源、书架与阅读界面分开，参考 [LightNovelReader](https://github.com/Xempastissimo/LightNovelReader) 核对公开页面的入口和结构。结合 [Readest 的主题设计](https://github.com/readest/readest/blob/main/apps/readest-app/DESIGN.md) 和 [Mihon](https://github.com/mihonapp/mihon) 的明暗主题思路设计纸间的颜色。

## 回归检查

内置 MOBI 试读由 `tools/make_sample.py` 生成。运行 `python tools/make_fixtures.py <样本目录>` 生成 TXT、EPUB 和漫画格式样本，随后运行 `node tools/smoke.mjs <样本目录>`。浏览器测试依赖 Playwright 和 Chromium，已有 Chromium 时可用 `PAPER_CHROMIUM` 指定其路径。浏览器测试覆盖阅读界面与解析模块，手机上的系统选择器、PDF 版式和侧载安装还需 Android 验收。
