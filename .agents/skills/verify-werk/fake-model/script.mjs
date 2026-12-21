// The fake model's script format: a list of turns, one per model response. See SKILL.md, "Model scripts".

const TURN_KEYS = new Set([
  'expect',
  'say',
  'tools',
  'reasoning',
  'error',
  'hang',
  'usage',
  'chunkDelayMs',
  'firstTokenDelayMs',
]);

/** Checks a script; returns a list of problems, empty when it's fine. */
export function validateScript(script) {
  const problems = [];

  if (!script || typeof script !== 'object' || !Array.isArray(script.turns))
    return ['a script is an object with a "turns" array'];

  script.turns.forEach((turn, i) => {
    const at = `turns[${i}]`;

    if (!turn || typeof turn !== 'object') {
      problems.push(`${at}: not an object`);

      return;
    }

    for (const key of Object.keys(turn))
      if (!TURN_KEYS.has(key)) problems.push(`${at}: unknown key "${key}"`);

    if (
      turn.say === undefined &&
      turn.tools === undefined &&
      turn.error === undefined &&
      !turn.hang
    )
      problems.push(`${at}: needs "say", "tools", "error" or "hang"`);

    for (const key of ['expect', 'say', 'reasoning'])
      if (turn[key] !== undefined && typeof turn[key] !== 'string')
        problems.push(`${at}.${key}: must be a string`);

    if (turn.tools !== undefined) {
      if (!Array.isArray(turn.tools))
        problems.push(`${at}.tools: must be an array`);
      else
        turn.tools.forEach((t, j) => {
          if (!t || typeof t.name !== 'string')
            problems.push(`${at}.tools[${j}]: needs a "name"`);
          if (t?.args !== undefined && (typeof t.args !== 'object' || !t.args))
            problems.push(`${at}.tools[${j}].args: must be an object`);
        });
    }

    if (
      turn.error !== undefined &&
      (typeof turn.error !== 'object' ||
        !Number.isInteger(turn.error.status) ||
        turn.error.status < 400)
    )
      problems.push(`${at}.error: needs {status: 4xx|5xx, message}`);

    for (const key of ['chunkDelayMs', 'firstTokenDelayMs'])
      if (
        turn[key] !== undefined &&
        (!Number.isFinite(turn[key]) || turn[key] < 0)
      )
        problems.push(`${at}.${key}: must be a number ≥ 0`);
  });

  return problems;
}

/** Whether `text` satisfies an `expect`: a substring, or a /regex/flags. */
export function matchesExpect(expect, text) {
  const re = /^\/(.*)\/([a-z]*)$/s.exec(expect);

  if (re) return new RegExp(re[1], re[2]).test(text);

  return text.includes(expect);
}

/** Text of a Chat Completions message's content, whether a string or a list of parts. */
export function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    return content
      .map(p => (typeof p === 'string' ? p : (p?.text ?? '')))
      .join('');

  return '';
}

/**
 * Where a request's images are: `images` sent as image parts, `imagesInText` that reached the model as text inside a
 * tool or other message (a data URL, base64 PNG/JPEG, or bytes as a JSON object of numbers), `leftOut` images the app
 * swapped for a note to save room, and the request's size.
 */
export function imageShape(messages = []) {
  let images = 0;
  let imagesInText = 0;
  const BYTES_AS_TEXT =
    /data:image\/|iVBORw0KGgo|\/9j\/4|"mediaType":"image\/[a-z]+","data":\{"type":"data"/g;

  for (const m of messages) {
    if (Array.isArray(m.content))
      for (const p of m.content) {
        if (p?.type === 'image_url') images++;
        else
          imagesInText += (contentText([p]).match(BYTES_AS_TEXT) ?? []).length;
      }
    else
      imagesInText += (contentText(m.content).match(BYTES_AS_TEXT) ?? [])
        .length;
  }

  const text = JSON.stringify(messages);
  const leftOut = (text.match(/is left out to save room/g) ?? []).length;

  return {images, imagesInText, leftOut, chars: text.length};
}

/** The message a turn answers: the last user or tool message (what the model just got). */
export function lastInput(messages = []) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];

    if (m.role === 'user' || m.role === 'tool')
      return {role: m.role, text: contentText(m.content)};
  }

  return {role: 'none', text: ''};
}

/** Splits text into small chunks, the way a model streams it. */
export function chunks(text, size = 12) {
  const out = [];

  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));

  return out;
}

/**
 * A minimal value that satisfies a JSON schema: what `fake-small` answers when asked for structured output.
 * Strings become `fallback`, so titles and summaries read as fake.
 */
export function valueFor(schema, fallback = 'Fake title', depth = 0) {
  if (!schema || typeof schema !== 'object' || depth > 8) return null;
  if (schema.const !== undefined) return schema.const;
  if (Array.isArray(schema.enum)) return schema.enum[0];
  if (schema.default !== undefined) return schema.default;

  for (const key of ['anyOf', 'oneOf', 'allOf'])
    if (Array.isArray(schema[key]) && schema[key].length) {
      const pick =
        schema[key].find(s => s?.type && s.type !== 'null') ?? schema[key][0];

      return valueFor(pick, fallback, depth + 1);
    }

  const type = Array.isArray(schema.type)
    ? (schema.type.find(t => t !== 'null') ?? 'null')
    : schema.type;

  switch (type) {
    case 'object': {
      const out = {};
      const props = schema.properties ?? {};

      for (const key of schema.required ?? Object.keys(props))
        out[key] = valueFor(props[key], fallback, depth + 1);

      return out;
    }

    case 'array': {
      const min = schema.minItems ?? 0;

      return Array.from({length: min}, () =>
        valueFor(schema.items, fallback, depth + 1),
      );
    }

    case 'string':
      return fallback;
    case 'integer':
    case 'number':
      return schema.minimum ?? 0;
    case 'boolean':
      return false;
    case 'null':
      return null;
    default:
      return schema.properties
        ? valueFor({...schema, type: 'object'}, fallback, depth)
        : fallback;
  }
}
