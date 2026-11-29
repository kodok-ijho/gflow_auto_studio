import http from "node:http";
import https from "node:https";
import net from "node:net";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost", "::ffff:127.0.0.1"]);

function isLoopbackHost(host) {
  if (!host) return true;
  const cleaned = String(host).replace(/^\[|\]$/g, "").toLowerCase();
  return LOOPBACK_HOSTS.has(cleaned);
}

function extractNetHost(args) {
  const first = args[0];
  if (typeof first === "object" && first !== null) {
    if (first.path) return null; // Unix socket
    return first.host || first.hostname || "localhost";
  }
  if (typeof args[1] === "string") return args[1];
  return "localhost";
}

function extractHttpHost(input) {
  if (typeof input === "string") {
    try {
      return new URL(input).hostname;
    } catch {
      return input;
    }
  }
  if (input instanceof URL) return input.hostname;
  if (input && typeof input === "object") {
    return input.hostname || input.host?.split(":")[0] || "localhost";
  }
  return "localhost";
}

export function installNoEgressGuard() {
  const blockedAttempts = [];
  const origConnect = net.Socket.prototype.connect;
  const origHttpRequest = http.request;
  const origHttpsRequest = https.request;
  const origFetch = globalThis.fetch;

  net.Socket.prototype.connect = function guardedConnect(...args) {
    const host = extractNetHost(args);
    if (host && !isLoopbackHost(host)) {
      blockedAttempts.push({ transport: "net", target: host });
      throw new Error(`EGRESS_BLOCKED: outbound TCP connection to '${host}' is prohibited in mock/offline tests.`);
    }
    return origConnect.apply(this, args);
  };

  http.request = function guardedHttpRequest(urlOrOpts, ...rest) {
    const host = extractHttpHost(urlOrOpts);
    if (!isLoopbackHost(host)) {
      blockedAttempts.push({ transport: "http", target: host });
      throw new Error(`EGRESS_BLOCKED: outbound HTTP request to '${host}' is prohibited in mock/offline tests.`);
    }
    return origHttpRequest.call(this, urlOrOpts, ...rest);
  };

  https.request = function guardedHttpsRequest(urlOrOpts, ...rest) {
    const host = extractHttpHost(urlOrOpts);
    if (!isLoopbackHost(host)) {
      blockedAttempts.push({ transport: "https", target: host });
      throw new Error(`EGRESS_BLOCKED: outbound HTTPS request to '${host}' is prohibited in mock/offline tests.`);
    }
    return origHttpsRequest.call(this, urlOrOpts, ...rest);
  };

  if (typeof origFetch === "function") {
    globalThis.fetch = async function guardedFetch(input, init) {
      const target = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url ?? "";
      const host = extractHttpHost(target);
      if (!isLoopbackHost(host)) {
        blockedAttempts.push({ transport: "fetch", target: host });
        throw new Error(`EGRESS_BLOCKED: outbound fetch to '${host}' is prohibited in mock/offline tests.`);
      }
      return origFetch(input, init);
    };
  }

  return {
    blockedAttempts,
    restore() {
      net.Socket.prototype.connect = origConnect;
      http.request = origHttpRequest;
      https.request = origHttpsRequest;
      if (typeof origFetch === "function") {
        globalThis.fetch = origFetch;
      }
    }
  };
}
