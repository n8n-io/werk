import {execFile} from 'node:child_process';
import {stat} from 'node:fs/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';

import type {TerminalAppearance} from '@n8n-loop/protocol/host-api/types';

import {ANSI} from '../shared/terminal-themes';

const run = promisify(execFile);

// AppKit can resolve PostScript font names and archived Terminal colors. Pass all data as arguments.
// Only read the selected profile's visual fields. Never start the other application.
const READ_PROFILE = String.raw`
ObjC.import('AppKit');
function get(dict, key) {
  const value = dict && dict.objectForKey(key);
  return value && !value.isNil() ? value : null;
}
function run([path, app, requested, ansi]) {
  const root = $.NSDictionary.dictionaryWithContentsOfFile(path);
  if (root.isNil()) return '';
  const iterm = app === 'iTerm2';
  const value = (dict, key) => ObjC.unwrap(get(dict, key));
  let profile;
  if (iterm) {
    const profiles = get(root, 'New Bookmarks');
    if (!profiles || !profiles.count) return '';
    const guid = value(root, 'Default Bookmark Guid');
    profile = profiles.objectAtIndex(0);
    for (let i = 0; i < profiles.count; i++) {
      const candidate = profiles.objectAtIndex(i);
      if (requested && value(candidate, 'Name') === requested) {
        profile = candidate;
        break;
      }
      if (guid && value(candidate, 'Guid') === guid) profile = candidate;
    }
  } else {
    profile = get(get(root, 'Window Settings'), value(root, 'Default Window Settings') || 'Basic');
  }
  if (!profile) return '';
  const field = key => value(profile, key);
  const decode = (key, type) => {
    const data = get(profile, key);
    if (!data) return null;
    const obj = $.NSKeyedUnarchiver.unarchivedObjectOfClassFromDataError(type, data, null);
    return obj.isNil() ? null : obj;
  };
  const result = {};
  if (iterm) {
    const match = /^(.+) ([0-9.]+)$/.exec(field('Normal Font') || '');
    if (match) {
      result.fontSize = Number(match[2]);
      const font = $.NSFont.fontWithNameSize(match[1], result.fontSize);
      result.fontFamily = font.isNil() ? match[1] : ObjC.unwrap(font.familyName);
    }
    const style = field('Cursor Type');
    if (typeof style === 'number') result.cursorStyle = ['underline','bar','block'][style];
    if (typeof field('Blinking Cursor') === 'boolean') result.cursorBlink = field('Blinking Cursor');
    if (field('Vertical Spacing') > 0) result.lineHeight = field('Vertical Spacing');
  } else {
    const font = decode('Font', $.NSFont);
    if (font) {
      const family = ObjC.unwrap(font.familyName);
      result.fontFamily = family.startsWith('.') ? 'SF Mono' : family;
      result.fontSize = font.pointSize;
    }
    if (field('FontHeightSpacing') > 0) result.lineHeight = field('FontHeightSpacing');
    if (typeof field('CursorBlink') === 'boolean') result.cursorBlink = field('CursorBlink');
  }

  const colors = {};
  function readColor(name, iKey, appleKey) {
    let rgb;
    if (iterm) {
      const suffix = field('Use Separate Colors for Light and Dark Mode') ? ' (Dark)' : '';
      const color = get(profile, iKey + suffix) || get(profile, iKey);
      if (!color) return;
      rgb = ['Red', 'Green', 'Blue'].map(c => value(color, c + ' Component'));
    } else {
      const color = decode(appleKey, $.NSColor);
      if (!color) return;
      const srgb = color.colorUsingColorSpace($.NSColorSpace.sRGBColorSpace);
      if (srgb.isNil()) return;
      rgb = [srgb.redComponent, srgb.greenComponent, srgb.blueComponent];
    }
    if (rgb.every(Number.isFinite))
      colors[name] = '#' + rgb.map(v => ('0' + Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16)).slice(-2)).join('');
  }
  readColor('background', 'Background Color', 'BackgroundColor');
  readColor('foreground', 'Foreground Color', 'TextColor');
  readColor('cursor', 'Cursor Color', 'CursorColor');
  readColor('selectionBackground', 'Selection Color', 'SelectionColor');
  if (iterm) {
    readColor('cursorAccent', 'Cursor Text Color');
    readColor('selectionForeground', 'Selected Text Color');
  }
  ansi.split(',').forEach((name, i) => readColor(name, 'Ansi ' + i + ' Color',
    'ANSI' + name[0].toUpperCase() + name.slice(1) + 'Color'));
  if (Object.keys(colors).length) result.colors = colors;
  return JSON.stringify(result);
}
`;

export async function macTerminalAppearance(
  home: string,
  app: 'iTerm2' | 'Terminal',
  requested = '',
): Promise<TerminalAppearance | null> {
  const domain =
    app === 'iTerm2' ? 'com.googlecode.iterm2' : 'com.apple.Terminal';

  const path = join(home, 'Library', 'Preferences', domain + '.plist');
  const file = await stat(path).catch(() => null);
  if (!file?.isFile() || file.size > 8 * 1024 * 1024) return null;

  const {stdout} = await run(
    '/usr/bin/osascript',
    [
      '-l',
      'JavaScript',
      '-e',
      READ_PROFILE,
      path,
      app,
      requested,
      ANSI.join(','),
    ],
    {timeout: 1500, maxBuffer: 16384},
  );

  return stdout.trim() ? (JSON.parse(stdout) as TerminalAppearance) : null;
}
