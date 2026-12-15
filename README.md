# DeskNote

面向 **Ubuntu 26.04 LTS（GNOME Shell 50 / Wayland）** 的半透明无边框桌面笔记扩展组件。

## 特性

- **桌面组件形态**：固定在壁纸上方与所有普通应用窗口最底层（兼容 Ubuntu 默认的 `ding@rastersoft.com` 桌面图标层），不占 Dock 与 `Alt+Tab`，跨所有工作区常驻。
- **双模式交互**：默认只读渲染态，按全局快捷键 **`Super + Alt + N`**（可在设置中修改）切换编辑/只读模式；若笔记框被普通应用窗口遮挡，不会误触发盲锁输入。
- **无边框操控**：鼠标悬停淡入极简工具条（支持拖动顶部移动、拖右下角或右/底边调整大小、打开设置），移开自动淡出。
- **轻量 Markdown 与简易待办**：支持标题（`#` / `##` / `###`）、待办（`- [ ]` / `- [x]`，只读模式下直接点击勾选并写回原文件）、无序/有序列表、引用、分割线及行内 `**粗体**` / `*斜体*` / `~~删除线~~` / `` `代码` ``。
- **本地单文件 + 实时刷新**：默认存放在 `~/.local/share/desknote/note.md`（支持在设置中自定义路径），支持输入防抖自动保存、字数上限（默认 5000 字）及外部编辑器修改后实时刷新显示。
- **基础外观定制**：支持深色/浅色/自定义颜色、背景透明度、基础字号与圆角半径，并预留后续背景风格扩展层。

## 安装与使用

```bash
# 编译 schema 并安装到当前用户的 GNOME 扩展目录
bash scripts/install.sh

# （可选）开发模式：软链工作区目录，修改源码后无需重新复制
bash scripts/install.sh --link

# 启用扩展
gnome-extensions enable desknote@local

# 打开设置面板
gnome-extensions prefs desknote@local
```

> **提示（Wayland）**：首次安装全新的 GNOME Shell 扩展时，如果 `gnome-extensions enable desknote@local` 提示找不到扩展，注销并重新登录一次 GNOME 会话即可被 Shell 识别加载。

## 常用操作

- `Super + Alt + N`：切换只读 / 编辑模式（笔记框可见且未被遮挡时生效）
- `Esc` 或点击笔记框外部：退出编辑模式并立即保存（使用中文输入法如 `ibus-rime` 组词时，按 `Esc` 优先取消候选词）
- 悬停顶部栏并拖动：移动笔记框位置
- 悬停右下角 / 右边缘 / 底边缘并拖动：调整笔记框尺寸
- 点击待办复选框：无需进入编辑模式，直接勾选并同步写回本地文件

## 运行核心测试

```bash
glib-compile-schemas --strict extension/schemas
gjs -m scripts/test-core.js
```

## 卸载

```bash
bash scripts/install.sh --uninstall
```
