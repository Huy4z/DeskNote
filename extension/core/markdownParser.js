// Pure-function lightweight Markdown parser, inline Pango markup renderer,
// and Unicode-safe character limit utilities. Zero GNOME Shell runtime deps.

const HEADING_RE = /^(#{1,3})\s+(.*)$/;
const TODO_RE = /^(\s*)[-*]\s+\[([ xX])\](?:\s+(.*))?$/;
const BULLET_RE = /^(\s*)[-*]\s+(.*)$/;
const ORDERED_RE = /^(\s*)(\d+)\.\s+(.*)$/;
const QUOTE_RE = /^>\s?(.*)$/;
const HR_RE = /^\s*(?:---+|\*\*\*+)\s*$/;
const TODO_TOGGLE_RE = /^(\s*[-*]\s+\[)([ xX])(\](?:\s.*)?)$/;

/**
 * Count Unicode code points accurately without allocating a full array.
 * @param {string} text
 * @returns {number}
 */
export function countChars(text) {
    if (!text)
        return 0;
    let count = 0;
    for (const _ch of text)
        count++;
    return count;
}

/**
 * Truncate text to at most maxChars Unicode code points without splitting
 * surrogate pairs.
 * @param {string} text
 * @param {number} maxChars
 * @returns {{ text: string, truncated: boolean, totalChars: number }}
 */
export function clampChars(text, maxChars) {
    if (!text)
        return {text: '', truncated: false, totalChars: 0};

    const limit = Math.max(0, Math.floor(maxChars));
    let count = 0;
    let cutIndex = text.length;
    let truncated = false;

    for (let i = 0; i < text.length;) {
        const cp = text.codePointAt(i);
        const step = cp > 0xffff ? 2 : 1;
        if (count === limit) {
            cutIndex = i;
            truncated = true;
        }
        count++;
        i += step;
    }

    return {
        text: truncated ? text.slice(0, cutIndex) : text,
        truncated,
        totalChars: count,
    };
}

/**
 * Escape XML/Pango Markup special characters.
 * @param {string} text
 * @returns {string}
 */
export function escapePangoMarkup(text) {
    if (!text)
        return '';
    return text
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;');
}

/**
 * Format non-code inline text segments into safe Pango Markup.
 * Supports **bold**, ~~strikethrough~~, and *italic*.
 * @param {string} segment
 * @returns {string}
 */
function formatInlineSegment(segment) {
    let out = escapePangoMarkup(segment);

    // Bold: **text**
    out = out.replace(/\*\*(?!\s)(.+?)(?<!\s)\*\*/g, '<b>$1</b>');
    // Strikethrough: ~~text~~
    out = out.replace(/~~(?!\s)(.+?)(?<!\s)~~/g, '<s>$1</s>');
    // Italic: *text* (avoid matching inside bold or bare operators like 2 * 3 * 4)
    out = out.replace(/(?<!\*)\*(?!\s|\*)([^*\n]+?)(?<!\s|\*)\*(?!\*)/g, '<i>$1</i>');

    return out;
}

/**
 * Render inline Markdown into Pango Markup.
 * Inline code spans (`code`) are extracted first so markdown tokens inside
 * code spans remain literal.
 * @param {string} text
 * @param {{ codeBg?: string, codeBgAlpha?: string, codeFg?: string }} [options]
 * @returns {string}
 */
export function renderInlineToPango(text, options = {}) {
    if (!text)
        return '';

    const codeBg = options.codeBg ?? '#ffffff';
    const codeBgAlpha = options.codeBgAlpha ?? '16%';
    const codeFg = options.codeFg ?? '';

    const codeRe = /`([^`\n]+)`/g;
    let result = '';
    let lastIndex = 0;
    let match;

    while ((match = codeRe.exec(text)) !== null) {
        if (match.index > lastIndex)
            result += formatInlineSegment(text.slice(lastIndex, match.index));

        const codeEscaped = escapePangoMarkup(match[1]);
        const fgAttr = codeFg ? ` fgcolor="${codeFg}"` : '';
        result += `<tt><span bgcolor="${codeBg}" bgalpha="${codeBgAlpha}"${fgAttr}> ${codeEscaped} </span></tt>`;
        lastIndex = codeRe.lastIndex;
    }

    if (lastIndex < text.length)
        result += formatInlineSegment(text.slice(lastIndex));

    return result;
}

/**
 * Parse raw Markdown/plain text into a lightweight line-oriented block list.
 * Each block preserves its source `lineIndex` so interactive todos can write
 * back cleanly to the exact source line.
 * @param {string} text
 * @returns {Array<object>}
 */
export function parseMarkdown(text) {
    if (!text)
        return [];

    const lines = text.split(/\r?\n/);
    const blocks = [];

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];

        if (line.trim().length === 0) {
            blocks.push({type: 'blank', lineIndex: i});
            continue;
        }

        if (HR_RE.test(line)) {
            blocks.push({type: 'hr', lineIndex: i});
            continue;
        }

        const headingMatch = HEADING_RE.exec(line);
        if (headingMatch) {
            blocks.push({
                type: 'heading',
                level: headingMatch[1].length,
                text: headingMatch[2],
                lineIndex: i,
            });
            continue;
        }

        const todoMatch = TODO_RE.exec(line);
        if (todoMatch) {
            blocks.push({
                type: 'todo',
                indent: Math.min(4, Math.floor(todoMatch[1].length / 2)),
                checked: todoMatch[2].toLowerCase() === 'x',
                text: todoMatch[3] ?? '',
                lineIndex: i,
            });
            continue;
        }

        const bulletMatch = BULLET_RE.exec(line);
        if (bulletMatch) {
            blocks.push({
                type: 'bullet',
                indent: Math.min(4, Math.floor(bulletMatch[1].length / 2)),
                text: bulletMatch[2],
                lineIndex: i,
            });
            continue;
        }

        const orderedMatch = ORDERED_RE.exec(line);
        if (orderedMatch) {
            blocks.push({
                type: 'ordered',
                indent: Math.min(4, Math.floor(orderedMatch[1].length / 2)),
                marker: orderedMatch[2],
                text: orderedMatch[3],
                lineIndex: i,
            });
            continue;
        }

        const quoteMatch = QUOTE_RE.exec(line);
        if (quoteMatch) {
            blocks.push({
                type: 'quote',
                text: quoteMatch[1],
                lineIndex: i,
            });
            continue;
        }

        blocks.push({
            type: 'paragraph',
            text: line,
            lineIndex: i,
        });
    }

    return blocks;
}

/**
 * Toggle `- [ ]` <-> `- [x]` on a specific source line while preserving
 * surrounding text and line ending style.
 * @param {string} text
 * @param {number} lineIndex
 * @returns {{ content: string, changed: boolean, checked: boolean }}
 */
export function toggleTodoLine(text, lineIndex) {
    if (typeof text !== 'string' || lineIndex < 0)
        return {content: text ?? '', changed: false, checked: false};

    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const lines = text.split(/\r?\n/);

    if (lineIndex >= lines.length)
        return {content: text, changed: false, checked: false};

    const match = TODO_TOGGLE_RE.exec(lines[lineIndex]);
    if (!match)
        return {content: text, changed: false, checked: false};

    const nextChecked = match[2].toLowerCase() !== 'x';
    const nextMark = nextChecked ? 'x' : ' ';
    lines[lineIndex] = `${match[1]}${nextMark}${match[3]}`;

    return {
        content: lines.join(eol),
        changed: true,
        checked: nextChecked,
    };
}
