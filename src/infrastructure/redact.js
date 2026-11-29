const SENSITIVE_KEY_PATTERN = /^(authorization|cookie|set-cookie|x-flow-token|x-api-key|api[_-]?key|token|secret|password|passwd|credential|oauth)$/i;

const STRING_REDACTION_RULES = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTED]"],
  [/\b(?:sk|pk)-[A-Za-z0-9_-]{12,}\b/g, "[REDACTED]"],
  [/\bAIza[0-9A-Za-z_-]{16,}\b/g, "[REDACTED]"],
  [/\bya29\.[0-9A-Za-z_-]{16,}\b/g, "[REDACTED]"],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[REDACTED]"],
  [/([?&](?:X-Goog-Signature|Signature|token|key|auth|cookie|access_token|api_key)=)[^&#\s]+/gi, "$1[REDACTED]"],
  [/\b(?:SID|HSID|SSID|APISID|SAPISID|__Secure-1PSID)=[^;\s]+/g, "[REDACTED]"]
];

function redactString(value) {
  let result = value;
  for (const [pattern, replacement] of STRING_REDACTION_RULES) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

export function redactSensitive(input, seen = new WeakSet()) {
  if (input === null || input === undefined) return input;
  if (typeof input === "string") return redactString(input);
  if (typeof input !== "object") return input;
  if (seen.has(input)) return "[Circular]";
  seen.add(input);

  if (Array.isArray(input)) {
    return input.map((item) => redactSensitive(item, seen));
  }

  const out = {};
  for (const [key, val] of Object.entries(input)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      out[key] = "[REDACTED]";
    } else {
      out[key] = redactSensitive(val, seen);
    }
  }
  return out;
}
