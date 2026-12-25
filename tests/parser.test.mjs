import assert from 'node:assert/strict';
import test from 'node:test';
import { inlineMatches, parseForPlayback } from '../parser.js';

test('ordinary replies are playable as narration without guessing a speaker', () => {
  const text = '她打开窗户。外面下雨了！';
  const result = parseForPlayback(text, { mode: 'gal' });
  assert.equal(result.fallback, true);
  assert.deepEqual(result.lines.map(({ speaker, text }) => [speaker, text]), [
    ['旁白', '她打开窗户。'],
    ['旁白', '外面下雨了！'],
  ]);
  assert.deepEqual(inlineMatches(text, [text], { mode: 'gal' }), []);
});

test('narration fallback skips non-dialogue metadata and honors custom filters', () => {
  const text = [
    '<think>hidden thought</think>',
    '```txt\nhidden code\n```',
    '<details>\nhidden details\n</details>',
    '<!-- hidden comment -->',
    '@VOICE-JA: translation only',
    '[Role|expression][0,0,0]|',
    'Visible text. Remove this.',
    '<analysis>unfinished hidden analysis',
  ].join('\n');
  const result = parseForPlayback(text, {
    mode: 'gal',
    filters: [{ regex: '/ Remove this\\./g', replacement: '' }],
  });
  assert.deepEqual(result.lines.map(({ text }) => text), ['Visible text.']);
  assert.deepEqual(parseForPlayback('```\nonly code\n```', { mode: 'gal' }), { lines: [], fallback: false });
});

test('formatted GAL preserves the matching speaker, translation, and expression', () => {
  const result = parseForPlayback('普通文本\n[小夏|惊喜][0,0,0,0,0,0,0.8,0.2]|「你好！」\n@VOICE-JA: こんにちは', {
    mode: 'gal',
    lang: 'JA',
  });
  assert.equal(result.fallback, false);
  assert.equal(result.lines.length, 1);
  const { speaker, text, lang, emotion, expression } = result.lines[0];
  assert.deepEqual({ speaker, text, lang, emotion, expression }, {
    speaker: '小夏', text: 'こんにちは', lang: 'JA', emotion: [0, 0, 0, 0, 0, 0, 0.8, 0.2], expression: '惊喜',
  });
  assert.equal(parseForPlayback('普通文字。', { mode: 'book' }).fallback, false);
});
