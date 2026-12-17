import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {FileStore} from './core/fileStore.js';
import {NoteWidget} from './ui/noteWidget.js';

const APPEARANCE_KEYS = [
    'theme-mode',
    'background-opacity',
    'font-size',
    'border-radius',
    'toolbar-height',
    'custom-bg-color',
    'custom-text-color',
    'background-style',
];

const GEOMETRY_KEYS = ['pos-x', 'pos-y', 'width', 'height'];

/**
 * Identify desktop-background windows (such as Ubuntu's Desktop Icons NG / DING)
 * so DeskNote always stacks above wallpaper & DING while remaining strictly below
 * all normal application windows.
 * @param {import('gi://Meta').default.Window | null} metaWindow
 * @returns {boolean}
 */
function isDesktopBackgroundWindow(metaWindow) {
    if (!metaWindow)
        return true;

    if (metaWindow.customJS_ding)
        return true;

    if (metaWindow.get_window_type() === Meta.WindowType.DESKTOP)
        return true;

    const appId = metaWindow.get_gtk_application_id?.() ?? '';
    if (appId === 'com.rastersoft.ding' || appId === 'com.rastersoft.dingtest')
        return true;

    const wmClass = (metaWindow.get_wm_class?.() ?? '').toLowerCase();
    if (wmClass === 'ding' || wmClass === 'com.rastersoft.ding')
        return true;

    const title = metaWindow.get_title?.() ?? '';
    if (title.startsWith('@!') && title.includes(';'))
        return true;

    if (title.startsWith('Desktop Icons'))
        return true;

    return false;
}

export default class DeskNoteExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._restacking = false;
        this._restackLaterId = 0;
        this._restackIdleId = 0;
        this._delayedRestackId = 0;
        this._signalHandles = [];

        this._store = new FileStore({
            rawPath: this._settings.get_string('file-path'),
            onExternalChange: content => this._widget?.handleExternalChange(content),
            onSaveStateChange: state => this._widget?.setSaveState(state),
        });

        this._widget = new NoteWidget({
            settings: this._settings,
            store: this._store,
            onOpenPrefs: () => this.openPreferences(),
            onBeforeEnterEdit: () => this._syncStacking(),
        });

        global.window_group.add_child(this._widget.actor);
        this._syncStacking();

        this._connectSignals();

        Main.wm.addKeybinding(
            'toggle-edit-shortcut',
            this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.POPUP,
            () => this._onToggleEditShortcut()
        );

        // Hide cleanly if enabled while already inside Overview
        if (Main.overview.visible)
            this._widget.actor.visible = false;
    }

    _connect(obj, signal, callback) {
        const id = obj.connect(signal, callback);
        this._signalHandles.push({obj, id});
    }

    _connectSignals() {
        this._connect(global.display, 'restacked', () => this._scheduleRestack());
        this._connect(global.display, 'window-created', () => {
            this._scheduleRestack();
            this._scheduleDelayedRestack();
        });
        this._connect(Main.layoutManager, 'startup-complete', () => {
            this._scheduleRestack();
            this._scheduleDelayedRestack();
        });
        this._connect(global.window_group, 'child-added', (_group, child) => {
            if (!this._restacking && child !== this._widget?.actor)
                this._scheduleRestack();
        });
        this._connect(global.window_manager, 'map', () => this._scheduleRestack());
        this._connect(global.window_manager, 'minimize', () => this._scheduleRestack());
        this._connect(global.window_manager, 'unminimize', () => this._scheduleRestack());
        this._connect(global.window_manager, 'destroy', () => this._scheduleRestack());
        this._connect(global.window_manager, 'switch-workspace', () => this._scheduleRestack());
        this._connect(global.workspace_manager, 'active-workspace-changed', () => this._scheduleRestack());

        this._connect(Main.overview, 'showing', () => {
            if (!this._widget)
                return;
            if (this._widget.isEditing)
                this._widget.exitEditMode();
            this._widget.actor.visible = false;
        });

        this._connect(Main.overview, 'hidden', () => {
            if (!this._widget)
                return;
            this._widget.actor.visible = true;
            this._scheduleRestack();
        });

        this._connect(Main.layoutManager, 'monitors-changed', () => {
            this._widget?.clampToMonitors();
            this._scheduleRestack();
        });

        for (const key of APPEARANCE_KEYS) {
            this._connect(this._settings, `changed::${key}`, () => {
                this._widget?.applyTheme();
            });
        }

        for (const key of GEOMETRY_KEYS) {
            this._connect(this._settings, `changed::${key}`, () => {
                if (!this._widget?.isWritingGeometry)
                    this._widget?.applyGeometryFromSettings();
            });
        }

        this._connect(this._settings, 'changed::max-chars', () => {
            this._widget?.setMaxChars(this._settings.get_int('max-chars'));
        });

        this._connect(this._settings, 'changed::file-path', () => {
            if (!this._store || !this._widget)
                return;
            if (this._widget.isEditing)
                this._widget.exitEditMode();
            const content = this._store.setPath(this._settings.get_string('file-path'));
            this._widget.loadContent(content);
        });
    }

    _scheduleDelayedRestack() {
        if (!this._widget)
            return;
        if (this._delayedRestackId) {
            GLib.source_remove(this._delayedRestackId);
            this._delayedRestackId = 0;
        }
        this._delayedRestackId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 350, () => {
            this._delayedRestackId = 0;
            this._syncStacking();
            return GLib.SOURCE_REMOVE;
        });
    }

    _scheduleRestack() {
        if (!this._widget || this._restackLaterId || this._restackIdleId)
            return;

        const laters = global.compositor?.get_laters?.();
        if (laters) {
            this._restackLaterId = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
                this._restackLaterId = 0;
                this._syncStacking();
                return GLib.SOURCE_REMOVE;
            });
        } else {
            this._restackIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._restackIdleId = 0;
                this._syncStacking();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    /**
     * Keep DeskNote strictly above wallpaper (_backgroundGroup) and all
     * desktop-icon windows (such as Ubuntu's DING on single or multiple
     * monitors), while strictly below the lowest visible normal app window.
     */
    _syncStacking() {
        if (!this._widget || this._restacking)
            return;

        const actor = this._widget.actor;
        if (actor.get_parent() !== global.window_group)
            return;

        const children = global.window_group.get_children();

        // Pass 1: find the highest background / desktop-icon child.
        let lastDesktopIdx = -1;
        for (let i = 0; i < children.length; i++) {
            const child = children[i];
            if (child === actor)
                continue;

            if (child === Main.layoutManager._backgroundGroup) {
                lastDesktopIdx = i;
                continue;
            }

            if (child instanceof Meta.WindowActor) {
                const win = child.meta_window ?? child.get_meta_window?.();
                if (isDesktopBackgroundWindow(win))
                    lastDesktopIdx = i;
            }
        }

        // Pass 2: only look strictly ABOVE lastDesktopIdx for the lowest visible
        // non-minimized normal app window, so hidden/minimized windows earlier in
        // window_group can never push DeskNote underneath DING.
        let firstVisibleNormalAboveDesktop = null;
        for (let i = lastDesktopIdx + 1; i < children.length; i++) {
            const child = children[i];
            if (child === actor)
                continue;

            if (child instanceof Meta.WindowActor) {
                const win = child.meta_window ?? child.get_meta_window?.();
                if (win && !isDesktopBackgroundWindow(win) && child.visible && !win.minimized) {
                    firstVisibleNormalAboveDesktop = child;
                    break;
                }
            }
        }

        this._restacking = true;
        try {
            if (firstVisibleNormalAboveDesktop) {
                global.window_group.set_child_below_sibling(actor, firstVisibleNormalAboveDesktop);
            } else if (lastDesktopIdx >= 0) {
                global.window_group.set_child_above_sibling(actor, children[lastDesktopIdx]);
            } else {
                global.window_group.set_child_above_sibling(actor, null);
            }
        } finally {
            this._restacking = false;
        }
    }

    /**
     * Anti-"blind lock" check (Option A): sample a 5x5 grid across the note box
     * against visible normal windows on the active workspace. If >= 50% of the
     * note box is covered by app windows, consider it occluded so the global
     * shortcut will not capture keyboard input invisibly behind another app.
     */
    _isWidgetOccluded() {
        if (!this._widget || !this._widget.actor.visible)
            return true;

        const actor = this._widget.actor;
        const [nx, ny] = actor.get_transformed_position();
        const [nw, nh] = actor.get_transformed_size();
        if (nw <= 0 || nh <= 0)
            return true;

        const activeWs = global.workspace_manager.get_active_workspace();
        const coveringRects = [];

        for (const winActor of global.get_window_actors()) {
            if (!winActor.visible)
                continue;
            const win = winActor.meta_window ?? winActor.get_meta_window?.();
            if (!win || win.minimized || isDesktopBackgroundWindow(win))
                continue;
            if (!win.showing_on_its_workspace())
                continue;
            if (activeWs && !win.located_on_workspace(activeWs))
                continue;

            const rect = win.get_frame_rect();
            // Quick bounding-box intersection check
            if (
                rect.x + rect.width <= nx ||
                rect.x >= nx + nw ||
                rect.y + rect.height <= ny ||
                rect.y >= ny + nh
            ) {
                continue;
            }
            coveringRects.push(rect);
        }

        if (coveringRects.length === 0)
            return false;

        const grid = 5;
        let covered = 0;
        const total = grid * grid;

        for (let gx = 0; gx < grid; gx++) {
            const px = nx + ((gx + 0.5) / grid) * nw;
            for (let gy = 0; gy < grid; gy++) {
                const py = ny + ((gy + 0.5) / grid) * nh;
                for (const r of coveringRects) {
                    if (px >= r.x && px <= r.x + r.width && py >= r.y && py <= r.y + r.height) {
                        covered++;
                        break;
                    }
                }
            }
        }

        return covered / total >= 0.5;
    }

    _onToggleEditShortcut() {
        if (!this._widget)
            return;

        if (this._widget.isEditing) {
            this._widget.exitEditMode();
            return;
        }

        if (Main.overview.visible || this._isWidgetOccluded())
            return;

        this._widget.enterEditMode();
    }

    disable() {
        Main.wm.removeKeybinding('toggle-edit-shortcut');

        if (this._restackLaterId) {
            global.compositor?.get_laters?.()?.remove(this._restackLaterId);
            this._restackLaterId = 0;
        }

        if (this._restackIdleId) {
            GLib.source_remove(this._restackIdleId);
            this._restackIdleId = 0;
        }

        if (this._delayedRestackId) {
            GLib.source_remove(this._delayedRestackId);
            this._delayedRestackId = 0;
        }

        for (const {obj, id} of this._signalHandles) {
            try {
                obj.disconnect(id);
            } catch (_err) {
                // Ignore if already disposed
            }
        }
        this._signalHandles = [];

        if (this._widget) {
            this._widget.destroy();
            this._widget = null;
        }

        if (this._store) {
            this._store.destroy();
            this._store = null;
        }

        this._settings = null;
    }
}
