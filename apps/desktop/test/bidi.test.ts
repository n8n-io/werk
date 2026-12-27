import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {HastNode} from '../src/renderer/src/components/markdown-blocks';
import {hastDir, textDir} from '../src/renderer/src/lib/bidi';

test('detects RTL across all major RTL scripts', () => {
  // Hebrew & Yiddish
  assert.equal(textDir('שלום עולם'), 'rtl');
  assert.equal(textDir('אַ גוטן טאָג'), 'rtl');
  // Arabic
  assert.equal(textDir('مرحبا بالعالم'), 'rtl');
  assert.equal(textDir('ـمرحبا'), 'rtl');
  // Persian / Farsi
  assert.equal(textDir('سلام دنیا'), 'rtl');
  // Urdu
  assert.equal(textDir('ہیلو دنیا'), 'rtl');
  // Syriac
  assert.equal(textDir('ܫܠܡܐ'), 'rtl');
  // Thaana (Dhivehi)
  assert.equal(textDir('މަރުޙަބާ'), 'rtl');
  // N'Ko
  assert.equal(textDir('ߒߞߏ'), 'rtl');
  // Adlam
  assert.equal(textDir('𞤀𞤣𞤤𞤢𞤥'), 'rtl');
});

test('detects LTR for Latin, Greek, Cyrillic, CJK, and Devanagari', () => {
  assert.equal(textDir('Hello world'), 'ltr');
  assert.equal(textDir('Привет мир'), 'ltr');
  assert.equal(textDir('こんにちは'), 'ltr');
  assert.equal(textDir('नमस्ते'), 'ltr');
});

test('skips leading neutral/weak characters (digits, punctuation, emoji, niqqud)', () => {
  assert.equal(textDir('123. שלום'), 'rtl');
  assert.equal(textDir('🚀 "مرحبا"'), 'rtl');
  assert.equal(textDir('   — (سلام)'), 'rtl');
  // Leading Hebrew niqqud (combining mark) before Hebrew letter
  assert.equal(textDir('\u05B8שלום'), 'rtl');
  // Arabic-Indic digits followed by Arabic
  assert.equal(textDir('١٢٣ مرحبا'), 'rtl');
  assert.equal(textDir('123. Hello'), 'ltr');
  assert.equal(textDir('12345 !@#'), undefined);
  assert.equal(textDir(''), undefined);
});

test('respects explicit directional marks (RLM, ALM, LRM)', () => {
  assert.equal(textDir('\u200FHello'), 'rtl');
  assert.equal(textDir('\u061CHello'), 'rtl');
  assert.equal(textDir('\u200Eשלום'), 'ltr');
});

test('hastDir infers container direction while skipping code and pre elements', () => {
  const rtlListWithLeadingCode: HastNode = {
    type: 'element',
    tagName: 'ul',
    children: [
      {
        type: 'element',
        tagName: 'li',
        children: [
          {
            type: 'element',
            tagName: 'code',
            children: [{type: 'text', value: 'useState'}],
          },
          {type: 'text', value: ' משמש לשמירת מצב'},
        ],
      },
    ],
  };

  assert.equal(hastDir(rtlListWithLeadingCode), 'rtl');

  const ltrBlockquote: HastNode = {
    type: 'element',
    tagName: 'blockquote',
    children: [
      {
        type: 'element',
        tagName: 'p',
        children: [{type: 'text', value: 'Quoted English text'}],
      },
    ],
  };

  assert.equal(hastDir(ltrBlockquote), 'ltr');

  const codeOnlyList: HastNode = {
    type: 'element',
    tagName: 'ul',
    children: [
      {
        type: 'element',
        tagName: 'li',
        children: [
          {
            type: 'element',
            tagName: 'code',
            children: [{type: 'text', value: 'foo()'}],
          },
        ],
      },
    ],
  };

  assert.equal(hastDir(codeOnlyList), 'auto');
  assert.equal(hastDir(undefined), 'auto');
});
