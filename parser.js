export const demo = `[旁白|通常][0,0,0,0,0,0,0,1]|「门铃响了。」
[小夏|惊喜][0,0,0,0,0,0,0.8,0.2]|「你怎么来了？」
[林深|微笑][0.6,0,0,0,0,0,0,0.4]|「来接你。」`;
export const prompt = `对话和旁白各自独占一行，格式为 [角色名|表情][喜,怒,哀,惧,厌恶,低落,惊喜,平静]|「台词」。八项情绪用 0 到 1.4 的数字表示，不要省略。示例：\n${demo}`;
export const filters = [{ regex: '/<think>[\\s\\S]*?<\\/think>\\n?/gi', replacement: '', enabled: true }];
const clean = (s) =>
  (s || '')
    .trim()
    .replace(/^\*\*(.*)\*\*$/, '$1')
    .trim();
const galLine = (line) =>
  /^\[([^|\]]+)(?:\|([^\]]*))?\](?:\[([^\]\d][^\]]*)\])?(?:\[([\d.,\s-]+)\])?(?:\s*\|\s*[「"『](.+?)[」"』]|\s+(.+))$/u.exec(
    clean(line).replace(/\s+/g, ' '),
  );
function filterText(text, opt) {
  for (const f of opt.filters ?? filters) {
    if (f.enabled === false) continue;
    const m = /^\/(.*)\/([gimsuy]*)$/.exec(f.regex);
    if (!m) throw Error('请使用 /表达式/g 格式');
    text = text.replace(new RegExp(m[1], m[2]), f.replacement ?? '');
  }
  return text;
}
export function parse(text, opt = {}) {
  return parseFiltered(filterText(text, opt), opt);
}
function parseFiltered(text, opt) {
  const out = [];
  function add(speaker, content, lang = 'ZH', emotion = null, expression = '', display = '') {
    const chars = Array.from(content.trim());
    while (chars.length) {
      const chunk = chars.splice(0, 480).join('');
      if (chunk.trim()) out.push({ speaker, text: chunk, lang, emotion, expression, display: chars.length ? '' : display });
    }
  }
  const lines = text.replaceAll('\r', '').split('\n').map(clean);
  if (opt.mode === 'book') {
    for (const line of lines) for (const part of line.split(/(?<=[。！？!?])/u)) add('旁白', part);
    return out;
  }
  for (const [i, line] of lines.entries()) {
    const match = galLine(line);
    if (!match) continue;
    const [, speaker, look, face, raw, quoted, plain] = match;
    const vec = raw?.split(',').map(Number);
    const emotion = vec?.length === 8 && vec.every((n) => n >= 0 && n <= 1.4) ? vec : null;
    const dub = /^@VOICE-([A-Z]{2}):\s*(.+)$/i.exec(lines[i + 1] || '');
    const use = dub && dub[1].toUpperCase() === opt.lang;
    const content = quoted || plain.replace(/^[「"『](.*)[」"』]$/, '$1');
    const voice = use ? dub[2] : content;
    add(
      speaker.trim(),
      voice,
      use ? opt.lang : 'ZH',
      emotion,
      face || look?.split('|').at(-1) || '',
      Array.from(voice).length <= 480 ? line.replace(/\s+/g, ' ') : '',
    );
  }
  return out;
}

export function parseForPlayback(text, opt = {}) {
  const filtered = filterText(text, opt);
  const lines = parseFiltered(filtered, opt);
  if (lines.length || opt.mode === 'book') return { lines, fallback: false };
  const prose = filtered
    .replace(/^\s*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\s*\1[ \t]*$|(?![\s\S]))/gm, '')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<(think|analysis|script|style|details|pre)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
    .split(/\r?\n/).filter((line) => !/^\s*(?:@VOICE-|<|\[.+?\]\s*(?:\[|\|)|[-*_]{3,}\s*$)/i.test(line))
    .join('\n');
  const narrated = parseFiltered(prose, { mode: 'book' });
  return { lines: narrated, fallback: narrated.length > 0 };
}

export function inlineMatches(text, blocks, opt) {
  const lines = parse(text, opt);
  const normalize = (s) => clean(s).replace(/\s+/g, ' ');
  const source = new Map(), rendered = new Map();
  const collect = (map, key, i) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(i);
  };
  lines.forEach((line, i) => collect(source, line.display, i));
  blocks.forEach((block, i) => collect(rendered, normalize(block), i));
  return [...source].flatMap(([key, indices]) => {
    const matches = rendered.get(key);
    // Ambiguous or transformed markup falls back to playback from the message list.
    return matches?.length === indices.length
      ? matches.map((block, i) => ({ block, index: indices[i] }))
      : [];
  });
}
