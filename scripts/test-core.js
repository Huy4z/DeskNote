// Automated test suite for DeskNote core modules (runs under gjs -m)
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';

import {
    clampChars,
    countChars,
    escapePangoMarkup,
    parseMarkdown,
    renderInlineToPango,
    toggleTodoLine,
} from '../extension/core/markdownParser.js';
import {
    buildContainerStyle,
    buildToolbarStyle,
    parseHexColor,
    resolveTheme,
} from '../extension/core/styleManager.js';
import {
    DEFAULT_NOTE_CONTENT,
    FileStore,
    resolveFilePath,
} from '../extension/core/fileStore.js';

let passed = 0;
let failed = 0;

function assert(cond, msg) {
    if (!cond)
        throw new Error(`Assertion failed: ${msg}`);
}

function assertEqual(actual, expected, msg) {
    if (actual !== expected) {
        throw new Error(
            `Assertion failed: ${msg}\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`
        );
    }
}

function test(name, fn) {
    try {
        fn();
        passed++;
        print(`  [PASS] ${name}`);
    } catch (err) {
        failed++;
        printerr(`  [FAIL] ${name}: ${err.message}`);
    }
}

print('=== DeskNote Core Test Suite ===');

// 1. Character counting & clamping (Unicode + Emoji + CJK)
test('countChars & clampChars handle ASCII, CJK, and 4-byte emoji', () => {
    const s = '你好📝🎉abc';
    assertEqual(countChars(s), 7, 'Unicode code point count');
    const c1 = clampChars(s, 4);
    assertEqual(c1.text, '你好📝🎉', 'Clamp without splitting surrogate pairs');
    assertEqual(c1.truncated, true, 'truncated flag');
    assertEqual(c1.totalChars, 7, 'totalChars reported');

    const c2 = clampChars(s, 10);
    assertEqual(c2.text, s, 'Unclamped text');
    assertEqual(c2.truncated, false, 'Not truncated');
});

// 2. Markdown block parsing
test('parseMarkdown parses headings, todos, lists, quotes, hr, blanks, paragraphs', () => {
    const sample = [
        '# 一级标题',
        '## 二级标题',
        '### 三级标题',
        '',
        '- [ ] 未完成任务',
        '  - [x] 子任务已完成',
        '* [X] 大写勾选',
        '- 无序列表项',
        '1. 有序列表项',
        '> 引用内容',
        '---',
        '普通段落文本',
    ].join('\n');

    const blocks = parseMarkdown(sample);
    assertEqual(blocks.length, 12, 'block count');
    assertEqual(blocks[0].type, 'heading', 'h1 type');
    assertEqual(blocks[0].level, 1, 'h1 level');
    assertEqual(blocks[1].level, 2, 'h2 level');
    assertEqual(blocks[2].level, 3, 'h3 level');
    assertEqual(blocks[3].type, 'blank', 'blank line');

    assertEqual(blocks[4].type, 'todo', 'todo 1 type');
    assertEqual(blocks[4].checked, false, 'todo 1 unchecked');
    assertEqual(blocks[4].lineIndex, 4, 'todo 1 lineIndex');

    assertEqual(blocks[5].type, 'todo', 'todo 2 type');
    assertEqual(blocks[5].checked, true, 'todo 2 checked');
    assertEqual(blocks[5].indent, 1, 'todo 2 indent');

    assertEqual(blocks[6].type, 'todo', 'todo 3 uppercase X');
    assertEqual(blocks[6].checked, true, 'todo 3 checked');

    assertEqual(blocks[7].type, 'bullet', 'bullet type');
    assertEqual(blocks[8].type, 'ordered', 'ordered type');
    assertEqual(blocks[8].marker, '1', 'ordered marker');
    assertEqual(blocks[9].type, 'quote', 'quote type');
    assertEqual(blocks[10].type, 'hr', 'hr type');
    assertEqual(blocks[11].type, 'paragraph', 'paragraph type');
});

// 3. Todo line toggling
test('toggleTodoLine toggles checkbox cleanly and preserves CRLF/indent', () => {
    const src = '标题\r\n  - [ ] 买咖啡\r\n- [x] 发邮件';
    const r1 = toggleTodoLine(src, 1);
    assertEqual(r1.changed, true, 'line 1 changed');
    assertEqual(r1.checked, true, 'line 1 now checked');
    assertEqual(r1.content, '标题\r\n  - [x] 买咖啡\r\n- [x] 发邮件', 'CRLF & indent preserved');

    const r2 = toggleTodoLine(r1.content, 2);
    assertEqual(r2.changed, true, 'line 2 changed');
    assertEqual(r2.checked, false, 'line 2 unchecked');
    assertEqual(r2.content, '标题\r\n  - [x] 买咖啡\r\n- [ ] 发邮件', 'line 2 toggled off');

    const r3 = toggleTodoLine(src, 0);
    assertEqual(r3.changed, false, 'non-todo line unchanged');
});

// 4. Inline Pango markup escaping & real Pango.parse_markup validation
test('renderInlineToPango escapes XML and produces valid Pango Markup', () => {
    const cases = [
        '普通文本 with <tag> & "quotes"',
        '**粗体**、*斜体*、~~删除线~~ 与 `**字面量代码** <x & y>`',
        '算式 3 * 4 * 5 不应误识别为斜体',
        '混合 `a < b` 和 **重要 & 紧急**',
        '只有单个星号 * 或反引号 ` 不应报错',
    ];

    for (const c of cases) {
        const markup = renderInlineToPango(c, {
            codeBg: '#ffffff',
            codeBgAlpha: '14%',
            codeFg: '#e2e8f0',
        });
        // Real libpango XML validation
        const [ok] = Pango.parse_markup(markup, -1, '\0');
        assert(ok, `Pango.parse_markup succeeded for: ${c} -> ${markup}`);
    }

    const mathOut = renderInlineToPango('3 * 4 * 5');
    assert(!mathOut.includes('<i>'), 'math expression not italicized');

    const codeOut = renderInlineToPango('`**literal**`');
    assert(!codeOut.includes('<b>'), 'markdown inside inline code stays literal');
    assert(codeOut.includes('<tt>'), 'inline code wrapped in <tt>');

    assertEqual(escapePangoMarkup('a < b & c > d'), 'a &lt; b &amp; c &gt; d', 'escapePangoMarkup');
});

// 5. StyleManager & GSettings schema validation
test('styleManager resolves dark/light/custom themes from compiled GSettings schema', () => {
    const schemaDir = GLib.build_filenamev([GLib.get_current_dir(), 'extension', 'schemas']);
    const source = Gio.SettingsSchemaSource.new_from_directory(schemaDir, null, false);
    const schema = source.lookup('org.gnome.shell.extensions.desknote', false);
    assert(schema !== null, 'compiled gschema found');

    const backend = Gio.memory_settings_backend_new();
    const settings = Gio.Settings.new_full(schema, backend, null);

    const darkTheme = resolveTheme(settings);
    assertEqual(darkTheme.mode, 'dark', 'default dark theme');
    assertEqual(darkTheme.fontSize, 14, 'default font size');
    assertEqual(darkTheme.toolbarHeight, 32, 'default fixed toolbar height');
    assert(buildContainerStyle(darkTheme, false).includes('rgba(24, 24, 28, 0.720)'), 'dark container style');
    assert(buildToolbarStyle(darkTheme).includes('height: 32px;'), 'toolbar style locks height');
    assert(buildToolbarStyle(darkTheme).includes('border-radius: 11px 11px 0 0;'), 'toolbar style flush header radius');

    settings.set_int('toolbar-height', 44);
    assertEqual(resolveTheme(settings).toolbarHeight, 44, 'custom toolbar height');

    settings.set_string('theme-mode', 'light');
    settings.set_double('background-opacity', 0.85);
    const lightTheme = resolveTheme(settings);
    assertEqual(lightTheme.isLightBg, true, 'light theme luminance');
    assert(buildContainerStyle(lightTheme, true).includes('rgba(247, 247, 250, 0.850)'), 'light editing style');

    settings.set_string('theme-mode', 'custom');
    settings.set_string('custom-bg-color', '#102030');
    settings.set_string('custom-text-color', '#abcdef');
    const customTheme = resolveTheme(settings);
    assertEqual(customTheme.textColor, '#abcdef', 'custom text color');
    assert(customTheme.bgRgba.startsWith('rgba(16, 32, 48,'), 'custom bg rgb');

    const fallbackRgb = parseHexColor('not-a-color', {r: 1, g: 2, b: 3});
    assertEqual(fallbackRgb.r, 1, 'malformed hex fallback');
});

// 6. FileStore bootstrap, sync/async save, path switch, and real FileMonitor refresh
test('FileStore handles bootstrap, sync/async save, external FileMonitor refresh, and self-write suppression', () => {
    const tmpDir = GLib.dir_make_tmp('desknote-test-XXXXXX');
    const notePath = GLib.build_filenamev([tmpDir, 'nested', 'note.md']);
    const secondPath = GLib.build_filenamev([tmpDir, 'other.md']);
    let store = null;

    try {
        assert(resolveFilePath('').endsWith('/desknote/note.md'), 'default path resolution');
        assert(resolveFilePath('~/foo.md').endsWith('/foo.md'), 'tilde expansion');

        const externalEvents = [];
        const saveStates = [];
        store = new FileStore({
            rawPath: notePath,
            onExternalChange: content => externalEvents.push(content),
            onSaveStateChange: state => saveStates.push(state),
        });

        assertEqual(store.lastKnownContent, DEFAULT_NOTE_CONTENT, 'initial bootstrap content');

        // Self-write via flushSync should NOT fire external change
        store.flushSync('# Updated\n- [ ] Task 1');
        assertEqual(store.readSync(), '# Updated\n- [ ] Task 1', 'flushSync wrote file');

        // Debounced async save + external atomic overwrite test inside a GLib.MainLoop
        const loop = GLib.MainLoop.new(null, false);
        let stage = 0;

        store.scheduleSave('# Async Saved', 60);

        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 420, () => {
            if (stage === 0) {
                stage = 1;
                assertEqual(store.readSync(), '# Async Saved', 'debounced async save persisted');
                assertEqual(externalEvents.length, 0, 'self-writes suppressed from external callback');

                // Simulate external editor atomic save (temp file + replace_contents)
                const extFile = Gio.File.new_for_path(notePath);
                const bytes = new TextEncoder().encode('# External Edit\n- [x] Done externally');
                extFile.replace_contents(bytes, null, false, Gio.FileCreateFlags.NONE, null);
                return GLib.SOURCE_CONTINUE;
            }

            loop.quit();
            return GLib.SOURCE_REMOVE;
        });

        loop.run();

        assertEqual(externalEvents.length, 1, 'external modification triggered single refresh');
        assertEqual(externalEvents[0], '# External Edit\n- [x] Done externally', 'external content received');

        // Switch to an existing second file without overwriting it
        const f2 = Gio.File.new_for_path(secondPath);
        f2.replace_contents(
            new TextEncoder().encode('Existing second file'),
            null,
            false,
            Gio.FileCreateFlags.NONE,
            null
        );
        const loaded2 = store.setPath(secondPath);
        assertEqual(loaded2, 'Existing second file', 'setPath loads existing file without overwrite');

        store.destroy();
        store = null;
    } finally {
        store?.destroy();
        // Clean up temp test files
        for (const p of [
            notePath,
            GLib.build_filenamev([tmpDir, 'nested']),
            secondPath,
            tmpDir,
        ]) {
            try {
                Gio.File.new_for_path(p).delete(null);
            } catch (_e) {
                // ignore
            }
        }
    }
});

print(`\nResult: ${passed} passed, ${failed} failed`);
if (failed > 0)
    imports.system?.exit?.(1) ?? GLib.exit?.(1);
