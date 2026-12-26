# 简笺（JianJian）v0.2

极简的 Windows 桌面 Markdown 双向链接笔记软件。纯本地运行、无账号、无联网，笔记就是笔记库文件夹里的 `.md` 文件。

## 功能

- **Markdown 编辑**：常规分栏（左源码 / 右实时预览）、纯源码、阅读（纯预览）三种模式；右侧大纲边栏可滑出 / 图钉固定 / 点击跳转 / 滚动高亮。
- **双向链接**：`[[标题]]`、`[[标题|别名]]`；底部反向链接与上下文；改标题自动同步全文引用并重命名 `.md`。
- **关系图**：全屏力导向画布，支持节点拖动、平移、缩放、点击打开、居中、重置布局。
- **v0.2 主页格式工具栏**：顶栏新增「加粗」「斜体」「表格」「标题」。
  - 加粗 / 斜体：切换选中文本的 Markdown 格式，支持叠加与取消。
  - 表格：点开后用 −/＋ 选择列数、行数（含表头），直接插入 Markdown 表格。
  - 标题：鼠标悬停弹出「一级标题」至「五级标题」，对选中行或当前行设置标题级别。
- **v0.2 多关系图管理器**：关系图页「管理关系图」按钮。
  - 默认保留「全部笔记」关系图。
  - 可新建多张自定义关系图，包含全部笔记或自选笔记（搜索、全选、清空、逐篇勾选）。
  - 支持改名、保存、切换、二次确认删除；配置按笔记库保存在本机，重启恢复上次打开的关系图。
- **笔记库**：首次启动选择文件夹，顶栏齿轮随时更换；输入约 0.3 秒自动保存；删除进系统回收站并可 5 秒撤销。

## 界面截图

格式工具栏与标题菜单：

![格式工具栏](docs/screenshots/format-toolbar.png)

![标题菜单](docs/screenshots/heading-menu.png)

表格行列选择与关系图管理器：

![表格选择](docs/screenshots/table-picker.png)

![关系图管理器](docs/screenshots/graph-manager.png)

![自选关系图](docs/screenshots/graph-custom.png)

## 构建

环境要求：

- Windows 10 / 11 x64
- PowerShell 5.1 或 PowerShell 7
- .NET Framework 4.x（Windows 自带）
- Roslyn C# 编译器 `csc.exe`（Visual Studio 2022 / Build Tools 的 .NET 桌面开发组件，或 NuGet 包 `Microsoft.Net.Compilers.Toolset`）
- 运行生成的 exe 需要系统安装 Microsoft Edge WebView2 Runtime（Windows 11 通常已自带）

在仓库根目录执行：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\build.ps1
```

脚本会自动查找常见的 Visual Studio 2022 / NuGet Roslyn 路径；也可以手动指定：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\build.ps1 -CscPath "C:\path\to\Roslyn\csc.exe"
```

产物默认输出到 `dist\简笺.exe`。也可以用 `-OutFile "路径\简笺.exe"` 指定输出位置。

## 目录结构

```text
.
├─ src/
│  ├─ Program.cs        WinForms 无边框壳、WebView2、笔记库与 graphs.json 读写、单实例、关窗保存
│  ├─ index.html        应用页面与弹窗结构
│  ├─ style.css         界面样式
│  ├─ app.js            Markdown、双向链接、大纲、格式工具栏、多关系图管理、自动保存
│  ├─ app.ico           应用图标
│  └─ app.manifest      应用清单
├─ scripts/
│  └─ build.ps1         合成单页 HTML → Roslyn csc 编译为单文件 exe
├─ vendor/              前端与 WebView2 离线依赖（含各自 LICENSE）
├─ docs/
│  ├─ 使用说明.md
│  └─ screenshots/
└─ .gitignore
```

## 数据存储

- **笔记**：所选笔记库根目录的 UTF-8 `.md` 文件（不递归子目录、不解析 frontmatter）。
- **笔记库配置**：`%APPDATA%\JianJian\config.json`，保存笔记库路径。
- **关系图配置**：`%APPDATA%\JianJian\graphs.json`，按笔记库路径分组保存关系图名称、范围和所选笔记标题。

## 第三方组件

依赖文件已放在 `vendor/`，均为离线引用，构建时不联网：

| 组件 | 用途 | 许可 |
| --- | --- | --- |
| [marked](https://github.com/markedjs/marked) 12.0.2 | Markdown 解析 | MIT，见 `vendor/marked/LICENSE.md` |
| [DOMPurify](https://github.com/cure53/DOMPurify) 3.2.4 | HTML 消毒 | 见 `vendor/dompurify/LICENSE` |
| Microsoft.Web.WebView2 SDK 1.0.4443.33 | 桌面 WebView2 宿主与加载器 | 见 `vendor/webview2/LICENSE.txt`、`NOTICE.txt` |

## 说明

- 仅支持 Windows 桌面。
- 笔记与关系图配置全部保存在本机，不会上传到任何服务器。
- 更多操作说明见 [docs/使用说明.md](docs/使用说明.md)。