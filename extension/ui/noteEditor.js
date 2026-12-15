import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {clampChars, countChars} from '../core/markdownParser.js';

/**
 * Plain-text multi-line editor backed by St.Entry / Clutter.Text.
 * Supports IBus IME (e.g. ibus-rime), clipboard shortcuts, word wrap,
 * and hard Unicode character limit enforcement.
 */
export class NoteEditor {
    /**
     * @param {{ maxChars: number, onTextChanged: (text: string, charCount: number, atLimit: boolean) => void, onRequestExit: () => void }} options
     */
    constructor({maxChars, onTextChanged, onRequestExit}) {
        this._maxChars = maxChars;
        this._onTextChanged = onTextChanged;
        this._onRequestExit = onRequestExit;
        this._suppressSignal = false;

        this._entry = new St.Entry({
            style_class: 'desknote-editor-entry',
            can_focus: true,
            reactive: true,
            x_expand: true,
            y_expand: true,
            hint_text: '在此输入笔记（支持轻量 Markdown 与 - [ ] 待办）...',
            cursor_type: Clutter.CursorType.TEXT,
        });

        const ct = this._entry.clutter_text;
        ct.single_line_mode = false;
        ct.activatable = false;
        ct.line_wrap = true;
        ct.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        ct.ellipsize = Pango.EllipsizeMode.NONE;
        ct.editable = true;
        ct.selectable = true;
        ct.max_length = this._maxChars;

        this._textChangedId = ct.connect('text-changed', () => {
            if (this._suppressSignal)
                return;

            const current = ct.get_text() ?? '';
            const clamped = clampChars(current, this._maxChars);
            if (clamped.truncated) {
                this._suppressSignal = true;
                ct.set_text(clamped.text);
                ct.set_cursor_position(-1);
                this._suppressSignal = false;
                this._onTextChanged?.(clamped.text, this._maxChars, true);
                return;
            }

            const len = clamped.totalChars;
            this._onTextChanged?.(current, len, len >= this._maxChars);
        });

        // Listen on clutter_text key-press-event (after IBus IM processing) so
        // Escape cancels IME preedit first when active, and exits edit mode
        // cleanly when no preedit is open.
        this._keyPressId = ct.connect('key-press-event', (_actor, event) => {
            const sym = event.get_key_symbol();
            if (sym === Clutter.KEY_Escape) {
                this._onRequestExit?.();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this._innerBox = new St.BoxLayout({
            style_class: 'desknote-editor-wrapper',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            x_expand: true,
            y_expand: true,
            cursor_type: Clutter.CursorType.TEXT,
        });
        this._innerBox.add_child(this._entry);

        // Clicking empty space below the last line focuses the entry
        this._wrapperPressId = this._innerBox.connect('button-press-event', (_actor, event) => {
            if (event.get_button() === 1)
                this.focus();
            return Clutter.EVENT_PROPAGATE;
        });

        this._scrollView = new St.ScrollView({
            style_class: 'desknote-scrollview desknote-editor-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            enable_mouse_scrolling: true,
            x_expand: true,
            y_expand: true,
            child: this._innerBox,
        });
    }

    get actor() {
        return this._scrollView;
    }

    get entry() {
        return this._entry;
    }

    getText() {
        return this._entry.clutter_text.get_text() ?? '';
    }

    setText(text) {
        const clamped = clampChars(text ?? '', this._maxChars);
        this._suppressSignal = true;
        this._entry.clutter_text.set_text(clamped.text);
        this._entry.clutter_text.set_cursor_position(-1);
        this._suppressSignal = false;
        return clamped;
    }

    setMaxChars(maxChars) {
        this._maxChars = Math.max(1, Math.floor(maxChars));
        this._entry.clutter_text.max_length = this._maxChars;

        const current = this.getText();
        if (countChars(current) > this._maxChars) {
            const clamped = this.setText(current);
            this._onTextChanged?.(clamped.text, this._maxChars, true);
        }
    }

    setTheme(theme) {
        if (!theme)
            return;

        this._entry.set_style([
            `font-size: ${theme.fontSize}px;`,
            `color: ${theme.textColor};`,
            `caret-color: ${theme.accentColor};`,
            `selected-color: ${theme.checkboxCheckedFg};`,
            `selection-background-color: ${theme.checkboxCheckedBg};`,
        ].join(' '));
    }

    focus() {
        this._entry.grab_key_focus();
    }

    destroy() {
        const ct = this._entry.clutter_text;
        if (this._textChangedId) {
            ct.disconnect(this._textChangedId);
            this._textChangedId = 0;
        }
        if (this._keyPressId) {
            ct.disconnect(this._keyPressId);
            this._keyPressId = 0;
        }
        if (this._wrapperPressId) {
            this._innerBox.disconnect(this._wrapperPressId);
            this._wrapperPressId = 0;
        }
        this._onTextChanged = null;
        this._onRequestExit = null;
        this._scrollView.destroy();
    }
}
