export const CSS_TEXT = `
.vim-mod-block{position:absolute;top:0;left:0;z-index:1;pointer-events:none;background:color-mix(in srgb, var(--color-ink) 45%, transparent);border-radius:1px}
.vim-mod-block[hidden]{display:none}
.vim-mod-code{position:fixed;top:auto;left:auto}
[data-nav-region=transcript] ::selection{background-color:color-mix(in srgb, var(--color-info-ink) 35%, transparent)}
::highlight(werk-vim-visual){background-color:color-mix(in srgb, var(--color-info-ink) 35%, transparent)}
::highlight(werk-vim-search){background-color:color-mix(in srgb, var(--color-warning-ink) 35%, transparent)}
.vim-mod-ui{font:11px/16px var(--font-sans);color:var(--color-ink)}
.vim-mod-bar{position:fixed;right:10px;bottom:6px;display:flex;gap:6px;align-items:center;max-width:70vw;white-space:nowrap}
.vim-mod-bar span{padding:1px 7px;border-radius:var(--radius-xs);border:1px solid var(--color-hairline);background:var(--color-surface);overflow:hidden;text-overflow:ellipsis}
.vim-mod-bar .vim-mod-mode{font:600 10px/16px var(--font-mono);letter-spacing:.06em;text-transform:uppercase}
.vim-mod-bar .vim-mod-insert{background:var(--color-success-soft);color:var(--color-success-ink)}
.vim-mod-bar .vim-mod-visual{background:var(--color-warning-soft);color:var(--color-warning-ink)}
.vim-mod-bar .vim-mod-pending{font-family:var(--font-mono)}
.vim-mod-bar .vim-mod-problem{color:var(--color-error-ink)}
.vim-mod-menu{position:fixed;left:50%;bottom:96px;transform:translateX(-50%);display:grid;grid-template-columns:repeat(3,minmax(150px,auto));gap:4px 28px;margin:0;padding:12px 18px;max-height:60vh;overflow:hidden;list-style:none;font-size:13px;line-height:20px;background:var(--color-surface);border:1px solid var(--color-hairline-strong);border-radius:var(--radius-card);box-shadow:var(--shadow-sm);white-space:nowrap}
.vim-mod-menu kbd{display:inline-block;min-width:44px;margin-right:8px;font-family:var(--font-mono);color:var(--color-info-ink)}
.vim-mod-link{position:fixed;padding:0 4px;font:700 11px/15px var(--font-mono);text-transform:uppercase;color:var(--color-surface);background:var(--color-ink);border-radius:var(--radius-xs);box-shadow:var(--shadow-sm)}
.vim-mod-search{position:fixed;left:50%;bottom:96px;transform:translateX(-50%);width:min(420px,70vw);padding:7px 12px;pointer-events:auto;font:13px/20px var(--font-mono);color:var(--color-ink);background:var(--color-surface);border:1px solid var(--color-hairline-strong);border-radius:var(--radius-control);box-shadow:var(--shadow-sm);outline:none}
`;
