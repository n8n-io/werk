# Themes

Babi, Dracula, Gruvbox and One Dark for n8n Werk, switched from the command palette, each in light and dark.

![The theme picker over a chat](screenshot.png)

## Install

Copy this folder to your mods folder (Settings → Mods shows where) as `themes`, then Settings → Mods → Themes →
**Review** → **Approve and turn on**.

## Use

Press Cmd+K (Ctrl+K on Windows and Linux) and type "theme".

- **Theme: Choose…** opens a list that shows each theme as you move through it: ↑ ↓ (or k j) and the pointer
  preview, ↵ or a click keeps it, Esc goes back.
- **Theme: Babi** (or another) switches to it at once.
- **Theme: Werk’s own** gives you the app's look back. So does turning the mod off.

The choice is kept on this computer. Light and dark still follow Settings → Appearance.

## Add a theme

One object in `src/themes.ts`, with 12 colours for each side. Everything else is worked out from them: hovers, edges,
diffs, code and terminal colours. A colour too faint to read where it's used as text is taken towards white or black
until it does (4.5:1). A theme with one side only is used for both.

```ts
{
  id: 'nord',
  name: 'Nord',
  dark: {
    bg: '#2e3440', surface: '#3b4252', text: '#d8dee9', muted: '#a7b1c2',
    accent: '#88c0d0', red: '#bf616a', green: '#a3be8c', yellow: '#ebcb8b',
    blue: '#81a1c1', purple: '#b48ead', cyan: '#8fbcbb', orange: '#d08770',
  },
},
```

Then, from this folder in the repository, `node build.mjs`, and check it with `node --import tsx test/contrast.mjs`.

## What it can't do

- **A start shows Werk's own colours for a moment** (about 0.06 s after the window appears): mods start after it.
- **Terminals** follow a theme when Settings → Terminal → Terminal theme is **Match n8n Werk**, or when it's
  **Automatic** and Werk found no colours of your own terminal to copy. The mod can't change that setting.
- **Editors and terminals** are repainted by telling the app its stored theme changed, which no part of `werk`
  promises. If an update stops listening for that, they follow at the next light or dark switch.
- The editor's coloured bracket pairs, pictures, avatars, workspace icons and the Werk logo keep their colours.
- A theme takes the place of one from your themes folder while it is on. Not in the web version.

## Credits

The dark sides are [pi-themes](https://github.com/sudoish/pi-themes) (MIT, Copyright (c) 2026 Thiago Pacheco), after
[Gruvbox](https://github.com/morhetz/gruvbox), [Dracula](https://draculatheme.com) and
[One Dark](https://github.com/atom/one-dark-syntax). The light sides are Gruvbox's light mode, Dracula's Alucard and
Atom's One Light. Babi has none of its own: its light side was made for this mod.
