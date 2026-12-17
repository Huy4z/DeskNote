// Appearance computation and background-style strategy layer.
// v1 implements 'solid' (semi-transparent RGBA + border + radius).
// Additional styles (e.g., blur, gradient, paper) can be plugged into
// BACKGROUND_STYLE_STRATEGIES without changing widget or storage logic.

export const THEME_PRESETS = {
    dark: {
        bgHex: '#18181c',
        textHex: '#f0f0f5',
    },
    light: {
        bgHex: '#f7f7fa',
        textHex: '#1c1d22',
    },
};

/**
 * Parse a hex color string (#rgb or #rrggbb) into { r, g, b }.
 * Falls back cleanly if input is malformed.
 * @param {string} hex
 * @param {{ r: number, g: number, b: number }} fallback
 * @returns {{ r: number, g: number, b: number }}
 */
export function parseHexColor(hex, fallback = {r: 24, g: 24, b: 28}) {
    if (typeof hex !== 'string')
        return fallback;

    const clean = hex.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{3}$/.test(clean)) {
        return {
            r: parseInt(clean[0] + clean[0], 16),
            g: parseInt(clean[1] + clean[1], 16),
            b: parseInt(clean[2] + clean[2], 16),
        };
    }

    if (/^[0-9a-fA-F]{6}$/.test(clean)) {
        return {
            r: parseInt(clean.slice(0, 2), 16),
            g: parseInt(clean.slice(2, 4), 16),
            b: parseInt(clean.slice(4, 6), 16),
        };
    }

    return fallback;
}

/**
 * Relative perceived luminance (0..1) to choose harmonious borders/accents.
 * @param {{ r: number, g: number, b: number }} rgb
 * @returns {number}
 */
function getLuminance({r, g, b}) {
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

function rgba(rgb, alpha) {
    const a = Math.max(0, Math.min(1, alpha));
    return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${a.toFixed(3)})`;
}

function rgbToHex({r, g, b}) {
    const toHex = n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * Resolve complete visual tokens from Gio.Settings.
 * @param {import('gi://Gio').default.Settings} settings
 */
export function resolveTheme(settings) {
    const mode = settings.get_string('theme-mode') || 'dark';
    const opacity = Math.max(0, Math.min(1, settings.get_double('background-opacity')));
    const fontSize = Math.max(10, Math.min(28, settings.get_int('font-size')));
    const borderRadius = Math.max(0, Math.min(24, settings.get_int('border-radius')));
    const toolbarHeight = Math.max(24, Math.min(64, settings.get_int('toolbar-height')));
    const backgroundStyle = settings.get_string('background-style') || 'solid';

    let bgHex;
    let textHex;
    if (mode === 'light') {
        bgHex = THEME_PRESETS.light.bgHex;
        textHex = THEME_PRESETS.light.textHex;
    } else if (mode === 'custom') {
        bgHex = settings.get_string('custom-bg-color') || THEME_PRESETS.dark.bgHex;
        textHex = settings.get_string('custom-text-color') || THEME_PRESETS.dark.textHex;
    } else {
        bgHex = THEME_PRESETS.dark.bgHex;
        textHex = THEME_PRESETS.dark.textHex;
    }

    const bgRgb = parseHexColor(bgHex, {r: 24, g: 24, b: 28});
    const textRgb = parseHexColor(textHex, {r: 240, g: 240, b: 245});
    const isLightBg = getLuminance(bgRgb) > 0.55;

    const borderAlpha = opacity < 0.08 ? 0.14 : (isLightBg ? 0.16 : 0.14);
    const borderRgb = isLightBg ? {r: 20, g: 24, b: 34} : {r: 255, g: 255, b: 255};
    const toolbarAlpha = Math.min(0.95, Math.max(0.28, opacity + 0.12));

    return {
        mode,
        isLightBg,
        opacity,
        fontSize,
        borderRadius,
        toolbarHeight,
        backgroundStyle,
        bgRgb,
        textRgb,
        bgRgba: rgba(bgRgb, opacity),
        toolbarBgRgba: rgba(bgRgb, toolbarAlpha),
        borderRgba: rgba(borderRgb, borderAlpha),
        editingBorderRgba: isLightBg ? 'rgba(37, 99, 235, 0.80)' : 'rgba(116, 178, 255, 0.82)',
        textColor: rgbToHex(textRgb),
        mutedTextColor: rgba(textRgb, 0.56),
        quoteTextColor: rgba(textRgb, 0.78),
        quoteBorderColor: isLightBg ? 'rgba(37, 99, 235, 0.45)' : 'rgba(130, 180, 255, 0.52)',
        accentColor: isLightBg ? '#2563eb' : '#74b2ff',
        accentSoftBg: isLightBg ? 'rgba(37, 99, 235, 0.14)' : 'rgba(116, 178, 255, 0.20)',
        hrColor: rgba(textRgb, 0.18),
        checkboxBorder: rgba(textRgb, 0.48),
        checkboxCheckedBg: isLightBg ? '#2563eb' : '#5e9eff',
        checkboxCheckedFg: '#ffffff',
        codeBgHex: isLightBg ? '#000000' : '#ffffff',
        codeBgAlpha: isLightBg ? '8%' : '14%',
        codeFgHex: isLightBg ? '#1e293b' : '#e2e8f0',
        warnBg: isLightBg ? 'rgba(217, 119, 6, 0.16)' : 'rgba(245, 158, 11, 0.22)',
        warnFg: isLightBg ? '#92400e' : '#fcd34d',
        buttonHoverBg: rgba(borderRgb, isLightBg ? 0.09 : 0.12),
    };
}

/**
 * Style strategy map for container backgrounds.
 * Future styles (blur, gradient, paper) can register here cleanly.
 */
export const BACKGROUND_STYLE_STRATEGIES = {
    solid(theme, isEditing) {
        const borderColor = isEditing ? theme.editingBorderRgba : theme.borderRgba;
        const borderWidth = isEditing ? '1.5px' : '1px';
        const shadow = theme.opacity > 0.08
            ? 'box-shadow: 0 8px 24px rgba(0, 0, 0, 0.24);'
            : 'box-shadow: none;';

        return [
            `background-color: ${theme.bgRgba};`,
            `border: ${borderWidth} solid ${borderColor};`,
            `border-radius: ${theme.borderRadius}px;`,
            `color: ${theme.textColor};`,
            `font-size: ${theme.fontSize}px;`,
            shadow,
        ].join(' ');
    },
};

export function buildContainerStyle(theme, isEditing = false) {
    const strategy = BACKGROUND_STYLE_STRATEGIES[theme.backgroundStyle]
        ?? BACKGROUND_STYLE_STRATEGIES.solid;
    return strategy(theme, isEditing);
}

export function buildToolbarStyle(theme) {
    const r = Math.max(0, theme.borderRadius - 1);
    const h = theme.toolbarHeight;
    return [
        `height: ${h}px;`,
        `min-height: ${h}px;`,
        `max-height: ${h}px;`,
        `background-color: ${theme.toolbarBgRgba};`,
        `border-bottom: 1px solid ${theme.borderRgba};`,
        `border-radius: ${r}px ${r}px 0 0;`,
        `color: ${theme.mutedTextColor};`,
    ].join(' ');
}
