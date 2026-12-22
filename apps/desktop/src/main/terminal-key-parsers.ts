import type {
  TerminalKeyAction,
  TerminalKeyBinding,
  TerminalKeyModifier,
} from '@n8n-werk/protocol/host-api/types';

import {
  comboSignature,
  normalizeKeyName,
  normalizeMods,
  normalizeTerminalKeyBindings,
  parseHexBytes,
  parseTerminalKeyCombo,
} from '../shared/terminal-keys';

function inferLabel(
  action: TerminalKeyAction,
  value: string,
): string | undefined {
  if (action === 'escape') {
    if (value === 'b') return 'Word left';
    if (value === 'f') return 'Word right';
    if (value === 'd') return 'Delete word forward';
  }

  if (action === 'hex') {
    const norm = value.toLowerCase().trim();
    if (norm === '0x01' || norm === '0x01 0x01') return 'Start of line';
    if (norm === '0x05') return 'End of line';
    if (norm === '0x15') return 'Delete to start of line';
    if (norm === '0x1b 0x7f' || norm === '0x17') return 'Delete word backward';
    if (norm === '0x0b') return 'Delete to end of line';
    if (norm === '0x0c') return 'Clear screen';
  }

  if (action === 'text') {
    if (value === '\\x1b\\r' || value === '\\u001b\\r' || value === '\x1b\r') {
      return 'Newline';
    }
  }

  return undefined;
}

/** Escape control characters for display/storage in `action: 'text'` bindings. */
function escapeForTextPayload(raw: string): string {
  let out = '';

  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);

    if (code === 0x1b) out += '\\x1b';
    else if (code === 0x0d) out += '\\r';
    else if (code === 0x0a) out += '\\n';
    else if (code === 0x09) out += '\\t';
    else if (code < 0x20 || code === 0x7f) {
      out += '\\x' + code.toString(16).padStart(2, '0');
    } else if (raw[i] === '\\') {
      out += '\\\\';
    } else {
      out += raw[i];
    }
  }

  return out;
}

// ---------------------------------------------------------------------------
// 1. iTerm2 (GlobalKeyMap + profile Keyboard Map)
// ---------------------------------------------------------------------------

export interface RawITermKeyEntry {
  Action?: unknown;
  Text?: unknown;
  Label?: unknown;
}

const ITERM_SPECIAL_KEYS: Record<number, string> = {
  0x09: 'Tab',
  0x19: 'Tab', // NSBackTabCharacter (Shift+Tab)
  0x0d: 'Enter',
  0x1b: 'Escape',
  0x20: ' ',
  0x7f: 'Backspace',
  0xf700: 'ArrowUp',
  0xf701: 'ArrowDown',
  0xf702: 'ArrowLeft',
  0xf703: 'ArrowRight',
  0xf704: 'F1',
  0xf705: 'F2',
  0xf706: 'F3',
  0xf707: 'F4',
  0xf708: 'F5',
  0xf709: 'F6',
  0xf70a: 'F7',
  0xf70b: 'F8',
  0xf70c: 'F9',
  0xf70d: 'F10',
  0xf70e: 'F11',
  0xf70f: 'F12',
  0xf728: 'Delete',
  0xf729: 'Home',
  0xf72b: 'End',
  0xf72c: 'PageUp',
  0xf72d: 'PageDown',
};

function parseITermKeyId(
  keyId: string,
): {key: string; mods: TerminalKeyModifier[]} | null {
  // Format: "0xf702-0x280000" or "0xf702-0x280000-0x7b-0x1"
  const parts = keyId.split('-');
  if (parts.length < 2) return null;

  const keyCode = Number.parseInt(parts[0] ?? '', 16);
  const modFlags = Number.parseInt(parts[1] ?? '', 16);
  if (!Number.isFinite(keyCode) || !Number.isFinite(modFlags)) return null;

  let key = ITERM_SPECIAL_KEYS[keyCode];

  if (!key && keyCode >= 0x21 && keyCode <= 0x7e) {
    key = String.fromCharCode(keyCode).toLowerCase();
  }

  if (!key) return null;

  const mods: TerminalKeyModifier[] = [];
  if (modFlags & 0x40000) mods.push('ctrl');
  if (modFlags & 0x80000) mods.push('alt');
  if (modFlags & 0x20000) mods.push('shift');
  if (modFlags & 0x100000) mods.push('meta');

  return {key, mods: normalizeMods(mods)};
}

function parseOneITermMap(
  map: Record<string, RawITermKeyEntry> | null | undefined,
  out: TerminalKeyBinding[],
): void {
  if (!map || typeof map !== 'object') return;

  for (const [keyId, entry] of Object.entries(map)) {
    if (!entry || typeof entry !== 'object') continue;
    const combo = parseITermKeyId(keyId);
    if (!combo) continue;

    const actionNum = typeof entry.Action === 'number' ? entry.Action : -1;
    let action: TerminalKeyAction | null = null;
    if (actionNum === 10) action = 'escape';
    else if (actionNum === 11) action = 'hex';
    else if (actionNum === 12) action = 'text';
    else if (actionNum === 13) action = 'ignore';

    if (!action) continue;

    const rawText = typeof entry.Text === 'string' ? entry.Text : '';
    let value = '';

    if (action === 'hex') {
      value = rawText
        .trim()
        .split(/[\s,]+/)
        .filter(Boolean)
        .join(' ');

      if (!parseHexBytes(value).ok) continue;
    } else if (action === 'escape') {
      value = rawText;
    } else if (action === 'text') {
      // iTerm2 Action 12 ("Send Text with vim Special Chars") already stores backslash escapes.
      value = rawText;
    }

    if (action !== 'ignore' && !value) continue;

    const rawLabel =
      typeof entry.Label === 'string' && entry.Label.trim()
        ? entry.Label.trim()
        : inferLabel(action, value);

    out.push({
      id: `iterm2-${keyId}`,
      key: combo.key,
      mods: combo.mods,
      action,
      value,
      label: rawLabel,
      origin: 'iTerm2',
    });
  }
}

/**
 * Parse iTerm2's `GlobalKeyMap` and profile `Keyboard Map` into normalized bindings.
 * Profile bindings are applied after global bindings so profile entries win on collision.
 */
export function parseITerm2KeyMap(
  profileMap?: Record<string, RawITermKeyEntry> | null,
  globalMap?: Record<string, RawITermKeyEntry> | null,
): TerminalKeyBinding[] {
  const out: TerminalKeyBinding[] = [];
  parseOneITermMap(globalMap, out);
  parseOneITermMap(profileMap, out);

  return normalizeTerminalKeyBindings(out);
}

// ---------------------------------------------------------------------------
// 2. Apple Terminal.app (keyMapBoundKeys)
// ---------------------------------------------------------------------------

/**
 * Parse Apple Terminal.app's `keyMapBoundKeys` dictionary.
 * Keys look like `"$F702"` (Shift+Left), `"~F702"` (Option+Left), `"@F703"` (Cmd+Right),
 * `"^007F"` (Ctrl+Backspace); values are the raw escape/text strings to send.
 */
export function parseAppleTerminalKeyMap(
  keyMap?: Record<string, unknown> | null,
): TerminalKeyBinding[] {
  if (!keyMap || typeof keyMap !== 'object') return [];

  const out: TerminalKeyBinding[] = [];

  for (const [rawKey, rawVal] of Object.entries(keyMap)) {
    if (typeof rawVal !== 'string' || !rawVal) continue;

    const mods: TerminalKeyModifier[] = [];
    let i = 0;

    while (i < rawKey.length) {
      const ch = rawKey[i];
      if (ch === '^') mods.push('ctrl');
      else if (ch === '~') mods.push('alt');
      else if (ch === '$') mods.push('shift');
      else if (ch === '@') mods.push('meta');
      else break;
      i++;
    }

    const codeHex = rawKey.slice(i);
    if (!/^[0-9a-f]{4}$/i.test(codeHex)) continue;
    const code = Number.parseInt(codeHex, 16);

    let key = ITERM_SPECIAL_KEYS[code];

    if (!key && code >= 0x21 && code <= 0x7e) {
      key = String.fromCharCode(code).toLowerCase();
    }

    if (!key) continue;

    const value = escapeForTextPayload(rawVal);
    out.push({
      id: `terminal-${rawKey}`,
      key,
      mods: normalizeMods(mods),
      action: 'text',
      value,
      label: inferLabel('text', value),
      origin: 'Terminal',
    });
  }

  return normalizeTerminalKeyBindings(out);
}

// ---------------------------------------------------------------------------
// 3. Ghostty (keybind = <trigger>=<action>)
// ---------------------------------------------------------------------------

export function parseGhosttyKeybinds(
  values: readonly string[],
): TerminalKeyBinding[] {
  const out: TerminalKeyBinding[] = [];

  for (let i = 0; i < values.length; i++) {
    const raw = values[i]?.trim();
    if (!raw) continue;

    if (raw === 'clear') {
      out.length = 0;
      continue;
    }

    // Handle "=" as the bound key (e.g. "cmd+==text:x" -> split at the second "=").
    let eq = raw.indexOf('=');
    if (eq > 0 && raw[eq + 1] === '=') eq += 1;
    if (eq < 1) continue;

    // Strip optional Ghostty prefixes like "global:", "unconsumed:", "all:"
    let trigger = raw.slice(0, eq).trim();

    while (/^(?:global|unconsumed|all|performable):/i.test(trigger)) {
      trigger = trigger.replace(/^(?:global|unconsumed|all|performable):/i, '');
    }

    // Skip key sequences (e.g. "ctrl+a>n") — single-stroke bindings only.
    if (trigger.includes('>')) continue;

    const actionSpec = raw.slice(eq + 1).trim();
    const combo = parseTerminalKeyCombo(trigger);
    if (!combo) continue;

    if (actionSpec === 'unbind') {
      const targetSig = comboSignature(combo);

      for (let j = out.length - 1; j >= 0; j--) {
        const item = out[j];
        if (item && comboSignature(item) === targetSig) out.splice(j, 1);
      }

      continue;
    }

    let action: TerminalKeyAction | null = null;
    let value = '';

    if (actionSpec === 'ignore') {
      action = 'ignore';
    } else if (actionSpec.startsWith('text:')) {
      action = 'text';
      value = actionSpec.slice(5);
    } else if (actionSpec.startsWith('esc:')) {
      action = 'escape';
      value = actionSpec.slice(4);
    } else if (actionSpec.startsWith('csi:')) {
      action = 'escape';
      value = '[' + actionSpec.slice(4);
    }

    if (!action || (action !== 'ignore' && !value)) continue;

    out.push({
      id: `ghostty-${i}-${combo.key}`,
      key: combo.key,
      mods: combo.mods,
      action,
      value,
      label: inferLabel(action, value),
      origin: 'Ghostty',
    });
  }

  return normalizeTerminalKeyBindings(out);
}

// ---------------------------------------------------------------------------
// 4. kitty (map <combo> send_text <mode> <payload> | no_op)
// ---------------------------------------------------------------------------

export function parseKittyKeybinds(text: string): TerminalKeyBinding[] {
  const out: TerminalKeyBinding[] = [];
  let idx = 0;

  for (const rawLine of text.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (!trimmed.startsWith('map ')) continue;

    const rest = trimmed.slice(4).trim();
    // Skip flags like "--mode ..."
    if (rest.startsWith('--')) continue;

    const parts = rest.split(/\s+/);
    const trigger = parts[0];
    const cmd = parts[1];
    if (!trigger || !cmd || trigger.includes('>')) continue;

    const combo = parseTerminalKeyCombo(trigger);
    if (!combo) continue;

    if (cmd === 'no_op') {
      out.push({
        id: `kitty-${idx++}`,
        key: combo.key,
        mods: combo.mods,
        action: 'ignore',
        value: '',
        origin: 'kitty',
      });

      continue;
    }

    if (cmd === 'send_text' && parts.length >= 4) {
      // Syntax: map <combo> send_text <mode:all|normal|application> <payload...>
      const modeIdx = rest.indexOf(cmd) + cmd.length;
      const afterCmd = rest.slice(modeIdx).trimStart();
      const spaceAfterMode = afterCmd.search(/\s/);
      if (spaceAfterMode < 1) continue;
      const payload = afterCmd.slice(spaceAfterMode).replace(/^\s+/, '');
      if (!payload) continue;

      out.push({
        id: `kitty-${idx++}`,
        key: combo.key,
        mods: combo.mods,
        action: 'text',
        value: payload,
        label: inferLabel('text', payload),
        origin: 'kitty',
      });
    }
  }

  return normalizeTerminalKeyBindings(out);
}

// ---------------------------------------------------------------------------
// 5. Alacritty ([[keyboard.bindings]])
// ---------------------------------------------------------------------------

function unquoteTomlString(raw: string): string {
  const trimmed = raw.trim();

  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }

  return trimmed;
}

function stripTomlInlineComment(raw: string): string {
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];

    if (quote) {
      if (quote === '"' && ch === '\\') {
        i++;
        continue;
      }

      if (ch === quote) quote = null;
      continue;
    }

    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '#') return raw.slice(0, i).trim();
  }

  return raw.trim();
}

function parseAlacrittyBindingList(
  entries: readonly Record<string, unknown>[],
): TerminalKeyBinding[] {
  const out: TerminalKeyBinding[] = [];

  for (let i = 0; i < entries.length; i++) {
    const b = entries[i];

    if (
      !b ||
      typeof b.key !== 'string' ||
      typeof b.chars !== 'string' ||
      !b.chars
    ) {
      continue;
    }

    const key = normalizeKeyName(b.key);
    if (!key) continue;

    const mods: TerminalKeyModifier[] = [];
    let validMods = true;

    if (typeof b.mods === 'string' && b.mods.trim()) {
      for (const tok of b.mods.split('|')) {
        const t = tok.trim().toLowerCase();
        if (!t || t === 'none') continue;

        if (t === 'control' || t === 'ctrl') mods.push('ctrl');
        else if (t === 'alt' || t === 'option') mods.push('alt');
        else if (t === 'shift') mods.push('shift');
        else if (t === 'command' || t === 'super') mods.push('meta');
        else {
          validMods = false;
          break;
        }
      }
    }

    if (!validMods) continue;

    out.push({
      id: `alacritty-${i}`,
      key,
      mods: normalizeMods(mods),
      action: 'text',
      value: b.chars,
      label: inferLabel('text', b.chars),
      origin: 'Alacritty',
    });
  }

  return normalizeTerminalKeyBindings(out);
}

export function parseAlacrittyKeybinds(
  input: string | Record<string, unknown>,
): TerminalKeyBinding[] {
  if (typeof input !== 'string') {
    const keyboard =
      input.keyboard && typeof input.keyboard === 'object'
        ? (input.keyboard as Record<string, unknown>)
        : null;

    const rawList = Array.isArray(keyboard?.bindings)
      ? keyboard.bindings.filter(
          (item): item is Record<string, unknown> =>
            Boolean(item) && typeof item === 'object',
        )
      : [];

    return parseAlacrittyBindingList(rawList);
  }

  const blocks: Record<string, string>[] = [];
  let current: Record<string, string> | null = null;

  for (const rawLine of input.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    if (line === '[[keyboard.bindings]]') {
      current = {};
      blocks.push(current);
      continue;
    }

    if (line.startsWith('[')) {
      current = null;
      continue;
    }

    if (!current) continue;

    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const k = line.slice(0, eq).trim();
    const v = stripTomlInlineComment(line.slice(eq + 1));
    current[k] = unquoteTomlString(v);
  }

  return parseAlacrittyBindingList(blocks);
}

// ---------------------------------------------------------------------------
// 6. WezTerm (static literal scan, no Lua eval)
// ---------------------------------------------------------------------------

function normalizeLuaPayload(raw: string): string {
  // Convert Lua decimal byte escapes (e.g. \27 -> \x1b) so our standard decoder handles them.
  return raw.replace(/\\(\d{1,3})/g, (_, digits: string) => {
    const code = Number.parseInt(digits, 10);

    if (code >= 0 && code <= 255) {
      return '\\x' + code.toString(16).padStart(2, '0');
    }

    return _;
  });
}

export function parseWezTermKeybinds(luaText: string): TerminalKeyBinding[] {
  const out: TerminalKeyBinding[] = [];
  // Match literal table entries containing key, optional mods, and either
  // SendString('...') / SendString("...") or wezterm.action{SendString='...'}.
  const entryRe =
    /\{[^{}]*(?:\{[^{}]*)?SendString\s*(?:\(\s*|=\s*)(['"])((?:\\.|(?!\1).)*)\1\s*[)}][^{}]*\}/g;

  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = entryRe.exec(luaText)) !== null) {
    const block = match[0];
    const payload = match[2] ? normalizeLuaPayload(match[2]) : '';
    if (!payload) continue;

    const keyMatch = /\bkey\s*=\s*(['"])([^'"]+)\1/.exec(block);
    if (!keyMatch?.[2]) continue;

    const key = normalizeKeyName(keyMatch[2]);
    if (!key) continue;

    const mods: TerminalKeyModifier[] = [];
    let validMods = true;
    const modsMatch = /\bmods\s*=\s*(['"])([^'"]+)\1/.exec(block);

    if (modsMatch?.[2]) {
      for (const tok of modsMatch[2].split('|')) {
        const t = tok.trim().toUpperCase();
        if (!t || t === 'NONE') continue;

        if (t === 'CTRL') mods.push('ctrl');
        else if (t === 'ALT' || t === 'OPT') mods.push('alt');
        else if (t === 'SHIFT') mods.push('shift');
        else if (t === 'CMD' || t === 'SUPER') mods.push('meta');
        else {
          // Reject LEADER and other unsupported modifiers instead of hijacking plain keys.
          validMods = false;
          break;
        }
      }
    }

    if (!validMods) continue;

    out.push({
      id: `wezterm-${idx++}`,
      key,
      mods: normalizeMods(mods),
      action: 'text',
      value: payload,
      label: inferLabel('text', payload),
      origin: 'WezTerm',
    });
  }

  return normalizeTerminalKeyBindings(out);
}

// ---------------------------------------------------------------------------
// 7. Windows Terminal (settings.json actions/keybindings sendInput)
// ---------------------------------------------------------------------------

export function parseWindowsTerminalKeybinds(
  json: Record<string, unknown>,
): TerminalKeyBinding[] {
  const out: TerminalKeyBinding[] = [];
  const lists = [json.actions, json.keybindings].filter(
    Array.isArray,
  ) as unknown[][];

  let idx = 0;

  for (const list of lists) {
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const keyList =
        typeof rec.keys === 'string'
          ? [rec.keys]
          : Array.isArray(rec.keys)
            ? rec.keys.filter((k): k is string => typeof k === 'string')
            : [];

      if (keyList.length === 0) continue;

      const cmd = rec.command;
      if (!cmd || typeof cmd !== 'object') continue;
      const cmdRec = cmd as Record<string, unknown>;

      if (cmdRec.action !== 'sendInput' || typeof cmdRec.input !== 'string') {
        continue;
      }

      const value = escapeForTextPayload(cmdRec.input);
      if (!value) continue;

      for (const keys of keyList) {
        const combo = parseTerminalKeyCombo(keys);
        if (!combo) continue;

        out.push({
          id: `wt-${idx++}`,
          key: combo.key,
          mods: combo.mods,
          action: 'text',
          value,
          label: inferLabel('text', value),
          origin: 'Windows Terminal',
        });
      }
    }
  }

  return normalizeTerminalKeyBindings(out);
}

// ---------------------------------------------------------------------------
// 8. VS Code / Cursor (keybindings.json sendSequence)
// ---------------------------------------------------------------------------

function stripJsonc(text: string): string {
  // Strip // and /* */ comments while preserving string literals, plus trailing commas outside strings.
  const noComments = text.replace(
    /"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    match => (match.startsWith('"') ? match : ''),
  );

  return noComments.replace(
    /"(?:\\.|[^"\\])*"|,\s*([}\]])/g,
    (match, closer?: string) =>
      match.startsWith('"') ? match : (closer ?? ''),
  );
}

export function parseVsCodeKeybinds(
  jsoncText: string,
  origin: 'VS Code' | 'Cursor' = 'VS Code',
): TerminalKeyBinding[] {
  let parsed: unknown;

  try {
    parsed = JSON.parse(stripJsonc(jsoncText));
  } catch {
    return [];
  }

  if (!Array.isArray(parsed)) return [];

  const out: TerminalKeyBinding[] = [];

  for (let i = 0; i < parsed.length; i++) {
    const item = parsed[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (rec.command !== 'workbench.action.terminal.sendSequence') continue;
    if (typeof rec.key !== 'string') continue;

    const args = rec.args;
    if (!args || typeof args !== 'object') continue;
    const text = (args as Record<string, unknown>).text;
    if (typeof text !== 'string' || !text) continue;

    // Skip chord sequences ("ctrl+k ctrl+c")
    if (rec.key.trim().includes(' ')) continue;

    const combo = parseTerminalKeyCombo(rec.key, {metaIsCommand: true});
    if (!combo) continue;

    const value = escapeForTextPayload(text);
    out.push({
      id: `vscode-${i}`,
      key: combo.key,
      mods: combo.mods,
      action: 'text',
      value,
      label: inferLabel('text', value),
      origin,
    });
  }

  return normalizeTerminalKeyBindings(out);
}

// ---------------------------------------------------------------------------
// 9. Zed (keymap.json terminal::SendText)
// ---------------------------------------------------------------------------

export function parseZedKeybinds(jsoncText: string): TerminalKeyBinding[] {
  let parsed: unknown;

  try {
    parsed = JSON.parse(stripJsonc(jsoncText));
  } catch {
    return [];
  }

  if (!Array.isArray(parsed)) return [];

  const out: TerminalKeyBinding[] = [];
  let idx = 0;

  for (const section of parsed) {
    if (!section || typeof section !== 'object') continue;
    const sec = section as Record<string, unknown>;
    const bindings = sec.bindings;
    if (!bindings || typeof bindings !== 'object') continue;

    for (const [rawCombo, rawAction] of Object.entries(
      bindings as Record<string, unknown>,
    )) {
      if (rawCombo.trim().includes(' ')) continue;
      if (!Array.isArray(rawAction)) continue;
      if (rawAction[0] !== 'terminal::SendText') continue;
      const text = rawAction[1];
      if (typeof text !== 'string' || !text) continue;

      const combo = parseTerminalKeyCombo(rawCombo, {metaIsCommand: true});
      if (!combo) continue;

      const value = escapeForTextPayload(text);
      out.push({
        id: `zed-${idx++}`,
        key: combo.key,
        mods: combo.mods,
        action: 'text',
        value,
        label: inferLabel('text', value),
        origin: 'Zed',
      });
    }
  }

  return normalizeTerminalKeyBindings(out);
}
