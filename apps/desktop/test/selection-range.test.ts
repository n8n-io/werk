import assert from 'node:assert/strict';
import {afterEach, describe, it} from 'node:test';

import {
  clampRangeToContainer,
  effectiveSelectionRange,
  rangeCrossesDetailsBoundary,
} from '../src/renderer/src/lib/selection-range.ts';

const DOCUMENT_POSITION_DISCONNECTED = 1;
const DOCUMENT_POSITION_PRECEDING = 2;
const DOCUMENT_POSITION_FOLLOWING = 4;
const DOCUMENT_POSITION_CONTAINS = 8;
const DOCUMENT_POSITION_CONTAINED_BY = 16;

class FakeNode {
  parentElement: FakeElement | null = null;
  childNodes: FakeNode[] = [];

  contains(other: FakeNode | null): boolean {
    let cur: FakeNode | null = other;

    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }

    return false;
  }

  root(): FakeNode {
    return this.parentElement ? this.parentElement.root() : this;
  }

  preorder(): FakeNode[] {
    const out: FakeNode[] = [];

    const walk = (n: FakeNode) => {
      out.push(n);
      for (const c of n.childNodes) walk(c);
    };

    walk(this.root());

    return out;
  }

  compareDocumentPosition(other: FakeNode): number {
    if (this === other) return 0;
    if (this.root() !== other.root()) return DOCUMENT_POSITION_DISCONNECTED;
    if (this.contains(other))
      return DOCUMENT_POSITION_CONTAINED_BY | DOCUMENT_POSITION_FOLLOWING;
    if (other.contains(this))
      return DOCUMENT_POSITION_CONTAINS | DOCUMENT_POSITION_PRECEDING;
    const order = this.preorder();

    return order.indexOf(other) < order.indexOf(this)
      ? DOCUMENT_POSITION_PRECEDING
      : DOCUMENT_POSITION_FOLLOWING;
  }

  textContent(): string {
    return this.childNodes.map(c => c.textContent()).join('');
  }
}

class FakeText extends FakeNode {
  data: string;

  constructor(data: string) {
    super();
    this.data = data;
  }

  override textContent(): string {
    return this.data;
  }
}

class FakeElement extends FakeNode {
  tagName: string;
  attrs: Record<string, string>;

  constructor(
    tagName: string,
    attrs: Record<string, string> = {},
    children: FakeNode[] = [],
  ) {
    super();
    this.tagName = tagName.toUpperCase();
    this.attrs = attrs;
    for (const child of children) this.append(child);
  }

  append(child: FakeNode): void {
    child.parentElement = this;
    this.childNodes.push(child);
  }

  matchesSingle(selector: string): boolean {
    const s = selector.trim();
    if (/^[a-z]+$/i.test(s)) return this.tagName === s.toUpperCase();
    const eq = /^\[([a-z0-9-]+)="([^"]*)"\]$/i.exec(s);
    if (eq) return this.attrs[eq[1]!] === eq[2];
    const has = /^\[([a-z0-9-]+)\]$/i.exec(s);
    if (has) return Object.prototype.hasOwnProperty.call(this.attrs, has[1]!);

    return false;
  }

  matches(selector: string): boolean {
    return selector.split(',').some(part => this.matchesSingle(part));
  }

  closest(selector: string): FakeElement | null {
    if (this.matches(selector)) return this;

    return this.parentElement ? this.parentElement.closest(selector) : null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];

    const walk = (n: FakeNode) => {
      for (const c of n.childNodes) {
        if (c instanceof FakeElement) {
          if (c.matches(selector)) out.push(c);
          walk(c);
        }
      }
    };

    walk(this);

    return out;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

interface Boundary {
  node: FakeNode;
  offset: number;
}

function boundaryIndex(b: Boundary): number {
  const order = b.node.preorder();

  if (b.node instanceof FakeText) {
    return order.indexOf(b.node) * 1000 + b.offset;
  }

  if (b.offset < b.node.childNodes.length) {
    return order.indexOf(b.node.childNodes[b.offset]!) * 1000;
  }

  // End of element: after its last descendant
  let last: FakeNode = b.node;
  while (last.childNodes.length > 0)
    last = last.childNodes[last.childNodes.length - 1]!;

  return order.indexOf(last) * 1000 + 999;
}

function nodeStartIndex(n: FakeNode): number {
  return n.preorder().indexOf(n) * 1000;
}

function nodeEndIndex(n: FakeNode): number {
  let last: FakeNode = n;
  while (last.childNodes.length > 0)
    last = last.childNodes[last.childNodes.length - 1]!;

  return n.preorder().indexOf(last) * 1000 + 999;
}

class FakeRange {
  startContainer: FakeNode;
  startOffset: number;
  endContainer: FakeNode;
  endOffset: number;

  constructor(
    startContainer: FakeNode = new FakeElement('div'),
    startOffset = 0,
    endContainer: FakeNode = startContainer,
    endOffset = startOffset,
  ) {
    this.startContainer = startContainer;
    this.startOffset = startOffset;
    this.endContainer = endContainer;
    this.endOffset = endOffset;
  }

  get collapsed(): boolean {
    return (
      boundaryIndex({node: this.startContainer, offset: this.startOffset}) >=
      boundaryIndex({node: this.endContainer, offset: this.endOffset})
    );
  }

  get commonAncestorContainer(): FakeNode {
    let cur: FakeNode | null = this.startContainer;

    while (cur) {
      if (cur.contains(this.endContainer)) return cur;
      cur = cur.parentElement;
    }

    return this.startContainer.root();
  }

  setStart(node: FakeNode, offset: number): void {
    this.startContainer = node;
    this.startOffset = offset;
  }

  setEnd(node: FakeNode, offset: number): void {
    this.endContainer = node;
    this.endOffset = offset;
  }

  setStartAfter(node: FakeNode): void {
    const parent = node.parentElement;
    if (!parent) throw new Error('no parent');
    this.startContainer = parent;
    this.startOffset = parent.childNodes.indexOf(node) + 1;
  }

  setEndBefore(node: FakeNode): void {
    const parent = node.parentElement;
    if (!parent) throw new Error('no parent');
    this.endContainer = parent;
    this.endOffset = parent.childNodes.indexOf(node);
  }

  intersectsNode(node: FakeNode): boolean {
    const s = boundaryIndex({
      node: this.startContainer,
      offset: this.startOffset,
    });

    const e = boundaryIndex({node: this.endContainer, offset: this.endOffset});

    return s < nodeEndIndex(node) && e > nodeStartIndex(node);
  }

  toString(): string {
    if (this.collapsed) return '';
    const s = boundaryIndex({
      node: this.startContainer,
      offset: this.startOffset,
    });

    const e = boundaryIndex({node: this.endContainer, offset: this.endOffset});
    let out = '';

    for (const n of this.startContainer.preorder()) {
      if (!(n instanceof FakeText)) continue;
      const base = n.preorder().indexOf(n) * 1000;
      const start = Math.max(0, s - base);
      const end = Math.min(n.data.length, e - base);
      if (end > start) out += n.data.slice(start, end);
    }

    return out;
  }

  cloneContents(): FakeElement {
    const frag = new FakeElement('fragment');
    if (this.collapsed) return frag;

    for (const n of this.startContainer.preorder()) {
      if (
        n instanceof FakeElement &&
        n !== this.startContainer.root() &&
        this.intersectsNode(n) &&
        n.matches('img, [data-link-url], [data-image-key]')
      ) {
        frag.append(new FakeElement(n.tagName.toLowerCase(), {...n.attrs}));
      }
    }

    return frag;
  }
}

const origElement = globalThis.Element;
const origNode = globalThis.Node;
const origDocument = globalThis.document;

function installFakeDom() {
  Object.defineProperty(globalThis, 'Element', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });

  Object.defineProperty(globalThis, 'Node', {
    value: {
      DOCUMENT_POSITION_DISCONNECTED,
      DOCUMENT_POSITION_PRECEDING,
      DOCUMENT_POSITION_FOLLOWING,
      DOCUMENT_POSITION_CONTAINS,
      DOCUMENT_POSITION_CONTAINED_BY,
    },
    configurable: true,
    writable: true,
  });

  Object.defineProperty(globalThis, 'document', {
    value: {createRange: () => new FakeRange()},
    configurable: true,
    writable: true,
  });
}

afterEach(() => {
  Object.defineProperty(globalThis, 'Element', {
    value: origElement,
    configurable: true,
    writable: true,
  });

  Object.defineProperty(globalThis, 'Node', {
    value: origNode,
    configurable: true,
    writable: true,
  });

  Object.defineProperty(globalThis, 'document', {
    value: origDocument,
    configurable: true,
    writable: true,
  });
});

function buildTurnDom() {
  const userText = new FakeText('can we test this extensively');
  const userP = new FakeElement('p', {}, [userText]);
  const userBubble = new FakeElement('div', {'data-user-bubble': 'true'}, [
    userP,
  ]);

  const editButton = new FakeElement('button', {'aria-label': 'Edit message'});
  const messageWrap = new FakeElement('div', {'data-quote': 'message'}, [
    userBubble,
    editButton,
  ]);

  const summaryText = new FakeText('Worked for 1s');
  const summary = new FakeElement('summary', {}, [summaryText]);
  const details = new FakeElement('details', {}, [summary]);

  const replyText = new FakeText('Tested end-to-end on Ubuntu');
  const replyP = new FakeElement('p', {}, [replyText]);
  const reply = new FakeElement('div', {'data-quote': 'reply'}, [replyP]);

  const footerText = new FakeText('just now');
  const footer = new FakeElement('div', {}, [footerText]);

  const turn = new FakeElement('div', {'data-turn': '0'}, [
    messageWrap,
    details,
    reply,
    footer,
  ]);

  return {
    turn,
    messageWrap,
    userBubble,
    userP,
    userText,
    details,
    summary,
    summaryText,
    reply,
    replyP,
    replyText,
    footer,
    footerText,
  };
}

describe('selection-range', () => {
  it('clamps a triple-click selection that spills onto <summary>@0 back into the user bubble', () => {
    installFakeDom();
    const dom = buildTurnDom();
    const range = new FakeRange(dom.userText, 0, dom.summary, 0);

    const clamped = clampRangeToContainer(
      range as unknown as Range,
      dom.userBubble as unknown as Node,
    );

    assert.ok(clamped);
    assert.equal(clamped.toString(), 'can we test this extensively');
    assert.equal(
      dom.userBubble.contains(
        clamped.commonAncestorContainer as unknown as FakeNode,
      ),
      true,
    );
  });

  it('does not clamp when the selection genuinely includes text after the user bubble', () => {
    installFakeDom();
    const dom = buildTurnDom();
    const range = new FakeRange(dom.userText, 0, dom.replyText, 6);

    const clamped = clampRangeToContainer(
      range as unknown as Range,
      dom.userBubble as unknown as Node,
    );

    assert.equal(clamped, null);
  });

  it('resolves effectiveSelectionRange for a triple-clicked reply ending on the turn footer at offset 0', () => {
    installFakeDom();
    const dom = buildTurnDom();
    const range = new FakeRange(dom.replyText, 0, dom.footer, 0);

    const match = effectiveSelectionRange(
      range as unknown as Range,
      '[data-quote="reply"]',
    );

    assert.ok(match);
    assert.equal(match.container, dom.reply as unknown as HTMLElement);
    assert.equal(match.range.toString(), 'Tested end-to-end on Ubuntu');
  });

  it('resolves effectiveSelectionRange for a triple-clicked user message ending on <summary>@0', () => {
    installFakeDom();
    const dom = buildTurnDom();
    const range = new FakeRange(dom.userText, 0, dom.summary, 0);

    const match = effectiveSelectionRange(
      range as unknown as Range,
      '[data-quote-tool], [data-view], [data-quote]',
    );

    assert.ok(match);
    assert.equal(match.container, dom.messageWrap as unknown as HTMLElement);
    assert.equal(match.range.toString(), 'can we test this extensively');
  });

  it('detects when a range ends on <summary> or crosses a <details> boundary', () => {
    installFakeDom();
    const dom = buildTurnDom();

    const tripleRange = new FakeRange(dom.userText, 0, dom.summary, 0);
    assert.equal(
      rangeCrossesDetailsBoundary(tripleRange as unknown as Range),
      true,
    );

    const crossRange = new FakeRange(dom.userText, 0, dom.replyText, 6);
    assert.equal(
      rangeCrossesDetailsBoundary(crossRange as unknown as Range),
      true,
    );

    const insideReply = new FakeRange(dom.replyText, 0, dom.replyText, 6);
    assert.equal(
      rangeCrossesDetailsBoundary(insideReply as unknown as Range),
      false,
    );
  });
});
