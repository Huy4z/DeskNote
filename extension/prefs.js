import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const THEME_VALUES = ['dark', 'light', 'custom'];
const THEME_LABELS = ['深色（默认）', '浅色', '自定义颜色'];

function rgbaToHex(rgba) {
    const toHex = f => Math.max(0, Math.min(255, Math.round(f * 255)))
        .toString(16)
        .padStart(2, '0');
    return `#${toHex(rgba.red)}${toHex(rgba.green)}${toHex(rgba.blue)}`;
}

function hexToRgba(hex, fallback = '#18181c') {
    const rgba = new Gdk.RGBA();
    if (!rgba.parse(hex || fallback))
        rgba.parse(fallback);
    return rgba;
}

function getDefaultNotePath() {
    return GLib.build_filenamev([GLib.get_user_data_dir(), 'desknote', 'note.md']);
}

function isValidAccelerator(keyval, mods) {
    if (keyval === Gdk.KEY_Escape || keyval === Gdk.KEY_BackSpace)
        return false;

    const modifierOnlyKeys = new Set([
        Gdk.KEY_Shift_L, Gdk.KEY_Shift_R,
        Gdk.KEY_Control_L, Gdk.KEY_Control_R,
        Gdk.KEY_Alt_L, Gdk.KEY_Alt_R,
        Gdk.KEY_Super_L, Gdk.KEY_Super_R,
        Gdk.KEY_Meta_L, Gdk.KEY_Meta_R,
        Gdk.KEY_Caps_Lock, Gdk.KEY_Num_Lock,
    ]);
    if (modifierOnlyKeys.has(keyval))
        return false;

    const cleanMods = mods & Gtk.accelerator_get_default_mod_mask();
    return cleanMods !== 0 && Gtk.accelerator_valid(keyval, cleanMods);
}

export default class DeskNotePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(560, 680);

        const page = new Adw.PreferencesPage({
            title: 'DeskNote 设置',
            icon_name: 'document-edit-symbolic',
        });
        window.add(page);

        this._buildAppearanceGroup(page, settings);
        this._buildStorageGroup(page, settings, window);
        this._buildGeometryGroup(page, settings);
    }

    _buildAppearanceGroup(page, settings) {
        const group = new Adw.PreferencesGroup({
            title: '外观与样式',
            description: '调整桌面笔记框的透明度、字号与颜色深浅',
        });
        page.add(group);

        // Theme mode
        const themeModel = Gtk.StringList.new(THEME_LABELS);
        const themeRow = new Adw.ComboRow({
            title: '配色主题',
            subtitle: '选择预设深浅色或自定义颜色',
            model: themeModel,
        });
        const currentTheme = settings.get_string('theme-mode');
        themeRow.selected = Math.max(0, THEME_VALUES.indexOf(currentTheme));
        group.add(themeRow);

        // Background opacity slider
        const opacityRow = new Adw.ActionRow({
            title: '背景透明度',
            subtitle: '仅调整背景不透明度，保持文字清晰可读',
        });
        const opacityBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 10,
            valign: Gtk.Align.CENTER,
        });
        const opacityScale = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, 0.0, 1.0, 0.02);
        opacityScale.set_size_request(180, -1);
        opacityScale.set_draw_value(false);
        opacityScale.set_value(settings.get_double('background-opacity'));

        const opacityValueLabel = new Gtk.Label({
            label: `${Math.round(settings.get_double('background-opacity') * 100)}%`,
            width_chars: 5,
            xalign: 1,
        });

        opacityScale.connect('value-changed', () => {
            const v = Math.round(opacityScale.get_value() * 100) / 100;
            opacityValueLabel.label = `${Math.round(v * 100)}%`;
            if (Math.abs(settings.get_double('background-opacity') - v) > 0.001)
                settings.set_double('background-opacity', v);
        });
        opacityBox.append(opacityScale);
        opacityBox.append(opacityValueLabel);
        opacityRow.add_suffix(opacityBox);
        group.add(opacityRow);

        // Font size
        const fontRow = new Adw.SpinRow({
            title: '基础字号（px）',
            subtitle: '标题与辅助文字将按比例缩放',
            adjustment: new Gtk.Adjustment({
                lower: 10,
                upper: 28,
                step_increment: 1,
                value: settings.get_int('font-size'),
            }),
        });
        settings.bind('font-size', fontRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        group.add(fontRow);

        // Border radius
        const radiusRow = new Adw.SpinRow({
            title: '圆角半径（px）',
            adjustment: new Gtk.Adjustment({
                lower: 0,
                upper: 24,
                step_increment: 1,
                value: settings.get_int('border-radius'),
            }),
        });
        settings.bind('border-radius', radiusRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        group.add(radiusRow);

        // Fixed / custom toolbar height
        const toolbarHeightRow = new Adw.SpinRow({
            title: '工具栏高度（px）',
            subtitle: '固定顶部工具栏的高度，像普通窗口标题栏一样不随笔记框缩放变化',
            adjustment: new Gtk.Adjustment({
                lower: 24,
                upper: 64,
                step_increment: 2,
                value: settings.get_int('toolbar-height'),
            }),
        });
        settings.bind('toolbar-height', toolbarHeightRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        group.add(toolbarHeightRow);

        // Custom background color
        const bgColorRow = new Adw.ActionRow({
            title: '自定义背景颜色',
            subtitle: '仅在配色主题设为“自定义颜色”时生效',
        });
        const bgColorBtn = new Gtk.ColorDialogButton({
            dialog: new Gtk.ColorDialog({with_alpha: false}),
            rgba: hexToRgba(settings.get_string('custom-bg-color'), '#18181c'),
            valign: Gtk.Align.CENTER,
        });
        bgColorBtn.connect('notify::rgba', () => {
            settings.set_string('custom-bg-color', rgbaToHex(bgColorBtn.get_rgba()));
        });
        bgColorRow.add_suffix(bgColorBtn);
        group.add(bgColorRow);

        // Custom text color
        const textColorRow = new Adw.ActionRow({
            title: '自定义文字颜色',
            subtitle: '仅在配色主题设为“自定义颜色”时生效',
        });
        const textColorBtn = new Gtk.ColorDialogButton({
            dialog: new Gtk.ColorDialog({with_alpha: false}),
            rgba: hexToRgba(settings.get_string('custom-text-color'), '#f0f0f5'),
            valign: Gtk.Align.CENTER,
        });
        textColorBtn.connect('notify::rgba', () => {
            settings.set_string('custom-text-color', rgbaToHex(textColorBtn.get_rgba()));
        });
        textColorRow.add_suffix(textColorBtn);
        group.add(textColorRow);

        const syncCustomColorSensitivity = () => {
            const isCustom = settings.get_string('theme-mode') === 'custom';
            bgColorRow.sensitive = isCustom;
            textColorRow.sensitive = isCustom;
        };
        syncCustomColorSensitivity();

        themeRow.connect('notify::selected', () => {
            const val = THEME_VALUES[themeRow.selected] ?? 'dark';
            settings.set_string('theme-mode', val);
            syncCustomColorSensitivity();
        });

        // Background style (reserved for future styles)
        const styleRow = new Adw.ComboRow({
            title: '背景风格',
            subtitle: '当前提供纯色半透明，后续版本将扩展更多背景风格',
            model: Gtk.StringList.new(['纯色半透明（v1 默认）']),
            selected: 0,
            sensitive: false,
        });
        group.add(styleRow);

        // Reset appearance button
        const resetAppearanceRow = new Adw.ActionRow({
            title: '恢复默认外观',
            subtitle: '将主题、透明度、字号、圆角和自定义颜色重置为默认值',
        });
        const resetAppearanceBtn = new Gtk.Button({
            label: '恢复默认',
            valign: Gtk.Align.CENTER,
        });
        resetAppearanceBtn.connect('clicked', () => {
            for (const key of [
                'theme-mode',
                'background-opacity',
                'font-size',
                'border-radius',
                'toolbar-height',
                'custom-bg-color',
                'custom-text-color',
                'background-style',
            ]) {
                settings.reset(key);
            }
            themeRow.selected = Math.max(0, THEME_VALUES.indexOf(settings.get_string('theme-mode')));
            opacityScale.set_value(settings.get_double('background-opacity'));
            bgColorBtn.set_rgba(hexToRgba(settings.get_string('custom-bg-color'), '#18181c'));
            textColorBtn.set_rgba(hexToRgba(settings.get_string('custom-text-color'), '#f0f0f5'));
            syncCustomColorSensitivity();
        });
        resetAppearanceRow.add_suffix(resetAppearanceBtn);
        group.add(resetAppearanceRow);
    }

    _buildStorageGroup(page, settings, window) {
        const group = new Adw.PreferencesGroup({
            title: '文件存储与编辑',
            description: '支持本地纯文本/Markdown 文件实时双向刷新',
        });
        page.add(group);

        // Note file path row (supports direct path typing with ~/ and browsing)
        const fileRow = new Adw.EntryRow({
            title: '笔记文件路径（留空使用默认路径，支持 ~/）',
            text: settings.get_string('file-path') || getDefaultNotePath(),
            show_apply_button: true,
        });

        const fileBtns = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 6,
            valign: Gtk.Align.CENTER,
        });

        const chooseFileBtn = new Gtk.Button({label: '浏览…'});
        const resetFileBtn = new Gtk.Button({label: '默认'});

        fileRow.connect('apply', () => {
            const raw = fileRow.text.trim();
            if (!raw || raw === getDefaultNotePath()) {
                settings.reset('file-path');
                fileRow.text = getDefaultNotePath();
            } else {
                settings.set_string('file-path', raw);
            }
        });

        chooseFileBtn.connect('clicked', () => {
            const dialog = new Gtk.FileDialog({
                title: '选择笔记文件（支持 .md / .txt）',
            });
            dialog.open(window, null, (dlg, res) => {
                try {
                    const file = dlg.open_finish(res);
                    const path = file?.get_path();
                    if (path) {
                        settings.set_string('file-path', path);
                        fileRow.text = path;
                    }
                } catch (_err) {
                    // User cancelled dialog
                }
            });
        });

        resetFileBtn.connect('clicked', () => {
            settings.reset('file-path');
            fileRow.text = getDefaultNotePath();
        });

        fileBtns.append(chooseFileBtn);
        fileBtns.append(resetFileBtn);
        fileRow.add_suffix(fileBtns);
        group.add(fileRow);

        // Max character count
        const maxCharsRow = new Adw.SpinRow({
            title: '字数上限',
            subtitle: '按字符数限制编辑长度；外部文件超限时仅截断显示，不改动原文件',
            adjustment: new Gtk.Adjustment({
                lower: 500,
                upper: 20000,
                step_increment: 500,
                value: settings.get_int('max-chars'),
            }),
        });
        settings.bind('max-chars', maxCharsRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        group.add(maxCharsRow);

        // Toggle edit mode shortcut
        const shortcutRow = new Adw.ActionRow({
            title: '切换编辑 / 只读模式快捷键',
            subtitle: '仅在笔记框可见且未被普通窗口遮挡时激活编辑模式',
        });

        const getShortcutLabel = () => {
            const arr = settings.get_strv('toggle-edit-shortcut');
            return arr?.[0] || '未设置';
        };

        const shortcutBtn = new Gtk.Button({
            label: getShortcutLabel(),
            valign: Gtk.Align.CENTER,
        });

        shortcutBtn.connect('clicked', () => {
            this._openShortcutDialog(window, settings, () => {
                shortcutBtn.label = getShortcutLabel();
            });
        });

        shortcutRow.add_suffix(shortcutBtn);
        group.add(shortcutRow);
    }

    _openShortcutDialog(parentWindow, settings, onUpdated) {
        const dialog = new Adw.Window({
            transient_for: parentWindow,
            modal: true,
            default_width: 380,
            default_height: 170,
            resizable: false,
            title: '设置快捷键',
        });

        const box = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 12,
            margin_top: 24,
            margin_bottom: 24,
            margin_start: 24,
            margin_end: 24,
            valign: Gtk.Align.CENTER,
        });

        const title = new Gtk.Label({
            label: '请按下新的组合快捷键（需含 Ctrl / Alt / Super）',
            wrap: true,
        });
        const hint = new Gtk.Label({
            label: '按 Esc 取消 · 按 BackSpace 恢复默认 <Super><Alt>n',
            css_classes: ['dim-label'],
            wrap: true,
        });

        box.append(title);
        box.append(hint);
        dialog.set_content(box);

        const controller = new Gtk.EventControllerKey();
        controller.connect('key-pressed', (_ctrl, keyval, _keycode, state) => {
            if (keyval === Gdk.KEY_Escape) {
                dialog.close();
                return Gdk.EVENT_STOP;
            }

            if (keyval === Gdk.KEY_BackSpace) {
                settings.reset('toggle-edit-shortcut');
                onUpdated();
                dialog.close();
                return Gdk.EVENT_STOP;
            }

            if (isValidAccelerator(keyval, state)) {
                const cleanMods = state & Gtk.accelerator_get_default_mod_mask();
                const accel = Gtk.accelerator_name(keyval, cleanMods);
                if (accel) {
                    settings.set_strv('toggle-edit-shortcut', [accel]);
                    onUpdated();
                    dialog.close();
                    return Gdk.EVENT_STOP;
                }
            }

            return Gdk.EVENT_PROPAGATE;
        });

        dialog.add_controller(controller);
        dialog.present();
    }

    _buildGeometryGroup(page, settings) {
        const group = new Adw.PreferencesGroup({
            title: '位置与尺寸',
            description: '可直接悬停拖动顶部移动位置、拖动右下角或边缘调整大小',
        });
        page.add(group);

        const formatGeom = () => {
            const x = settings.get_int('pos-x');
            const y = settings.get_int('pos-y');
            const w = settings.get_int('width');
            const h = settings.get_int('height');
            return `位置 (${x}, ${y}) · 尺寸 ${w} × ${h} px`;
        };

        const geomRow = new Adw.ActionRow({
            title: '当前桌面布局',
            subtitle: formatGeom(),
        });

        const resetGeomBtn = new Gtk.Button({
            label: '重置位置与大小',
            valign: Gtk.Align.CENTER,
        });

        resetGeomBtn.connect('clicked', () => {
            for (const key of ['pos-x', 'pos-y', 'width', 'height'])
                settings.reset(key);
            geomRow.subtitle = formatGeom();
        });

        geomRow.add_suffix(resetGeomBtn);
        group.add(geomRow);
    }
}
