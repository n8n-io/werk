// Accessibility-tree lookups: elements are found the way a screen reader sees them, by role and name.
// The pure functions take the node list from Accessibility.getFullAXTree, so tests run on a recorded tree.
import {nameMatcher} from './args.mjs';

/** Roles that only wrap other things; shown through, not as lines. */
const TRANSPARENT = new Set([
  'generic',
  'none',
  'GenericContainer',
  'Section',
  'paragraph',
  'LayoutTable',
  'LayoutTableRow',
  'LayoutTableCell',
]);

/** Never shown: the text pieces inside StaticText. */
const HIDDEN = new Set(['InlineTextBox', 'LineBreak']);

export const INTERACTIVE = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'checkbox',
  'radio',
  'switch',
  'combobox',
  'listbox',
  'option',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'tab',
  'slider',
  'spinbutton',
  'treeitem',
  'DisclosureTriangle',
]);

const STATES = ['focused', 'expanded', 'checked', 'selected', 'pressed'];

const role = n => n.role?.value ?? '';
const name = n => String(n.name?.value ?? '').trim();
export const refOf = n => `e${n.backendDOMNodeId}`;

function prop(n, key) {
  return n.properties?.find(p => p.name === key)?.value?.value;
}

function states(n) {
  const out = [];

  for (const key of STATES) {
    const v = prop(n, key);
    if (v === true || v === 'true') out.push(key);
    if (key === 'expanded' && (v === false || v === 'false'))
      out.push('collapsed');
  }

  if (prop(n, 'disabled') === true) out.push('disabled');

  return out;
}

const clip = (s, max = 200) => (s.length > max ? `${s.slice(0, max)}…` : s);

export function index(nodes) {
  const byId = new Map(nodes.map(n => [n.nodeId, n]));
  const root = nodes.find(n => !n.parentId) ?? nodes[0];

  return {byId, root};
}

/** Nodes matching role and name (exact or /regex/), visible to assistive tech, in document order. */
export function findNodes(nodes, wantRole, wantName) {
  const matchName = wantName === undefined ? () => true : nameMatcher(wantName);
  const matchRole = /^\/.*\/[a-z]*$/s.test(wantRole)
    ? nameMatcher(wantRole)
    : r => r.toLowerCase() === wantRole.toLowerCase();

  return nodes.filter(
    n =>
      !n.ignored &&
      n.backendDOMNodeId &&
      matchRole(role(n)) &&
      matchName(name(n)),
  );
}

/** Close names to offer when a lookup finds nothing: the same role's names, then others containing the text. */
export function suggestions(nodes, wantRole, wantName, max = 10) {
  const r = wantRole.toLowerCase();
  const plain = String(wantName ?? '')
    .replace(/^\/|\/[a-z]*$/g, '')
    .toLowerCase();

  const seen = new Set();
  const out = [];

  const add = n => {
    const line = `${role(n)} "${clip(name(n), 80)}"`;
    if (!name(n) || seen.has(line) || out.length >= max) return;
    seen.add(line);
    out.push(line);
  };

  for (const n of nodes)
    if (
      !n.ignored &&
      role(n).toLowerCase() === r &&
      plain &&
      name(n).toLowerCase().includes(plain)
    )
      add(n);
  for (const n of nodes)
    if (
      !n.ignored &&
      plain &&
      INTERACTIVE.has(role(n)) &&
      name(n).toLowerCase().includes(plain)
    )
      add(n);
  for (const n of nodes) if (!n.ignored && role(n).toLowerCase() === r) add(n);

  return out;
}

/**
 * The tree as indented `role "name" [ref]` lines, wrappers and text pieces trimmed. `interactive` keeps only
 * things you can act on (flat). `rootNode` starts from that node instead of the page.
 */
export function formatTree(nodes, {interactive = false, rootNode} = {}) {
  const {byId, root} = index(nodes);
  const lines = [];

  const walk = (n, depth, parentName) => {
    if (!n) return;
    const r = role(n);
    if (HIDDEN.has(r)) return;
    const children = () =>
      (n.childIds ?? []).map(id => byId.get(id)).filter(Boolean);

    if (n.ignored) {
      for (const c of children()) walk(c, depth, parentName);

      return;
    }

    const nm = name(n);

    if (r === 'StaticText') {
      if (!interactive && nm && nm !== parentName)
        lines.push(`${'  '.repeat(depth)}text "${clip(nm, 300)}"`);

      return;
    }

    const shown = interactive
      ? INTERACTIVE.has(r)
      : !(TRANSPARENT.has(r) && !nm);

    if (shown) {
      const st = states(n);
      lines.push(
        `${interactive ? '' : '  '.repeat(depth)}${r}${nm ? ` "${clip(nm)}"` : ''}${st.length ? ` (${st.join(', ')})` : ''}${n.backendDOMNodeId ? ` [${refOf(n)}]` : ''}`,
      );
    }

    for (const c of children())
      walk(c, shown && !interactive ? depth + 1 : depth, nm || parentName);
  };

  walk(rootNode ?? root, 0, '');

  return lines;
}

// --- CDP side ---------------------------------------------------------------------------------------------------

export async function getTree(cdp) {
  const {nodes} = await cdp.send('Accessibility.getFullAXTree');

  return nodes;
}

/** The one node for role and name, or an error that lists matches or near names. */
export async function resolve(cdp, wantRole, wantName, {nth} = {}) {
  const nodes = await getTree(cdp);
  const found = findNodes(nodes, wantRole, wantName);

  if (nth !== undefined) {
    const n = found[nth];
    if (!n)
      throw new LookupError(
        `${wantRole} "${wantName}" #${nth}: only ${found.length} match`,
        found.map(f => `${role(f)} "${name(f)}" [${refOf(f)}]`),
      );

    return n;
  }

  if (found.length === 1) return found[0];
  if (found.length === 0)
    throw new LookupError(
      `no ${wantRole} named "${wantName}"`,
      suggestions(nodes, wantRole, wantName),
    );

  throw new LookupError(
    `${found.length} ${wantRole}s named "${wantName}": pick one with --nth <0-${found.length - 1}>`,
    found.map((f, i) => `#${i} ${role(f)} "${name(f)}" [${refOf(f)}]`),
  );
}

export class LookupError extends Error {
  constructor(message, near) {
    super(message);
    this.near = near;
  }
}

/**
 * Scrolls the element into view and returns its centre and box in CSS pixels. With `scroll: false` it's read where
 * it is, for an element measured after another whose own scroll may have moved it.
 */
export async function boxOf(cdp, backendNodeId, {scroll = true} = {}) {
  if (scroll)
    await cdp
      .send('DOM.scrollIntoViewIfNeeded', {backendNodeId})
      .catch(() => {});
  const {model} = await cdp.send('DOM.getBoxModel', {backendNodeId});
  const q = model.border;
  const xs = [q[0], q[2], q[4], q[6]];
  const ys = [q[1], q[3], q[5], q[7]];
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  const width = Math.max(...xs) - x;
  const height = Math.max(...ys) - y;

  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
    cx: x + width / 2,
    cy: y + height / 2,
  };
}

/** Summary of a node for command output. */
export function describe(n) {
  return {role: role(n), name: name(n), ref: refOf(n), states: states(n)};
}
