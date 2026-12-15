import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {parseMarkdown, renderInlineToPango} from '../core/markdownParser.js';

/**
 * Safely apply Pango markup to a Clutter.Text, falling back to plain text if
 * markup parsing fails for any unexpected input.
 * @param {St.Label} label
 * @param {string} markup
 * @param {string} fallbackText
 */
function setSafeMarkup(label, markup, fallbackText) {
    const clutterText = label.clutter_text;
    clutterText.line_wrap = true;
    clutterText.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    clutterText.ellipsize = Pango.EllipsizeMode.NONE;

    try {
        Pango.parse_markup(markup, -1, '\0');
        clutterText.set_markup(markup);
    } catch (_err) {
        clutterText.set_text(fallbackText);
    }
}

/**
 * Read-only lightweight Markdown & clickable Todo renderer.
 */
export class MarkdownRenderer {
    /**
     * @param {{ onToggleTodo: (lineIndex: number) => void }} options
     */
    constructor({onToggleTodo}) {
        this._onToggleTodo = onToggleTodo;
        this._content = '';
        this._theme = null;

        this._box = new St.BoxLayout({
            style_class: 'desknote-md-content',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: false,
        });

        this._scrollView = new St.ScrollView({
            style_class: 'desknote-scrollview',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            enable_mouse_scrolling: true,
            x_expand: true,
            y_expand: true,
            child: this._box,
        });
    }

    get actor() {
        return this._scrollView;
    }

    /**
     * Update theme tokens and re-render current content.
     * @param {object} theme
     */
    setTheme(theme) {
        this._theme = theme;
        this.render(this._content);
    }

    /**
     * Render Markdown text into St actors, preserving scroll position when
     * updating in place (e.g. toggling a todo checkbox).
     * @param {string} content
     */
    render(content) {
        this._content = content ?? '';
        const vadj = this._scrollView.vadjustment;
        const prevScroll = vadj ? vadj.value : 0;

        this._box.destroy_all_children();

        if (!this._theme)
            return;

        const theme = this._theme;
        const blocks = parseMarkdown(this._content);
        const hasVisibleContent = blocks.some(b => b.type !== 'blank');

        if (!hasVisibleContent) {
            const emptyLabel = new St.Label({
                style_class: 'desknote-empty-hint',
                text: '暂无内容\n按快捷键或悬停点击编辑按钮开始记录',
                x_expand: true,
                style: `color: ${theme.mutedTextColor}; font-size: ${Math.max(11, theme.fontSize - 1)}px;`,
            });
            emptyLabel.clutter_text.line_wrap = true;
            emptyLabel.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
            emptyLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            this._box.add_child(emptyLabel);
            return;
        }

        const inlineOpts = {
            codeBg: theme.codeBgHex,
            codeBgAlpha: theme.codeBgAlpha,
            codeFg: theme.codeFgHex,
        };

        for (const block of blocks) {
            const child = this._buildBlockActor(block, theme, inlineOpts);
            if (child)
                this._box.add_child(child);
        }

        if (vadj && prevScroll > 0) {
            const maxVal = Math.max(0, vadj.upper - vadj.page_size);
            vadj.value = Math.min(prevScroll, maxVal);
        }
    }

    _buildBlockActor(block, theme, inlineOpts) {
        switch (block.type) {
        case 'blank':
            return new St.Widget({
                style_class: 'desknote-md-spacer',
                style: `height: ${Math.max(6, Math.round(theme.fontSize * 0.45))}px;`,
            });

        case 'hr':
            return new St.Widget({
                style_class: 'desknote-md-hr',
                x_expand: true,
                style: `background-color: ${theme.hrColor}; height: 1px; margin: 6px 0;`,
            });

        case 'heading': {
            const scale = block.level === 1 ? 1.38 : (block.level === 2 ? 1.2 : 1.08);
            const sizePx = Math.round(theme.fontSize * scale);
            const topMargin = block.level === 1 ? 4 : 3;
            const label = new St.Label({
                style_class: `desknote-md-h${block.level}`,
                x_expand: true,
                style: `font-size: ${sizePx}px; font-weight: 700; color: ${theme.textColor}; margin-top: ${topMargin}px; margin-bottom: 2px;`,
            });
            const markup = renderInlineToPango(block.text, inlineOpts);
            setSafeMarkup(label, markup, block.text);
            return label;
        }

        case 'todo': {
            const row = new St.BoxLayout({
                style_class: 'desknote-md-todo-row',
                orientation: Clutter.Orientation.HORIZONTAL,
                x_expand: true,
                style: `margin-left: ${block.indent * 14}px; spacing: 8px; padding: 2px 0;`,
            });

            const boxSize = Math.max(15, Math.round(theme.fontSize * 1.08));
            const checkMark = new St.Label({
                text: block.checked ? '✓' : '',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                style: `font-size: ${Math.max(10, Math.round(boxSize * 0.72))}px; font-weight: 700; color: ${theme.checkboxCheckedFg};`,
            });

            const checkboxBtn = new St.Button({
                style_class: block.checked
                    ? 'desknote-checkbox desknote-checkbox-checked'
                    : 'desknote-checkbox',
                reactive: true,
                can_focus: false,
                cursor_type: Clutter.CursorType.POINTER,
                y_align: Clutter.ActorAlign.START,
                child: checkMark,
                style: block.checked
                    ? `width: ${boxSize}px; height: ${boxSize}px; border-radius: 4px; background-color: ${theme.checkboxCheckedBg}; border: 1.5px solid ${theme.checkboxCheckedBg}; margin-top: 2px;`
                    : `width: ${boxSize}px; height: ${boxSize}px; border-radius: 4px; background-color: transparent; border: 1.5px solid ${theme.checkboxBorder}; margin-top: 2px;`,
            });

            checkboxBtn.connect('clicked', () => {
                this._onToggleTodo?.(block.lineIndex);
            });

            const label = new St.Label({
                style_class: block.checked
                    ? 'desknote-md-todo-text desknote-md-todo-done'
                    : 'desknote-md-todo-text',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
                style: block.checked
                    ? `font-size: ${theme.fontSize}px; color: ${theme.mutedTextColor};`
                    : `font-size: ${theme.fontSize}px; color: ${theme.textColor};`,
            });

            const innerMarkup = renderInlineToPango(block.text, inlineOpts);
            const finalMarkup = block.checked ? `<s>${innerMarkup}</s>` : innerMarkup;
            setSafeMarkup(label, finalMarkup, block.text);

            row.add_child(checkboxBtn);
            row.add_child(label);
            return row;
        }

        case 'bullet': {
            const row = new St.BoxLayout({
                style_class: 'desknote-md-list-row',
                orientation: Clutter.Orientation.HORIZONTAL,
                x_expand: true,
                style: `margin-left: ${block.indent * 14}px; spacing: 8px; padding: 1px 0;`,
            });

            const bullet = new St.Label({
                text: '•',
                y_align: Clutter.ActorAlign.START,
                style: `font-size: ${theme.fontSize}px; color: ${theme.accentColor}; font-weight: 700;`,
            });

            const label = new St.Label({
                x_expand: true,
                style: `font-size: ${theme.fontSize}px; color: ${theme.textColor};`,
            });
            setSafeMarkup(label, renderInlineToPango(block.text, inlineOpts), block.text);

            row.add_child(bullet);
            row.add_child(label);
            return row;
        }

        case 'ordered': {
            const row = new St.BoxLayout({
                style_class: 'desknote-md-list-row',
                orientation: Clutter.Orientation.HORIZONTAL,
                x_expand: true,
                style: `margin-left: ${block.indent * 14}px; spacing: 6px; padding: 1px 0;`,
            });

            const num = new St.Label({
                text: `${block.marker}.`,
                y_align: Clutter.ActorAlign.START,
                style: `font-size: ${theme.fontSize}px; color: ${theme.mutedTextColor}; font-weight: 600;`,
            });

            const label = new St.Label({
                x_expand: true,
                style: `font-size: ${theme.fontSize}px; color: ${theme.textColor};`,
            });
            setSafeMarkup(label, renderInlineToPango(block.text, inlineOpts), block.text);

            row.add_child(num);
            row.add_child(label);
            return row;
        }

        case 'quote': {
            const quoteBox = new St.BoxLayout({
                style_class: 'desknote-md-quote',
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
                style: `border-left: 3px solid ${theme.quoteBorderColor}; padding: 2px 0 2px 10px; margin: 2px 0;`,
            });

            const label = new St.Label({
                x_expand: true,
                style: `font-size: ${theme.fontSize}px; color: ${theme.quoteTextColor};`,
            });
            setSafeMarkup(label, renderInlineToPango(block.text, inlineOpts), block.text);
            quoteBox.add_child(label);
            return quoteBox;
        }

        case 'paragraph':
        default: {
            const label = new St.Label({
                style_class: 'desknote-md-paragraph',
                x_expand: true,
                style: `font-size: ${theme.fontSize}px; color: ${theme.textColor}; padding: 1px 0;`,
            });
            setSafeMarkup(label, renderInlineToPango(block.text, inlineOpts), block.text);
            return label;
        }
        }
    }

    destroy() {
        this._onToggleTodo = null;
        this._scrollView.destroy();
    }
}
