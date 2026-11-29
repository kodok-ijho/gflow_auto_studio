import { createHash } from "node:crypto";

const DEFAULT_MAX_RESPONSE_CHARS = 60000;
const SINGLE_FENCE_RE = /^```(?:json)?\s*([\s\S]*?)\s*```$/;

function parseAndCheckDuplicateKeys(src) {
  let i = 0;
  const len = src.length;

  function skipWs() {
    while (i < len) {
      const c = src.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13) i++;
      else break;
    }
  }

  function parseString() {
    if (src[i] !== '"') throw new Error("invalid_json_string");
    const start = i;
    i++;
    while (i < len) {
      const ch = src[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') {
        i++;
        return JSON.parse(src.slice(start, i));
      }
      if (src.charCodeAt(i) < 0x20) throw new Error("invalid_control_char");
      i++;
    }
    throw new Error("unterminated_string");
  }

  function parseObject() {
    i++; // '{'
    skipWs();
    const obj = {};
    const seen = new Set();
    if (src[i] === "}") {
      i++;
      return obj;
    }
    while (i < len) {
      skipWs();
      const key = parseString();
      if (seen.has(key)) throw new Error(`duplicate_key:${key}`);
      seen.add(key);
      skipWs();
      if (src[i] !== ":") throw new Error("expected_colon");
      i++;
      skipWs();
      obj[key] = parseValue();
      skipWs();
      if (src[i] === ",") {
        i++;
        continue;
      }
      if (src[i] === "}") {
        i++;
        return obj;
      }
      throw new Error("expected_comma_or_brace");
    }
    throw new Error("unterminated_object");
  }

  function parseArray() {
    i++; // '['
    skipWs();
    const arr = [];
    if (src[i] === "]") {
      i++;
      return arr;
    }
    while (i < len) {
      skipWs();
      arr.push(parseValue());
      skipWs();
      if (src[i] === ",") {
        i++;
        continue;
      }
      if (src[i] === "]") {
        i++;
        return arr;
      }
      throw new Error("expected_comma_or_bracket");
    }
    throw new Error("unterminated_array");
  }

  function parseLiteral() {
    if (src.startsWith("true", i)) {
      i += 4;
      return true;
    }
    if (src.startsWith("false", i)) {
      i += 5;
      return false;
    }
    if (src.startsWith("null", i)) {
      i += 4;
      return null;
    }
    const numMatch = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(src.slice(i));
    if (!numMatch) throw new Error("invalid_json_token");
    i += numMatch[0].length;
    const val = Number(numMatch[0]);
    if (!Number.isFinite(val)) throw new Error("non_json_number");
    return val;
  }

  function parseValue() {
    skipWs();
    if (i >= len) throw new Error("unexpected_eof");
    const ch = src[i];
    if (ch === "{") return parseObject();
    if (ch === "[") return parseArray();
    if (ch === '"') return parseString();
    return parseLiteral();
  }

  const value = parseValue();
  skipWs();
  if (i !== len) throw new Error("trailing_tokens");
  return value;
}

export function strictParseJsonObject(rawText, maxChars = DEFAULT_MAX_RESPONSE_CHARS) {
  if (typeof rawText !== "string") {
    throw new Error("invalid_input_type");
  }
  if (rawText.length > maxChars) {
    throw new Error("response_size");
  }
  let text = rawText.trim();
  if (text.startsWith("```")) {
    const match = SINGLE_FENCE_RE.exec(text);
    if (!match) throw new Error("invalid_fenced_json");
    if (match[1].includes("```")) throw new Error("multiple_fenced_blocks");
    text = match[1].trim();
  }
  const parsed = parseAndCheckDuplicateKeys(text);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("not_object");
  }
  return parsed;
}

function sortKeysDeep(value) {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) {
      out[key] = sortKeysDeep(value[key]);
    }
  }
  return out;
}

export function canonicalizeJson(value) {
  return JSON.stringify(sortKeysDeep(value));
}

export function sha256Canonical(value) {
  return createHash("sha256").update(canonicalizeJson(value), "utf8").digest("hex");
}
