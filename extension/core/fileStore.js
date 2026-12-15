import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const DEFAULT_NOTE_CONTENT = `# DeskNote

欢迎使用桌面笔记，这里支持轻量 Markdown 与待办勾选：

- [ ] 按 **Super + Alt + N** 切换编辑 / 只读模式
- [ ] 点击左侧方框可直接勾选待办
- [x] 鼠标悬停顶部可拖拽移动，右下角可调整大小

> 提示：悬停右上角打开设置，可调整透明度、字号、深浅色与本地文件路径。
`;

const SAVE_DEBOUNCE_MS = 600;
const RELOAD_DEBOUNCE_MS = 180;

/**
 * Resolve configured file path (supports empty default and leading ~/ expansion).
 * @param {string} rawPath
 * @returns {string}
 */
export function resolveFilePath(rawPath) {
    const trimmed = (rawPath ?? '').trim();
    if (!trimmed) {
        return GLib.build_filenamev([
            GLib.get_user_data_dir(),
            'desknote',
            'note.md',
        ]);
    }

    if (trimmed === '~')
        return GLib.get_home_dir();

    if (trimmed.startsWith('~/'))
        return GLib.build_filenamev([GLib.get_home_dir(), trimmed.slice(2)]);

    return trimmed;
}

export class FileStore {
    /**
     * @param {{ rawPath: string, onExternalChange?: (content: string) => void, onSaveStateChange?: (state: string) => void }} options
     */
    constructor({rawPath, onExternalChange, onSaveStateChange}) {
        this._onExternalChange = onExternalChange ?? null;
        this._onSaveStateChange = onSaveStateChange ?? null;

        this._encoder = new TextEncoder();
        this._decoder = new TextDecoder('utf-8', {fatal: false});

        this._path = '';
        this._file = null;
        this._monitor = null;
        this._monitorSignalId = 0;

        this._saveTimeoutId = 0;
        this._reloadTimeoutId = 0;
        this._pendingText = null;
        this._lastKnownContent = '';
        this._destroyed = false;

        this.setPath(rawPath, {bootstrapDefault: true});
    }

    get path() {
        return this._path;
    }

    get lastKnownContent() {
        return this._lastKnownContent;
    }

    /**
     * Switch to a new file path, flushing any pending writes to the old file first.
     * @param {string} rawPath
     * @param {{ bootstrapDefault?: boolean }} [options]
     * @returns {string} Loaded content of the new file
     */
    setPath(rawPath, options = {}) {
        if (this._file && this._pendingText !== null)
            this.flushSync();

        this._stopMonitor();
        this._clearReloadTimeout();

        const resolved = resolveFilePath(rawPath);
        const isDefaultPath = !(rawPath ?? '').trim();
        this._path = resolved;
        this._file = Gio.File.new_for_path(resolved);

        this._ensureParentDir();

        if (!this._file.query_exists(null)) {
            const initial = (options.bootstrapDefault || isDefaultPath)
                ? DEFAULT_NOTE_CONTENT
                : '';
            this._writeSyncInternal(initial);
        }

        const content = this.readSync();
        this._lastKnownContent = content;
        this._startMonitor();
        return content;
    }

    _ensureParentDir() {
        const parent = this._file?.get_parent();
        if (!parent)
            return;
        try {
            if (!parent.query_exists(null))
                parent.make_directory_with_parents(null);
        } catch (err) {
            if (!err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
                console.error(`[DeskNote] Failed to create parent dir: ${err.message}`);
        }
    }

    /**
     * Read current file contents synchronously.
     * @returns {string}
     */
    readSync() {
        if (!this._file)
            return '';
        try {
            const [ok, bytes] = this._file.load_contents(null);
            if (!ok)
                return '';
            return this._decoder.decode(bytes);
        } catch (err) {
            if (!err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                console.error(`[DeskNote] Failed to read note file: ${err.message}`);
            return '';
        }
    }

    /**
     * Schedule a debounced atomic save.
     * @param {string} text
     * @param {number} [delayMs]
     */
    scheduleSave(text, delayMs = SAVE_DEBOUNCE_MS) {
        if (this._destroyed || !this._file)
            return;

        this._pendingText = text;
        this._emitSaveState('pending');
        this._clearSaveTimeout();

        this._saveTimeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            delayMs,
            () => {
                this._saveTimeoutId = 0;
                const toWrite = this._pendingText;
                this._pendingText = null;
                if (toWrite !== null)
                    this._writeAsyncInternal(toWrite);
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    /**
     * Immediately save text synchronously (used on mode exit, todo toggle, disable).
     * @param {string} [text]
     */
    flushSync(text = undefined) {
        this._clearSaveTimeout();
        const toWrite = text !== undefined ? text : this._pendingText;
        this._pendingText = null;

        if (toWrite === null || toWrite === undefined || !this._file)
            return;

        this._writeSyncInternal(toWrite);
    }

    _writeSyncInternal(text) {
        try {
            this._ensureParentDir();
            this._lastKnownContent = text;
            const bytes = this._encoder.encode(text);
            this._file.replace_contents(
                bytes,
                null,
                false,
                Gio.FileCreateFlags.NONE,
                null
            );
            this._emitSaveState('saved');
        } catch (err) {
            console.error(`[DeskNote] Sync save failed: ${err.message}`);
            this._emitSaveState('error');
        }
    }

    _writeAsyncInternal(text) {
        if (this._destroyed || !this._file)
            return;

        try {
            this._ensureParentDir();
            this._lastKnownContent = text;
            const bytes = GLib.Bytes.new(this._encoder.encode(text));
            this._file.replace_contents_bytes_async(
                bytes,
                null,
                false,
                Gio.FileCreateFlags.NONE,
                null,
                (file, res) => {
                    try {
                        file.replace_contents_finish(res);
                        if (!this._destroyed)
                            this._emitSaveState('saved');
                    } catch (err) {
                        console.error(`[DeskNote] Async save failed: ${err.message}`);
                        if (!this._destroyed)
                            this._emitSaveState('error');
                    }
                }
            );
        } catch (err) {
            console.error(`[DeskNote] Failed to start async save: ${err.message}`);
            this._emitSaveState('error');
        }
    }

    _startMonitor() {
        if (!this._file)
            return;
        try {
            this._monitor = this._file.monitor_file(
                Gio.FileMonitorFlags.WATCH_MOVES,
                null
            );
            this._monitorSignalId = this._monitor.connect(
                'changed',
                (_monitor, _file, _otherFile, eventType) => {
                    if (
                        eventType === Gio.FileMonitorEvent.CHANGES_DONE_HINT ||
                        eventType === Gio.FileMonitorEvent.CHANGED ||
                        eventType === Gio.FileMonitorEvent.CREATED ||
                        eventType === Gio.FileMonitorEvent.RENAMED ||
                        eventType === Gio.FileMonitorEvent.MOVED_IN
                    ) {
                        this._scheduleExternalReload();
                    }
                }
            );
        } catch (err) {
            console.error(`[DeskNote] Failed to start FileMonitor: ${err.message}`);
        }
    }

    _stopMonitor() {
        if (this._monitor) {
            if (this._monitorSignalId) {
                this._monitor.disconnect(this._monitorSignalId);
                this._monitorSignalId = 0;
            }
            this._monitor.cancel();
            this._monitor = null;
        }
    }

    _scheduleExternalReload() {
        if (this._destroyed)
            return;

        this._clearReloadTimeout();
        this._reloadTimeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            RELOAD_DEBOUNCE_MS,
            () => {
                this._reloadTimeoutId = 0;
                if (this._destroyed || !this._file)
                    return GLib.SOURCE_REMOVE;

                if (!this._file.query_exists(null))
                    return GLib.SOURCE_REMOVE;

                const diskContent = this.readSync();
                // Self-write suppression: skip if identical to last known content
                if (diskContent === this._lastKnownContent)
                    return GLib.SOURCE_REMOVE;

                this._lastKnownContent = diskContent;
                if (this._onExternalChange)
                    this._onExternalChange(diskContent);

                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _clearSaveTimeout() {
        if (this._saveTimeoutId) {
            GLib.source_remove(this._saveTimeoutId);
            this._saveTimeoutId = 0;
        }
    }

    _clearReloadTimeout() {
        if (this._reloadTimeoutId) {
            GLib.source_remove(this._reloadTimeoutId);
            this._reloadTimeoutId = 0;
        }
    }

    _emitSaveState(state) {
        if (this._onSaveStateChange)
            this._onSaveStateChange(state);
    }

    destroy() {
        if (this._destroyed)
            return;
        this.flushSync();
        this._destroyed = true;
        this._clearSaveTimeout();
        this._clearReloadTimeout();
        this._stopMonitor();
        this._onExternalChange = null;
        this._onSaveStateChange = null;
        this._file = null;
    }
}
