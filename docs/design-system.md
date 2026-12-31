# n8n Werk Design System

All desktop UI tokens live in `apps/desktop/src/renderer/src/styles/`:

- `tokens.css` — theme-independent spacing, motion, and layout width.
- `themes/n8n.css` — typography scale, radii (`--radius-xs: 4px`, `--radius-control: 8px`, `--radius-card: 12px`, `--radius-pill: 400px`), and shadcn variable bridge.
- `themes/n8n-light.css` & `themes/n8n-dark.css` — semantic color roles (light/dark parity enforced by test).
- `theme.css` — registers semantic tokens as Tailwind v4 utilities (`@theme reference`) plus `type-*`, `selected`, and `raised` utilities.

## Core rules

1. **Primary actions vs. brand pink**
   - Primary action buttons use monochrome ink: `bg-ink text-surface hover:bg-ink/85` (use `<Button>` from `@/components/ui/button`).
   - Brand pink (`bg-cta text-on-cta`) is reserved for brand accents, badges, and dark-ink-on-pink fills.
   - Any pink text or icon on a light or adaptive surface **must** use `text-attention-ink` (never `text-cta`, `text-accent-3`, or `text-attention`, which fail contrast on light backgrounds).
2. **Hover, border, and surface states**
   - Interactive rows, ghost buttons, and icon buttons: `hover:bg-floor-hover hover:text-ink`.
   - Standard borders: `border-hairline` / `border-hairline-soft` / `border-hairline-strong`.
   - Surfaces: `bg-canvas` (page), `bg-surface` (cards/panels), `bg-surface-soft` (subtle lift), `bg-surface-card` (recessed cards), `bg-overlay` (modal scrims).
   - Never use `text-muted` (collides with shadcn's surface token) — use `text-muted-ink` or `text-muted-soft`.
3. **Status tones**
   - Always use semantic pairs: `bg-success-soft text-success-ink`, `bg-info-soft text-info-ink`, `bg-warning-soft text-warning-ink`, `bg-error-soft text-error-ink`.
   - Avoid raw Tailwind palette classes (`bg-emerald-500`, `text-rose-400`, etc.) in UI chrome.
4. **UI primitives**
   - Prefer `apps/desktop/src/renderer/src/components/ui/` (`Button`, `Input`, `Textarea`, `Select`, `Switch`, `Tabs`, `Badge`, `Alert`, `Notice`, `Dialog`, `Kbd`, etc.) over hand-rolled controls.
   - Form controls (`Button`, `Input`, `Textarea`, `SelectTrigger`, `TabsList`) share `rounded-(--radius-control)` (8px).
   - Menu rows (`DropdownMenuItem`, `ContextMenuItem` and their submenu, checkbox and radio rows): put the label in the children, and use `icon`, `rightContent` and `description` for everything else. Don't build your own layout inside a row. Labels truncate automatically and show in full on hover, so don't add `truncate` or a `title` that repeats the label.
5. **Cross-surface parity**
   - Canvas pages (`packages/host/src/canvas/kit.css`) mirror `n8n-light.css` / `n8n-dark.css`.
   - Sandboxed mods receive computed tokens from `apps/desktop/src/renderer/src/features/mods/mod-slot-renderer.tsx` (including on `data-user-theme` changes).
6. **Automated enforcement**
   - `apps/desktop/test/design-tokens.test.ts` and `apps/desktop/test/theme.test.ts` run in `pnpm test` and CI to block undefined tokens, low-contrast pink text, raw Tailwind palette colors, and desktop ↔ canvas ↔ mod drift.
