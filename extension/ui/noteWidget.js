import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import Shell from 'gi://Shell';

import {clampChars, countChars, toggleTodoLine} from '../core/markdownParser.js';
import {
    buildContainerStyle,
    buildToolbarStyle,
    resolveTheme,
} from '../core/styleManager.js';
import {MarkdownRenderer} from './markdownRenderer.js';
import {NoteEditor} from './noteEditor.js';

const MIN_WIDTH = 240;
const MAX_WIDTH = 1600;
const MIN_HEIGHT = 180;
const MAX_HEIGHT = 1400;
const HOVER_FADE_IN_MS = 140;
const HOVER_FADE_OUT_MS = 190;

/**
 * Find the work area rectangle for the monitor containing (cx, cy),
 * falling back to the primary monitor.
 * @param {number} cx
 * @param {number} cy
 */
function getWorkAreaForPoint(cx, cy) {
    const monitors = Main.layoutManager.monitors ?? [];
    let targetIdx = Main.layoutManager.primaryIndex ?? 0;

    for (let i = 0; i < monitors.length; i++) {
        const m = monitors[i];
        if (cx >= m.x && cx < m.x + m.width && cy >= m.y && cy < m.y + m.height) {
            targetIdx = i;
            break;
        }
    }

    if (monitors.length === 0)
        return {x: 0, y: 0, width: 1280, height: 720};

    if (targetIdx < 0 || targetIdx >= monitors.length)
        targetIdx = 0;

    return Main.layoutManager.getWorkAreaForMonitor(targetIdx);
}

/**
 * Clamp widget geometry so it stays within a valid monitor work area
 * and respects minimum/maximum dimensions.
 */
export function clampGeometry(x, y, width, height) {
    const cx = x + width / 2;
    const cy = y + height / 2;
    const area = getWorkAreaForPoint(cx, cy);

    const maxW = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, area.width - 16));
    const maxH = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, area.height - 16));

    const w = Math.round(Math.max(MIN_WIDTH, Math.min(maxW, width)));
    const h = Math.round(Math.max(MIN_HEIGHT, Math.min(maxH, height)));

    const minX = area.x;
    const maxX = Math.max(area.x, area.x + area.width - w);
    const minY = area.y;
    const maxY = Math.max(area.y, area.y + area.height - h);

    const clampedX = Math.round(Math.max(minX, Math.min(maxX, x)));
    const clampedY = Math.round(Math.max(minY, Math.min(maxY, y)));

    return {x: clampedX, y: clampedY, width: w, height: h};
}

function isPointInActor(actor, px, py) {
    if (!actor || !actor.visible)
        return false;
    const [ax, ay] = actor.get_transformed_position();
    const [aw, ah] = actor.get_transformed_size();
    return px >= ax && px <= ax + aw && py >= ay && py <= ay + ah;
}

/**
 * Check whether an actor belongs to GNOME Shell's IBus candidate popup so
 * mouse-clicking an IME candidate word never dismisses Edit Mode.
 */
function isInsideCandidatePopup(actor) {
    let cur = actor;
    while (cur) {
        if (
            cur.has_style_class_name?.('candidate-popup-content') ||
            cur.has_style_class_name?.('candidate-popup-boxpointer') ||
            cur.has_style_class_name?.('candidate-box')
        ) {
            return true;
        }
        cur = cur.get_parent?.();
    }
    return false;
}

export class NoteWidget {
    /**
     * @param {{
     *   settings: import('gi://Gio').default.Settings,
     *   store: import('../core/fileStore.js').FileStore,
     *   onOpenPrefs: () => void,
     *   onBeforeEnterEdit?: () => void,
     * }} options
     */
    constructor({settings, store, onOpenPrefs, onBeforeEnterEdit}) {
        this._settings = settings;
        this._store = store;
        this._onOpenPrefs = onOpenPrefs;
        this._onBeforeEnterEdit = onBeforeEnterEdit ?? null;

        this._isEditing = false;
        this._editedSinceEnter = false;
        this._destroyed = false;
        this._writingGeometry = false;

        this._rawFileContent = '';
        this._isTruncatedExternal = false;
        this._pendingExternalContent = null;
        this._saveState = 'saved';
        this._maxChars = this._settings.get_int('max-chars');
        this._theme = resolveTheme(this._settings);

        // Modal & drag/resize state
        this._modalGrab = null;
        this._modalEventId = 0;
        this._dragMode = null; // 'move' | 'e' | 's' | 'se'
        this._dragGrab = null;
        this._dragGrabActor = null;
        this._dragEventId = 0;
        this._dragOrigin = null;

        this._buildUi();
        this.applyGeometryFromSettings();
        this.applyTheme();
        this.loadContent(this._store.lastKnownContent);
    }

    get actor() {
        return this._container;
    }

    get isEditing() {
        return this._isEditing;
    }

    get isWritingGeometry() {
        return this._writingGeometry;
    }

    _buildUi() {
        this._container = new St.BoxLayout({
            style_class: 'desknote-container',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            track_hover: true,
            clip_to_allocation: true,
        });

        // 1. Minimalist hover toolbar with fixed/custom width centered in a full-width top drag strip
        this._toolbar = new St.BoxLayout({
            style_class: 'desknote-toolbar',
            orientation: Clutter.Orientation.HORIZONTAL,
            reactive: true,
            x_expand: false,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.FILL,
            opacity: 0,
        });

        this._toolbarRow = new St.Bin({
            style_class: 'desknote-toolbar-row',
            reactive: true,
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            cursor_type: Clutter.CursorType.GRAB,
            child: this._toolbar,
        });

        this._dragArea = new St.BoxLayout({
            style_class: 'desknote-drag-area',
            orientation: Clutter.Orientation.HORIZONTAL,
            reactive: true,
            x_expand: true,
            y_expand: true,
            y_align: Clutter.ActorAlign.FILL,
            cursor_type: Clutter.CursorType.GRAB,
        });

        this._statusDot = new St.Widget({
            style_class: 'desknote-status-dot',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._titleLabel = new St.Label({
            style_class: 'desknote-toolbar-title',
            text: 'DeskNote',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._dragArea.add_child(this._statusDot);
        this._dragArea.add_child(this._titleLabel);

        this._charCountLabel = new St.Label({
            style_class: 'desknote-char-counter',
            text: `0 / ${this._maxChars}`,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._modeBtn = new St.Button({
            style_class: 'desknote-mode-btn',
            label: '编辑',
            reactive: true,
            can_focus: false,
            cursor_type: Clutter.CursorType.POINTER,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._prefsBtn = new St.Button({
            style_class: 'desknote-icon-btn',
            reactive: true,
            can_focus: false,
            cursor_type: Clutter.CursorType.POINTER,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({
                icon_name: 'emblem-system-symbolic',
                icon_size: 13,
            }),
        });

        this._toolbar.add_child(this._dragArea);
        this._toolbar.add_child(this._charCountLabel);
        this._toolbar.add_child(this._modeBtn);
        this._toolbar.add_child(this._prefsBtn);

        // 2. Non-destructive status/conflict banner (hidden unless needed)
        this._banner = new St.BoxLayout({
            style_class: 'desknote-banner',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            visible: false,
        });

        this._bannerLabel = new St.Label({
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._bannerLabel.clutter_text.line_wrap = true;
        this._bannerLabel.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._bannerLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;

        this._bannerActionBtn = new St.Button({
            style_class: 'desknote-banner-btn',
            label: '重新加载',
            reactive: true,
            can_focus: false,
            cursor_type: Clutter.CursorType.POINTER,
            visible: false,
        });

        this._banner.add_child(this._bannerLabel);
        this._banner.add_child(this._bannerActionBtn);

        // 3. Body overlay stack: renderer / editor + edge & corner resize grips
        this._bodyStack = new St.Widget({
            style_class: 'desknote-body-stack',
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
        });

        this._renderer = new MarkdownRenderer({
            onToggleTodo: lineIndex => this._handleToggleTodo(lineIndex),
        });

        this._editor = new NoteEditor({
            maxChars: this._maxChars,
            onTextChanged: (text, charCount, atLimit) => {
                this._handleEditorTextChanged(text, charCount, atLimit);
            },
            onRequestExit: () => this.exitEditMode(),
        });
        this._editor.actor.visible = false;

        // Subtle invisible right/bottom resize strips + hover-visible SE corner handle
        this._rightEdgeHandle = new St.Widget({
            reactive: true,
            width: 6,
            x_align: Clutter.ActorAlign.END,
            x_expand: true,
            y_expand: true,
            style: 'margin-bottom: 22px;',
            cursor_type: Clutter.CursorType.E_RESIZE,
        });

        this._bottomEdgeHandle = new St.Widget({
            reactive: true,
            height: 6,
            y_align: Clutter.ActorAlign.END,
            x_expand: true,
            y_expand: true,
            style: 'margin-right: 22px;',
            cursor_type: Clutter.CursorType.S_RESIZE,
        });

        this._cornerResizeHandle = new St.Label({
            style_class: 'desknote-resize-handle',
            text: '◢',
            reactive: true,
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.END,
            x_expand: true,
            y_expand: true,
            opacity: 0,
            cursor_type: Clutter.CursorType.SE_RESIZE,
        });

        this._bodyStack.add_child(this._renderer.actor);
        this._bodyStack.add_child(this._editor.actor);
        this._bodyStack.add_child(this._rightEdgeHandle);
        this._bodyStack.add_child(this._bottomEdgeHandle);
        this._bodyStack.add_child(this._cornerResizeHandle);

        this._container.add_child(this._toolbarRow);
        this._container.add_child(this._banner);
        this._container.add_child(this._bodyStack);

        // Wire signals
        this._hoverSignalId = this._container.connect('notify::hover', () => {
            this._updateChromeVisibility();
        });

        this._modeBtnSignalId = this._modeBtn.connect('clicked', () => {
            this.toggleEditMode();
        });

        this._prefsBtnSignalId = this._prefsBtn.connect('clicked', () => {
            if (this._isEditing)
                this.exitEditMode();
            this._onOpenPrefs?.();
        });

        this._bannerActionSignalId = this._bannerActionBtn.connect('clicked', () => {
            if (this._pendingExternalContent !== null) {
                const fresh = this._pendingExternalContent;
                this._pendingExternalContent = null;
                this._applyContentIntoEditor(fresh);
            }
        });

        this._dragPressId = this._dragArea.connect('button-press-event', (_actor, event) => {
            if (event.get_button() !== 1)
                return Clutter.EVENT_PROPAGATE;
            this._beginDrag('move', event);
            return Clutter.EVENT_STOP;
        });

        // Allow dragging from the entire top strip (both centered toolbar gaps and side margins)
        this._toolbarRowPressId = this._toolbarRow.connect('button-press-event', (_actor, event) => {
            if (event.get_button() !== 1)
                return Clutter.EVENT_PROPAGATE;
            const [ex, ey] = event.get_coords();
            if (isPointInActor(this._modeBtn, ex, ey) || isPointInActor(this._prefsBtn, ex, ey))
                return Clutter.EVENT_PROPAGATE;
            this._beginDrag('move', event);
            return Clutter.EVENT_STOP;
        });

        this._rightResizeId = this._rightEdgeHandle.connect('button-press-event', (_actor, event) => {
            if (event.get_button() !== 1)
                return Clutter.EVENT_PROPAGATE;
            this._beginDrag('e', event);
            return Clutter.EVENT_STOP;
        });

        this._bottomResizeId = this._bottomEdgeHandle.connect('button-press-event', (_actor, event) => {
            if (event.get_button() !== 1)
                return Clutter.EVENT_PROPAGATE;
            this._beginDrag('s', event);
            return Clutter.EVENT_STOP;
        });

        this._cornerResizeId = this._cornerResizeHandle.connect('button-press-event', (_actor, event) => {
            if (event.get_button() !== 1)
                return Clutter.EVENT_PROPAGATE;
            this._beginDrag('se', event);
            return Clutter.EVENT_STOP;
        });
    }

    _updateChromeVisibility() {
        if (this._destroyed)
            return;

        const showToolbar = this._isEditing || this._dragMode !== null || this._container.hover;
        const showCorner = this._dragMode !== null || this._container.hover;

        this._toolbar.remove_all_transitions();
        this._toolbar.ease({
            opacity: showToolbar ? 255 : 0,
            duration: showToolbar ? HOVER_FADE_IN_MS : HOVER_FADE_OUT_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });

        this._cornerResizeHandle.remove_all_transitions();
        this._cornerResizeHandle.ease({
            opacity: showCorner ? 175 : 0,
            duration: showCorner ? HOVER_FADE_IN_MS : HOVER_FADE_OUT_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _syncToolbarWidth(containerWidth = this._container.width) {
        if (!this._toolbar)
            return;
        const target = this._theme?.toolbarWidth ?? 300;
        const avail = containerWidth > 0 ? Math.max(200, Math.round(containerWidth) - 12) : target;
        this._toolbar.set_width(Math.min(target, avail));
    }

    applyGeometryFromSettings() {
        const rawX = this._settings.get_int('pos-x');
        const rawY = this._settings.get_int('pos-y');
        const rawW = this._settings.get_int('width');
        const rawH = this._settings.get_int('height');

        const clamped = clampGeometry(rawX, rawY, rawW, rawH);
        this._container.set_position(clamped.x, clamped.y);
        this._container.set_size(clamped.width, clamped.height);
        this._syncToolbarWidth(clamped.width);
    }

    clampToMonitors() {
        const clamped = clampGeometry(
            this._container.x,
            this._container.y,
            this._container.width,
            this._container.height
        );
        this._container.set_position(clamped.x, clamped.y);
        this._container.set_size(clamped.width, clamped.height);
        this._syncToolbarWidth(clamped.width);
        this._persistGeometry(clamped);
    }

    _persistGeometry({x, y, width, height}) {
        this._writingGeometry = true;
        try {
            if (this._settings.get_int('pos-x') !== x)
                this._settings.set_int('pos-x', x);
            if (this._settings.get_int('pos-y') !== y)
                this._settings.set_int('pos-y', y);
            if (this._settings.get_int('width') !== width)
                this._settings.set_int('width', width);
            if (this._settings.get_int('height') !== height)
                this._settings.set_int('height', height);
        } finally {
            this._writingGeometry = false;
        }
    }

    applyTheme() {
        this._theme = resolveTheme(this._settings);
        const theme = this._theme;

        this._container.set_style(buildContainerStyle(theme, this._isEditing));
        this._toolbar.set_style(buildToolbarStyle(theme));
        this._syncToolbarWidth();
        this._prefsBtn.set_style(`color: ${theme.mutedTextColor};`);
        this._cornerResizeHandle.set_style(`color: ${theme.mutedTextColor};`);
        this._banner.set_style(`background-color: ${theme.warnBg}; color: ${theme.warnFg};`);
        this._bannerActionBtn.set_style(
            `background-color: ${theme.accentSoftBg}; color: ${theme.accentColor};`
        );

        this._updateModeChrome();
        this._updateStatusIndicator();
        this._renderer.setTheme(theme);
        this._editor.setTheme(theme);
    }

    setMaxChars(maxChars) {
        this._maxChars = Math.max(500, Math.min(20000, maxChars));
        this._editor.setMaxChars(this._maxChars);

        if (!this._isEditing)
            this.loadContent(this._rawFileContent);
        else
            this._updateCharCounter(countChars(this._editor.getText()));
    }

    setSaveState(state) {
        this._saveState = state;
        this._updateStatusIndicator();
    }

    /**
     * Load file contents into view mode (called on startup, file switch, or external change).
     * Never writes back or destroys oversized external files.
     * @param {string} content
     */
    loadContent(content) {
        this._rawFileContent = content ?? '';
        this._pendingExternalContent = null;

        const clamped = clampChars(this._rawFileContent, this._maxChars);
        this._isTruncatedExternal = clamped.truncated;

        this._renderer.render(clamped.text);
        this._updateCharCounter(clamped.totalChars);

        if (clamped.truncated) {
            this._showBanner(
                `外部文件超出上限（${clamped.totalChars}/${this._maxChars}），已截断显示，原文件未修改`,
                false
            );
        } else {
            this._hideBanner();
        }
    }

    /**
     * Handle live update from Gio.FileMonitor.
     * @param {string} newContent
     */
    handleExternalChange(newContent) {
        if (this._destroyed)
            return;

        if (this._isEditing) {
            this._pendingExternalContent = newContent;
            this._showBanner('本地文件已在外部更新', true);
            return;
        }

        this.loadContent(newContent);
    }

    _handleToggleTodo(lineIndex) {
        if (this._isEditing)
            return;

        // Toggle on the full underlying file content so oversized external tails remain intact
        const res = toggleTodoLine(this._rawFileContent, lineIndex);
        if (!res.changed)
            return;

        this._rawFileContent = res.content;
        const clamped = clampChars(this._rawFileContent, this._maxChars);
        this._renderer.render(clamped.text);
        this._updateCharCounter(clamped.totalChars);
        this._store.flushSync(this._rawFileContent);
    }

    _handleEditorTextChanged(text, charCount, atLimit) {
        this._editedSinceEnter = true;
        this._isTruncatedExternal = false;
        this._updateCharCounter(charCount, atLimit);

        if (atLimit && !this._pendingExternalContent) {
            this._showBanner(`已达字数上限（${this._maxChars} 字）`, false);
        } else if (!this._pendingExternalContent) {
            this._hideBanner();
        }

        this._rawFileContent = text;
        this._store.scheduleSave(text);
    }

    _applyContentIntoEditor(content) {
        this._rawFileContent = content ?? '';
        const clamped = this._editor.setText(this._rawFileContent);
        this._editedSinceEnter = false;
        this._isTruncatedExternal = clamped.truncated;
        this._updateCharCounter(clamped.totalChars, clamped.truncated);

        if (clamped.truncated) {
            this._showBanner(
                `原文件超出上限（${clamped.totalChars}/${this._maxChars}），直接按 Esc 退出可保留原文件`,
                false
            );
        } else {
            this._hideBanner();
        }
    }

    toggleEditMode() {
        if (this._isEditing)
            this.exitEditMode();
        else
            this.enterEditMode();
    }

    enterEditMode() {
        if (this._isEditing || this._destroyed)
            return;

        this._endDrag(false);
        this._onBeforeEnterEdit?.();

        const grab = Main.pushModal(this._container, {
            actionMode: Shell.ActionMode.POPUP,
        });
        if (!grab)
            return;

        this._modalGrab = grab;
        this._isEditing = true;
        this._pendingExternalContent = null;

        this._renderer.actor.visible = false;
        this._editor.actor.visible = true;
        this._applyContentIntoEditor(this._rawFileContent);

        this._container.set_style(buildContainerStyle(this._theme, true));
        this._updateModeChrome();
        this._updateStatusIndicator();
        this._updateChromeVisibility();

        // In Clutter 18 (GNOME Shell 50), grabbed pointer events do not pass
        // through global.stage's captured-event phase; they are delivered to
        // the grabbed actor's 'event' signal instead (cf. shell ui/dnd.js).
        this._modalEventId = this._container.connect('event', (_actor, event) => {
            if (this._dragMode)
                return Clutter.EVENT_PROPAGATE;
            if (event.type() !== Clutter.EventType.BUTTON_PRESS)
                return Clutter.EVENT_PROPAGATE;

            const [ex, ey] = event.get_coords();
            const [wx, wy] = this._container.get_transformed_position();
            const [ww, wh] = this._container.get_transformed_size();

            if (ex >= wx && ex <= wx + ww && ey >= wy && ey <= wy + wh)
                return Clutter.EVENT_PROPAGATE;

            const src = event.get_source?.()
                ?? global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ex, ey);
            if (isInsideCandidatePopup(src))
                return Clutter.EVENT_PROPAGATE;

            this.exitEditMode();
            return Clutter.EVENT_STOP;
        });

        this._editor.focus();
    }

    exitEditMode() {
        if (!this._isEditing)
            return;

        this._endDrag(false);

        if (this._modalEventId) {
            this._container.disconnect(this._modalEventId);
            this._modalEventId = 0;
        }

        if (this._modalGrab) {
            Main.popModal(this._modalGrab);
            this._modalGrab = null;
        }

        this._isEditing = false;

        if (this._editedSinceEnter) {
            const finalText = this._editor.getText();
            this._rawFileContent = finalText;
            this._store.flushSync(finalText);
            this._editedSinceEnter = false;
        } else if (this._pendingExternalContent !== null) {
            this._rawFileContent = this._pendingExternalContent;
            this._pendingExternalContent = null;
        }

        this._editor.actor.visible = false;
        this._renderer.actor.visible = true;

        this.loadContent(this._rawFileContent);
        this._container.set_style(buildContainerStyle(this._theme, false));
        this._updateModeChrome();
        this._updateStatusIndicator();
        this._updateChromeVisibility();
    }

    _updateModeChrome() {
        const theme = this._theme;
        if (this._isEditing) {
            this._titleLabel.text = '编辑中 · Esc 退出';
            this._titleLabel.set_style(`color: ${theme.accentColor};`);
            this._modeBtn.label = '完成';
            this._modeBtn.set_style(
                `background-color: ${theme.accentSoftBg}; color: ${theme.accentColor};`
            );
        } else {
            this._titleLabel.text = 'DeskNote';
            this._titleLabel.set_style(`color: ${theme.mutedTextColor};`);
            this._modeBtn.label = '编辑';
            this._modeBtn.set_style(
                `background-color: ${theme.buttonHoverBg}; color: ${theme.textColor};`
            );
        }
    }

    _updateStatusIndicator() {
        const theme = this._theme;
        let dotColor;
        if (this._saveState === 'error')
            dotColor = '#ef4444';
        else if (this._saveState === 'pending')
            dotColor = '#f59e0b';
        else if (this._isEditing)
            dotColor = theme.accentColor;
        else
            dotColor = '#34d399';

        this._statusDot.set_style(`background-color: ${dotColor};`);
    }

    _updateCharCounter(charCount, warnOverride = false) {
        const over = warnOverride || charCount >= this._maxChars;
        this._charCountLabel.text = `${charCount} / ${this._maxChars}`;
        this._charCountLabel.set_style(
            `color: ${over ? this._theme.warnFg : this._theme.mutedTextColor};`
        );
    }

    _showBanner(text, showReloadButton) {
        this._bannerLabel.text = text;
        this._bannerActionBtn.visible = showReloadButton;
        this._banner.visible = true;
    }

    _hideBanner() {
        this._banner.visible = false;
        this._bannerActionBtn.visible = false;
    }

    _beginDrag(mode, event) {
        if (this._dragMode)
            this._endDrag(false);

        const [startX, startY] = event.get_coords();
        this._dragMode = mode;
        this._dragOrigin = {
            pointerX: startX,
            pointerY: startY,
            x: this._container.x,
            y: this._container.y,
            width: this._container.width,
            height: this._container.height,
        };

        const cursorMap = {
            move: Clutter.CursorType.GRABBING,
            e: Clutter.CursorType.E_RESIZE,
            s: Clutter.CursorType.S_RESIZE,
            se: Clutter.CursorType.SE_RESIZE,
        };

        if (mode === 'move')
            this._dragArea.cursor_type = Clutter.CursorType.GRABBING;

        // Follow GNOME Shell 50's ui/dnd.js pattern: grab onto a dedicated
        // event-handler actor in Main.uiGroup and connect to its 'event'
        // signal (stage 'captured-event' does not run during an active grab).
        this._dragGrabActor = new Clutter.Actor({
            width: 0,
            height: 0,
            reactive: true,
            cursor_type: cursorMap[mode] ?? Clutter.CursorType.DEFAULT,
        });
        Main.uiGroup.add_child(this._dragGrabActor);

        this._dragEventId = this._dragGrabActor.connect('event', (_actor, ev) => {
            const type = ev.type();

            if (type === Clutter.EventType.MOTION) {
                const [curX, curY] = ev.get_coords();
                this._applyDragDelta(curX - this._dragOrigin.pointerX, curY - this._dragOrigin.pointerY);
                return Clutter.EVENT_STOP;
            }

            if (type === Clutter.EventType.BUTTON_RELEASE) {
                this._endDrag(true);
                return Clutter.EVENT_STOP;
            }

            if (type === Clutter.EventType.KEY_PRESS && ev.get_key_symbol() === Clutter.KEY_Escape) {
                this._endDrag(false);
                return Clutter.EVENT_STOP;
            }

            return Clutter.EVENT_STOP;
        });

        try {
            this._dragGrab = global.stage.grab(this._dragGrabActor);
        } catch (_err) {
            this._endDrag(false);
            return;
        }

        this._updateChromeVisibility();
    }

    _applyDragDelta(dx, dy) {
        if (!this._dragOrigin || !this._dragMode)
            return;

        const o = this._dragOrigin;
        if (this._dragMode === 'move') {
            const clamped = clampGeometry(o.x + dx, o.y + dy, o.width, o.height);
            this._container.set_position(clamped.x, clamped.y);
            return;
        }

        let nextW = o.width;
        let nextH = o.height;
        if (this._dragMode === 'e' || this._dragMode === 'se')
            nextW = o.width + dx;
        if (this._dragMode === 's' || this._dragMode === 'se')
            nextH = o.height + dy;

        const area = getWorkAreaForPoint(o.x + o.width / 2, o.y + o.height / 2);
        const maxW = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, area.x + area.width - o.x));
        const maxH = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, area.y + area.height - o.y));

        const clampedW = Math.round(Math.max(MIN_WIDTH, Math.min(maxW, nextW)));
        const clampedH = Math.round(Math.max(MIN_HEIGHT, Math.min(maxH, nextH)));
        this._container.set_size(clampedW, clampedH);
        this._syncToolbarWidth(clampedW);
    }

    _endDrag(commit) {
        if (!this._dragMode)
            return;

        const origin = this._dragOrigin;
        this._dragMode = null;
        this._dragOrigin = null;
        this._dragArea.cursor_type = Clutter.CursorType.GRAB;

        if (this._dragGrab) {
            this._dragGrab.dismiss();
            this._dragGrab = null;
        }

        if (this._dragGrabActor) {
            if (this._dragEventId) {
                this._dragGrabActor.disconnect(this._dragEventId);
                this._dragEventId = 0;
            }
            this._dragGrabActor.destroy();
            this._dragGrabActor = null;
        }

        if (!commit && origin) {
            this._container.set_position(origin.x, origin.y);
            this._container.set_size(origin.width, origin.height);
            this._syncToolbarWidth(origin.width);
        } else if (commit) {
            const finalGeom = clampGeometry(
                this._container.x,
                this._container.y,
                this._container.width,
                this._container.height
            );
            this._container.set_position(finalGeom.x, finalGeom.y);
            this._container.set_size(finalGeom.width, finalGeom.height);
            this._syncToolbarWidth(finalGeom.width);
            this._persistGeometry(finalGeom);
        }

        this._updateChromeVisibility();
    }

    destroy() {
        if (this._destroyed)
            return;

        this.exitEditMode();
        this._endDrag(false);
        this._destroyed = true;

        if (this._hoverSignalId)
            this._container.disconnect(this._hoverSignalId);
        if (this._modeBtnSignalId)
            this._modeBtn.disconnect(this._modeBtnSignalId);
        if (this._prefsBtnSignalId)
            this._prefsBtn.disconnect(this._prefsBtnSignalId);
        if (this._bannerActionSignalId)
            this._bannerActionBtn.disconnect(this._bannerActionSignalId);
        if (this._dragPressId)
            this._dragArea.disconnect(this._dragPressId);
        if (this._toolbarRowPressId)
            this._toolbarRow.disconnect(this._toolbarRowPressId);
        if (this._rightResizeId)
            this._rightEdgeHandle.disconnect(this._rightResizeId);
        if (this._bottomResizeId)
            this._bottomEdgeHandle.disconnect(this._bottomResizeId);
        if (this._cornerResizeId)
            this._cornerResizeHandle.disconnect(this._cornerResizeId);

        this._renderer.destroy();
        this._editor.destroy();
        this._container.destroy();
    }
}
