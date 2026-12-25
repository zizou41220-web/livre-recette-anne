// Supabase Edge Function : recipe-proxy
// Rôle :
// 1. Protéger la clé API Google Gemini côté serveur (Secret GEMINI_API_KEY).
// 2. Télécharger le HTML et les images des sites de recettes sans blocage CORS (avec protection SSRF & anti-OOM).

const ALLOWED_ORIGINS = new Set([
  "https://zizou41220-web.github.io",
  "http://localhost:8080",
  "http://127.0.0.1:8080",
]);

const GEMINI_PRIORITY_MODELS = [
  "gemini-3.8-flash",
  "gemini-3.5-flash",
  "gemini-3.1-flash-lite",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
];

const ALLOWED_IMAGE_MIMES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
  "image/bmp",
]);

const MAX_HTML_BYTES = 300 * 1024; // 300 Ko max pour HTML
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 Mo max pour une image
const MAX_VISION_PAGES = 6;
const MAX_VISION_TOTAL_BASE64_BYTES = 4 * 1024 * 1024; // 4 Mo cumulés

// Cache mémoire dans l'isolate Deno pour éviter de répéter les 404 ou erreurs thinkingConfig
let cachedWorkingModel: string | null = null;
const modelsWithoutThinkingConfig = new Set<string>();

function buildCorsHeaders(req: Request): { headers: Record<string, string>; originAllowed: boolean } {
  const origin = (req.headers.get("origin") || "").trim();
  const base: Record<string, string> = {
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };

  if (!origin) {
    return { headers: base, originAllowed: true };
  }

  if (ALLOWED_ORIGINS.has(origin)) {
    return {
      headers: {
        ...base,
        "Access-Control-Allow-Origin": origin,
      },
      originAllowed: true,
    };
  }

  return { headers: base, originAllowed: false };
}

function jsonResponse(
  body: Record<string, unknown>,
  status = 200,
  corsHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const c = Number(m[3]);
  const d = Number(m[4]);
  if (a > 255 || b > 255 || c > 255 || d > 255) return true;

  return (
    a === 0 ||
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64.0.0/10
    a === 127 || // Loopback
    (a === 169 && b === 254) || // Link-local / Cloud metadata
    (a === 172 && b >= 16 && b <= 31) || // RFC 1918
    (a === 192 && b === 0 && c === 0) || // IETF protocol assignments
    (a === 192 && b === 0 && c === 2) || // TEST-NET-1
    (a === 192 && b === 168) || // RFC 1918
    (a === 198 && (b === 18 || b === 19)) || // Benchmarking
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a >= 224 // Multicast & Reserved
  );
}

function parseIpv6ToGroups(rawIp: string): number[] | null {
  let ip = rawIp.trim().toLowerCase();
  if (ip.startsWith("[") && ip.endsWith("]")) {
    ip = ip.slice(1, -1);
  }
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx !== -1) {
    ip = ip.slice(0, zoneIdx);
  }
  if (!ip || !ip.includes(":")) return null;

  // Convertir éventuelle fin IPv4 (ex: ::ffff:127.0.0.1) en deux groupes hex
  const lastColon = ip.lastIndexOf(":");
  const tail = ip.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = tail.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!v4) return null;
    const octets = [Number(v4[1]), Number(v4[2]), Number(v4[3]), Number(v4[4])];
    if (octets.some((n) => n > 255)) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = ip.split("::");
  if (doubleColonParts.length > 2) return null;

  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(":");
    const nums: number[] = [];
    for (const tok of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
      nums.push(parseInt(tok, 16));
    }
    return nums;
  };

  if (doubleColonParts.length === 2) {
    const left = parsePart(doubleColonParts[0]);
    const right = parsePart(doubleColonParts[1]);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    return [...left, ...new Array(missing).fill(0), ...right];
  }

  const all = parsePart(ip);
  if (!all || all.length !== 8) return null;
  return all;
}

function isPrivateOrReservedIpv6(rawIp: string): boolean {
  const g = parseIpv6ToGroups(rawIp);
  if (!g) return true; // IPv6 invalide -> bloquer par sécurité

  const isAllZero = g.every((x) => x === 0);
  if (isAllZero) return true; // ::

  const isLoopback = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 &&
    g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 1;
  if (isLoopback) return true; // ::1

  // fc00::/7 (inclut fc00:: et fd00::/8 ULA)
  if ((g[0] & 0xfe00) === 0xfc00) return true;

  // fe80::/10 (link-local) et fec0::/10 (deprecated site-local)
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true;

  // ff00::/8 (multicast)
  if ((g[0] & 0xff00) === 0xff00) return true;

  // 2001:db8::/32 (documentation)
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true;

  // ::ffff:0:0/96 (IPv4-mapped IPv6) -> bloquer systématiquement
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    return true;
  }

  // ::/96 IPv4-compatible ou 64:ff9b::/96 NAT64 -> vérifier l'IPv4 embarquée
  const isV4Compat = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
  const isNat64 = g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
  if (isV4Compat || isNat64) {
    const embeddedIp = `${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`;
    if (isPrivateOrReservedIpv4(embeddedIp)) return true;
  }

  return false;
}

/**
 * Protection SSRF : n'autorise que les URLs HTTP(S) publiques
 */
function isSafePublicUrl(rawUrl: string): { safe: boolean; url?: URL; reason?: string } {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { safe: false, reason: "Protocole non autorisé (HTTP/HTTPS uniquement)." };
    }
    if (parsed.username || parsed.password) {
      return { safe: false, reason: "Identifiants dans l'URL non autorisés." };
    }

    const rawHost = parsed.hostname.toLowerCase();
    if (!rawHost) {
      return { safe: false, reason: "Nom d'hôte invalide." };
    }

    // Bloquer les FQDN avec point final (ex: localhost., metadata.google.internal.)
    if (rawHost.endsWith(".")) {
      return { safe: false, reason: "Nom d'hôte avec point final interdit." };
    }

    const host = rawHost.replace(/^\[|\]$/g, "");

    if (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host === "0.0.0.0" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      host.endsWith(".home.arpa")
    ) {
      return { safe: false, reason: "Adresse locale ou interne interdite." };
    }

    if (host.includes(":")) {
      if (isPrivateOrReservedIpv6(host)) {
        return { safe: false, reason: "Adresse IPv6 privée ou réservée interdite." };
      }
      return { safe: true, url: parsed };
    }

    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
      if (isPrivateOrReservedIpv4(host)) {
        return { safe: false, reason: "Plage IP privée ou réservée interdite." };
      }
      return { safe: true, url: parsed };
    }

    // Rejeter les adresses IP entières/hexadécimales non normalisées éventuelles
    if (/^(0x[0-9a-f]+|\d+)$/i.test(host)) {
      return { safe: false, reason: "Format d'hôte numérique interdit." };
    }

    return { safe: true, url: parsed };
  } catch {
    return { safe: false, reason: "URL malformée." };
  }
}

/**
 * Vérification DNS best-effort pour bloquer les noms de domaine résolvant vers une IP privée
 */
async function verifyHostDnsPublic(urlObj: URL): Promise<{ safe: boolean; reason?: string }> {
  const host = urlObj.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  // Déjà vérifié comme IP littérale par isSafePublicUrl
  if (host.includes(":") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    return { safe: true };
  }

  if (typeof Deno === "undefined" || typeof Deno.resolveDns !== "function") {
    return { safe: true };
  }

  const [v4Res, v6Res] = await Promise.allSettled([
    Deno.resolveDns(host, "A"),
    Deno.resolveDns(host, "AAAA"),
  ]);

  if (v4Res.status === "fulfilled" && Array.isArray(v4Res.value)) {
    for (const ip of v4Res.value) {
      if (isPrivateOrReservedIpv4(String(ip))) {
        return { safe: false, reason: "Domaine résolvant vers une IP privée interdite." };
      }
    }
  }

  if (v6Res.status === "fulfilled" && Array.isArray(v6Res.value)) {
    for (const ip of v6Res.value) {
      if (isPrivateOrReservedIpv6(String(ip))) {
        return { safe: false, reason: "Domaine résolvant vers une IPv6 privée interdite." };
      }
    }
  }

  return { safe: true };
}

interface SafeFetchResult {
  ok: true;
  response: Response;
  finalUrl: string;
  releaseTimer: () => void;
}

interface SafeFetchError {
  ok: false;
  status: number;
  code: string;
  error: string;
}

/**
 * Effectue un GET HTTP en suivant manuellement au maximum 3 redirections,
 * avec re-validation SSRF + DNS à chaque saut.
 */
async function fetchWithSafeRedirects(
  rawUrl: string,
  headers: Record<string, string>,
  timeoutMs: number,
  maxRedirects = 3
): Promise<SafeFetchResult | SafeFetchError> {
  const initialCheck = isSafePublicUrl(rawUrl);
  if (!initialCheck.safe || !initialCheck.url) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_URL",
      error: initialCheck.reason || "URL invalide.",
    };
  }

  const initialDns = await verifyHostDnsPublic(initialCheck.url);
  if (!initialDns.safe) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_URL",
      error: initialDns.reason || "Adresse résolue interdite.",
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let currentUrl = initialCheck.url;

  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const res = await fetch(currentUrl.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers,
      });

      const isRedirect = res.status === 301 || res.status === 302 || res.status === 303 ||
        res.status === 307 || res.status === 308;

      if (!isRedirect) {
        return {
          ok: true,
          response: res,
          finalUrl: currentUrl.toString(),
          releaseTimer: () => clearTimeout(timer),
        };
      }

      // Libérer le flux de la réponse de redirection
      await res.body?.cancel().catch(() => { });

      const location = res.headers.get("location");
      if (!location) {
        clearTimeout(timer);
        return { ok: false, status: 502, code: "SITE_BLOCKED", error: "Redirection sans en-tête Location." };
      }

      if (hop === maxRedirects) {
        clearTimeout(timer);
        return { ok: false, status: 502, code: "SITE_BLOCKED", error: "Trop de redirections suivies." };
      }

      let nextAbsolute: string;
      try {
        nextAbsolute = new URL(location, currentUrl).toString();
      } catch {
        clearTimeout(timer);
        return { ok: false, status: 400, code: "INVALID_URL", error: "URL de redirection invalide." };
      }

      const nextCheck = isSafePublicUrl(nextAbsolute);
      if (!nextCheck.safe || !nextCheck.url) {
        clearTimeout(timer);
        return {
          ok: false,
          status: 400,
          code: "INVALID_URL",
          error: nextCheck.reason || "Redirection vers une adresse interdite.",
        };
      }

      const nextDns = await verifyHostDnsPublic(nextCheck.url);
      if (!nextDns.safe) {
        clearTimeout(timer);
        return {
          ok: false,
          status: 400,
          code: "INVALID_URL",
          error: nextDns.reason || "Redirection DNS vers une adresse privée interdite.",
        };
      }

      currentUrl = nextCheck.url;
    }

    clearTimeout(timer);
    return { ok: false, status: 502, code: "SITE_BLOCKED", error: "Trop de redirections." };
  } catch (err) {
    clearTimeout(timer);
    const isAbort = err instanceof Error && err.name === "AbortError";
    return {
      ok: false,
      status: isAbort ? 504 : 502,
      code: isAbort ? "TIMEOUT" : "SITE_BLOCKED",
      error: isAbort ? "Le site met trop de temps à répondre." : "Impossible d'accéder au site distant.",
    };
  }
}

/**
 * Lit un flux Response en streaming avec plafond strict en octets (anti-OOM).
 * Si truncate === true, coupe proprement à maxBytes ; sinon signale exceeded = true.
 */
async function readResponseBytesWithLimit(
  res: Response,
  maxBytes: number,
  truncate: boolean
): Promise<{ bytes: Uint8Array; exceeded: boolean }> {
  if (!res.body) {
    return { bytes: new Uint8Array(0), exceeded: false };
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      if (total + value.byteLength > maxBytes) {
        if (truncate) {
          const remaining = maxBytes - total;
          if (remaining > 0) {
            chunks.push(value.subarray(0, remaining));
            total += remaining;
          }
          await reader.cancel().catch(() => { });
          break;
        } else {
          await reader.cancel().catch(() => { });
          return { bytes: new Uint8Array(0), exceeded: true };
        }
      }

      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes: merged, exceeded: false };
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function parseGeminiJson(rawText: string): unknown {
  let clean = rawText.trim();
  if (clean.startsWith("```")) {
    clean = clean.replace(/^```(json)?\n?/i, "").replace(/\n?```$/, "").trim();
  }
  return JSON.parse(clean);
}

interface GeminiServerResult {
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  model?: string;
  text?: string;
}

async function fetchAvailableFlashModelsServer(apiKey: string, timeoutMs = 4000): Promise<string[]> {
  if (timeoutMs < 800) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`, {
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return [];
    const data = await res.json();
    const models: string[] = [];
    for (const m of data?.models || []) {
      const methods = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
      if (!methods.includes("generateContent")) continue;
      const name = String(m?.name || "").replace(/^models\//, "");
      if (name && name.includes("gemini") && name.includes("flash") && !name.includes("2.0")) {
        models.push(name);
      }
    }
    return models;
  } catch {
    clearTimeout(timer);
    return [];
  }
}

function extractGeminiText(data: unknown): string {
  const parts = (data as { candidates?: Array<{ content?: { parts?: Array<{ text?: unknown; thought?: boolean }> } }> })
    ?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return "";
  return parts
    .filter((p) => !p?.thought && typeof p?.text === "string")
    .map((p) => p.text as string)
    .join("")
    .trim();
}

async function callGeminiServer(
  apiKey: string,
  payload: Record<string, unknown>,
  totalTimeoutMs: number
): Promise<GeminiServerResult> {
  const deadline = Date.now() + totalTimeoutMs;

  const orderedInitialModels = cachedWorkingModel
    ? [cachedWorkingModel, ...GEMINI_PRIORITY_MODELS.filter((m) => m !== cachedWorkingModel)]
    : [...GEMINI_PRIORITY_MODELS];

  const tryModels = async (models: string[]) => {
    let lastStatus = 502;
    let lastCode = "GEMINI_ERROR";
    let lastError = "Impossible de joindre Google Gemini.";
    let sawNotFound = false;

    for (const model of models) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 800) {
        lastStatus = 504;
        lastCode = "TIMEOUT";
        lastError = "Délai dépassé lors de la communication avec Gemini.";
        break;
      }

      // Partager le budget global équitablement (jusqu'à 18s par modèle pour gemini-vision 36s,
      // 9s pour gemini-test 18s, 13s pour gemini-web/suggest 26s) afin de garder du temps au repli rapide
      const perModelCap = Math.min(18000, Math.max(8000, Math.floor(totalTimeoutMs / 2)));
      const perModelMs = Math.min(remainingMs, perModelCap);
      const modelStart = Date.now();

      // Désactiver le budget de réflexion interne sur les modèles 2.5 pour des réponses en ~1-2s (évite les 504)
      const useThinkingZero = model.startsWith("gemini-2.5-") && !modelsWithoutThinkingConfig.has(model);

      const sendOnce = async (withThinkingZero: boolean): Promise<{ ok: true; text: string } | { ok: false; status: number; msg: string; aborted: boolean; networkError: boolean }> => {
        const attemptRemaining = Math.min(deadline - Date.now(), Math.max(1000, perModelMs - (Date.now() - modelStart)));
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), attemptRemaining);

        const baseGenConfig = (payload.generationConfig && typeof payload.generationConfig === "object")
          ? { ...(payload.generationConfig as Record<string, unknown>) }
          : {};
        if (withThinkingZero) {
          baseGenConfig.thinkingConfig = { thinkingBudget: 0 };
        }
        const modelPayload = Object.keys(baseGenConfig).length > 0
          ? { ...payload, generationConfig: baseGenConfig }
          : payload;

        try {
          const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
          const res = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: controller.signal,
            body: JSON.stringify(modelPayload),
          });
          clearTimeout(timer);

          if (res.ok) {
            const data = await res.json();
            const text = extractGeminiText(data);
            if (!text) {
              return { ok: false, status: 502, msg: "Réponse vide de Google Gemini.", aborted: false, networkError: false };
            }
            return { ok: true, text };
          }

          const errData = await res.json().catch(() => ({}));
          const msg = String(errData?.error?.message || `Erreur HTTP ${res.status}`);
          return { ok: false, status: res.status, msg, aborted: false, networkError: false };
        } catch (err) {
          clearTimeout(timer);
          const isAbort = err instanceof Error && err.name === "AbortError";
          return {
            ok: false,
            status: isAbort ? 504 : 502,
            msg: isAbort
              ? "Délai dépassé lors de la communication avec Gemini."
              : (err instanceof Error ? err.message : "Erreur réseau Gemini."),
            aborted: isAbort,
            networkError: !isAbort,
          };
        }
      };

      let attempt = await sendOnce(useThinkingZero);

      // Repli propre sans thinkingConfig si le modèle rejette ce champ en HTTP 400
      if (!attempt.ok && useThinkingZero && attempt.status === 400 && deadline - Date.now() > 1500) {
        modelsWithoutThinkingConfig.add(model);
        attempt = await sendOnce(false);
      }

      if (attempt.ok) {
        cachedWorkingModel = model;
        return { result: { ok: true, status: 200, model, text: attempt.text }, sawNotFound };
      }

      lastStatus = attempt.status;
      lastError = attempt.msg;

      if (attempt.aborted) {
        lastCode = "TIMEOUT";
        // Continuer sur le modèle suivant s'il reste du budget global (ex: gemini-2.5-flash-lite)
        if (deadline - Date.now() <= 2000) break;
        continue;
      }
      if (attempt.networkError) {
        lastCode = "NETWORK_ERROR";
        continue;
      }
      if (attempt.status === 502 && attempt.msg === "Réponse vide de Google Gemini.") {
        lastCode = "EMPTY_RESPONSE";
        continue;
      }
      if (attempt.status === 401 || attempt.status === 403 || /API key/i.test(attempt.msg)) {
        return { result: { ok: false, status: attempt.status, code: "INVALID_KEY", error: attempt.msg }, sawNotFound };
      }
      if (attempt.status === 429 || /quota|rate limit|resource_exhausted/i.test(attempt.msg)) {
        return { result: { ok: false, status: 429, code: "QUOTA_EXCEEDED", error: attempt.msg }, sawNotFound };
      }
      if (attempt.status === 413) {
        return { result: { ok: false, status: 413, code: "PAYLOAD_TOO_LARGE", error: attempt.msg }, sawNotFound };
      }
      if (attempt.status === 404 || /no longer available|not found/i.test(attempt.msg)) {
        if (cachedWorkingModel === model) {
          cachedWorkingModel = null;
        }
        lastCode = "MODEL_UNAVAILABLE";
        sawNotFound = true;
        continue; // Tester le modèle suivant dans le budget restant
      }
    }

    return { result: { ok: false, status: lastStatus, code: lastCode, error: lastError }, sawNotFound };
  };

  const firstAttempt = await tryModels(orderedInitialModels);
  if (firstAttempt.result.ok || !firstAttempt.sawNotFound) {
    return firstAttempt.result;
  }

  const remainingForDiscovery = deadline - Date.now();
  if (remainingForDiscovery <= 2000) {
    return firstAttempt.result;
  }

  const discovered = (await fetchAvailableFlashModelsServer(apiKey, Math.min(4000, remainingForDiscovery - 1000)))
    .filter((m) => !orderedInitialModels.includes(m));
  if (discovered.length === 0) {
    return firstAttempt.result;
  }

  const secondAttempt = await tryModels(discovered);
  return secondAttempt.result;
}

Deno.serve(async (req: Request) => {
  const { headers: corsHeaders, originAllowed } = buildCorsHeaders(req);

  if (req.method === "OPTIONS") {
    if (!originAllowed) {
      return new Response(null, { status: 403, headers: corsHeaders });
    }
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  if (!originAllowed) {
    return jsonResponse(
      { ok: false, status: 403, code: "ORIGIN_NOT_ALLOWED", error: "Origine non autorisée." },
      403,
      corsHeaders
    );
  }

  if (req.method !== "POST") {
    return jsonResponse(
      { ok: false, status: 405, code: "METHOD_NOT_ALLOWED", error: "Méthode POST requise." },
      405,
      corsHeaders
    );
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return jsonResponse(
      { ok: false, status: 400, code: "BAD_JSON", error: "Corps JSON invalide." },
      400,
      corsHeaders
    );
  }

  const action = String(body.action || "");
  const serverGeminiKey = (Deno.env.get("GEMINI_API_KEY") || "").trim();

  // 1. Health check
  if (action === "health") {
    return jsonResponse(
      {
        ok: true,
        mode: "edge",
        version: "v26",
        hasGeminiKey: Boolean(serverGeminiKey),
      },
      200,
      corsHeaders
    );
  }

  // 2. Téléchargement HTML sans CORS (anti-SSRF + streaming plafonné à 300 Ko)
  if (action === "fetch-url") {
    const rawUrl = String(body.url || "");
    const fetched = await fetchWithSafeRedirects(
      rawUrl,
      {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.5",
      },
      8000,
      3
    );

    if (!fetched.ok) {
      return jsonResponse(
        { ok: false, status: fetched.status, code: fetched.code, error: fetched.error },
        fetched.status,
        corsHeaders
      );
    }

    const res = fetched.response;
    try {
      if (!res.ok) {
        await res.body?.cancel().catch(() => { });
        return jsonResponse(
          {
            ok: false,
            status: res.status,
            code: "SITE_BLOCKED",
            error: `Le site a répondu avec le code HTTP ${res.status}.`,
          },
          res.status >= 400 ? res.status : 502,
          corsHeaders
        );
      }

      const { bytes } = await readResponseBytesWithLimit(res, MAX_HTML_BYTES, true);
      const html = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      return jsonResponse(
        {
          ok: true,
          html,
          finalUrl: fetched.finalUrl,
        },
        200,
        corsHeaders
      );
    } catch (err) {
      const isAbort = err instanceof Error && err.name === "AbortError";
      return jsonResponse(
        {
          ok: false,
          status: isAbort ? 504 : 502,
          code: isAbort ? "TIMEOUT" : "SITE_BLOCKED",
          error: isAbort ? "Le site met trop de temps à transmettre la page." : "Erreur lors de la lecture de la page distante.",
        },
        isAbort ? 504 : 502,
        corsHeaders
      );
    } finally {
      fetched.releaseTimer();
    }
  }

  // 3. Téléchargement d'image sans CORS (<= 5 Mo en streaming, sans SVG)
  if (action === "fetch-image") {
    const rawUrl = String(body.url || "");
    const fetched = await fetchWithSafeRedirects(
      rawUrl,
      {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Accept": "image/avif,image/webp,image/apng,image/jpeg,image/png,*/*;q=0.8",
      },
      6000,
      3
    );

    if (!fetched.ok) {
      return jsonResponse(
        {
          ok: false,
          status: fetched.status,
          code: fetched.code === "SITE_BLOCKED" ? "IMAGE_FETCH_FAILED" : fetched.code,
          error: fetched.error,
        },
        fetched.status,
        corsHeaders
      );
    }

    const res = fetched.response;
    try {
      if (!res.ok) {
        await res.body?.cancel().catch(() => { });
        return jsonResponse(
          { ok: false, status: res.status, code: "IMAGE_FETCH_FAILED", error: `HTTP ${res.status}` },
          502,
          corsHeaders
        );
      }

      const contentType = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (!ALLOWED_IMAGE_MIMES.has(contentType)) {
        await res.body?.cancel().catch(() => { });
        return jsonResponse(
          { ok: false, status: 415, code: "NOT_AN_IMAGE", error: "Type d'image non supporté ou non autorisé." },
          415,
          corsHeaders
        );
      }

      const declaredLen = Number(res.headers.get("content-length") || "0");
      if (Number.isFinite(declaredLen) && declaredLen > MAX_IMAGE_BYTES) {
        await res.body?.cancel().catch(() => { });
        return jsonResponse(
          { ok: false, status: 413, code: "PAYLOAD_TOO_LARGE", error: "Image supérieure à 5 Mo." },
          413,
          corsHeaders
        );
      }

      const { bytes, exceeded } = await readResponseBytesWithLimit(res, MAX_IMAGE_BYTES, false);
      if (exceeded) {
        return jsonResponse(
          { ok: false, status: 413, code: "PAYLOAD_TOO_LARGE", error: "Image supérieure à 5 Mo." },
          413,
          corsHeaders
        );
      }

      const b64 = uint8ToBase64(bytes);
      const dataUrl = `data:${contentType};base64,${b64}`;
      return jsonResponse({ ok: true, dataUrl, mimeType: contentType }, 200, corsHeaders);
    } catch (err) {
      const isAbort = err instanceof Error && err.name === "AbortError";
      return jsonResponse(
        {
          ok: false,
          status: isAbort ? 504 : 502,
          code: isAbort ? "TIMEOUT" : "IMAGE_FETCH_FAILED",
          error: isAbort ? "Délai dépassé lors du téléchargement de l'image." : "Échec récupération image.",
        },
        isAbort ? 504 : 502,
        corsHeaders
      );
    } finally {
      fetched.releaseTimer();
    }
  }

  // Vérifier la présence du secret serveur pour toutes les actions Gemini
  if (!serverGeminiKey) {
    return jsonResponse(
      {
        ok: false,
        status: 503,
        code: "SERVER_KEY_MISSING",
        error: "Le secret GEMINI_API_KEY n'est pas configuré sur la fonction Supabase.",
      },
      503,
      corsHeaders
    );
  }

  // 4. Test de la clé Gemini serveur (budget global 18s < client 20s, réponse ultra-rapide)
  if (action === "gemini-test") {
    const result = await callGeminiServer(
      serverGeminiKey,
      {
        contents: [{ parts: [{ text: "Bonjour, réponds simplement avec le mot 'FONCTIONNE'." }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 16 },
      },
      18000
    );
    if (!result.ok) {
      return jsonResponse(
        { ok: false, status: result.status, code: result.code, error: result.error },
        result.status,
        corsHeaders
      );
    }
    return jsonResponse({ ok: true, model: result.model }, 200, corsHeaders);
  }

  // 5. Extraction recette Web via Gemini (budget global 26s < client 32s, mode fidèle strict)
  if (action === "gemini-web") {
    const webUrl = String(body.webUrl || "").slice(0, 1000);
    const htmlSnippet = String(body.htmlSnippet || "").slice(0, 12000).trim();
    const rawPortions = Number(body.targetPortions);
    const targetPortions = Number.isFinite(rawPortions) && rawPortions > 0
      ? Math.min(24, Math.max(1, Math.round(rawPortions)))
      : 0;

    if (htmlSnippet.length < 180) {
      return jsonResponse(
        {
          ok: false,
          status: 422,
          code: "NO_RECIPE_FOUND",
          error: "Contenu de la page insuffisant ou bloqué : impossible d'extraire la recette fidèlement.",
        },
        422,
        corsHeaders
      );
    }

    const portionsInstruction = targetPortions > 0
      ? `Adapte proportionnellement les quantités des ingrédients pour exactement ${targetPortions} personne(s), et indique "servings": ${targetPortions}.`
      : `Conserve STRICTEMENT les quantités et le nombre de personnes d'origine tels qu'écrits dans le texte ("servings": null si non précisé).`;

    const promptText = `Tu es un extracteur LITTÉRAL strict de recettes de cuisine en français.
Source : ${webUrl}

Texte réel extrait de la page :
"""
${htmlSnippet}
"""

RÈGLES ABSOLUES (FIDÉLITÉ 100 %) :
1. Extrais UNIQUEMENT la recette réellement présente dans le texte ci-dessus, en recopiant fidèlement le titre exact, chaque ingrédient avec sa quantité/unité exacte et chaque étape exacte dans l'ordre.
2. ${portionsInstruction}
3. INTERDICTION ABSOLUE d'inventer, d'ajouter, de supprimer, de compléter ou d'utiliser ta mémoire/tes connaissances culinaires à partir de l'URL si un élément est manquant.
4. Si le texte ne contient PAS une vraie recette exploitable (ex: page bloquée, bandeau cookies, page d'accueil, erreur), réponds UNIQUEMENT : {"found": false, "reason": "Recette absente ou bloquée dans le contenu reçu."}.

Réponds STRICTEMENT avec un JSON valide (sans markdown ni texte autour) :
{
  "found": true,
  "title": "Nom exact de la recette",
  "type": "entree" | "plat" | "dessert" | "boisson",
  "servings": ${targetPortions > 0 ? targetPortions : "null"},
  "keywords": ["mot-clé tiré du texte"],
  "ingredients": [
    "Ingrédient exact tel qu'écrit"
  ],
  "instructions": [
    "Étape exacte telle qu'écrite"
  ],
  "imageUrl": "URL de l'image si repérée dans l'extrait, sinon null"
}`;

    const result = await callGeminiServer(
      serverGeminiKey,
      {
        contents: [{ parts: [{ text: promptText }] }],
        generationConfig: {
          temperature: 0,
          response_mime_type: "application/json",
        },
      },
      26000
    );

    if (!result.ok || !result.text) {
      return jsonResponse(
        { ok: false, status: result.status, code: result.code, error: result.error },
        result.status,
        corsHeaders
      );
    }

    try {
      const recipe = parseGeminiJson(result.text) as Record<string, unknown>;
      if (recipe && recipe.found === false) {
        return jsonResponse(
          {
            ok: false,
            status: 422,
            code: "NO_RECIPE_FOUND",
            error: String(recipe.reason || "Recette absente ou bloquée dans le contenu reçu."),
          },
          422,
          corsHeaders
        );
      }
      return jsonResponse({ ok: true, recipe, model: result.model }, 200, corsHeaders);
    } catch {
      return jsonResponse(
        { ok: false, status: 502, code: "INVALID_AI_JSON", error: "L'IA a retourné une réponse illisible." },
        502,
        corsHeaders
      );
    }
  }

  // 6. Déchiffrage manuscrit via Gemini Vision (max 6 pages, max 4 Mo cumulés, budget global 36s < client 42s)
  if (action === "gemini-vision") {
    const imagesBase64 = Array.isArray(body.imagesBase64)
      ? body.imagesBase64.filter((item): item is string => typeof item === "string" && item.length > 0)
      : [];

    if (imagesBase64.length === 0) {
      return jsonResponse(
        { ok: false, status: 400, code: "NO_IMAGES", error: "Aucune image fournie." },
        400,
        corsHeaders
      );
    }

    if (imagesBase64.length > MAX_VISION_PAGES) {
      return jsonResponse(
        {
          ok: false,
          status: 413,
          code: "PAYLOAD_TOO_LARGE",
          error: `Trop de pages (${imagesBase64.length}). Maximum ${MAX_VISION_PAGES} pages par analyse.`,
        },
        413,
        corsHeaders
      );
    }

    let totalBase64Bytes = 0;
    for (const img of imagesBase64) {
      totalBase64Bytes += img.length;
    }
    if (totalBase64Bytes > MAX_VISION_TOTAL_BASE64_BYTES) {
      return jsonResponse(
        {
          ok: false,
          status: 413,
          code: "PAYLOAD_TOO_LARGE",
          error: "Taille cumulée des images supérieure à 4 Mo. Envoyez moins de pages à la fois.",
        },
        413,
        corsHeaders
      );
    }

    const parts: Array<Record<string, unknown>> = [
      {
        text: `Tu es un outil de transcription OCR LITTÉRALE ultra-fidèle de recettes en français (recettes manuscrites, carnets de famille, livres, magazines, fiches imprimées et captures d'écran).
RÈGLES ABSOLUES (FIDÉLITÉ 100 %) :
1. Recopie EXACTEMENT mot pour mot ce qui est écrit sur l'image (ou les pages), dans le même ordre : titre exact, ingrédients avec leurs quantités et unités exactes, étapes exactes.
2. INTERDICTION ABSOLUE d'inventer, d'ajouter, de supprimer, de compléter ou de reformuler un ingrédient, une quantité, une étape, une température, un temps de cuisson ou une astuce qui ne figurent pas explicitement sur l'image.
3. Ignore uniquement les éléments d'interface inutiles sur une capture d'écran (heure, batterie, boutons, commentaires, publicités).
4. Si un mot ou un chiffre est vraiment illisible, écris exactement "[illisible]" à sa place au lieu de deviner.
5. Si le nombre de personnes n'est PAS écrit sur l'image, mets "servings": null (ne devine jamais 4).
6. Si l'image ne contient pas de texte de recette lisible, réponds UNIQUEMENT : {"found": false, "reason": "Aucun texte de recette lisible sur cette image."}.

Réponds STRICTEMENT en JSON valide (sans markdown ni texte autour) :
{
  "found": true,
  "title": "Titre exact lu sur l'image",
  "type": "entree" | "plat" | "dessert" | "boisson",
  "servings": null,
  "keywords": ["mot-clé tiré du texte"],
  "ingredients": [
    "Ingrédient exact tel qu'écrit"
  ],
  "instructions": [
    "Étape exacte telle qu'écrite"
  ]
}`,
      },
    ];

    for (const b64 of imagesBase64) {
      parts.push({
        inline_data: {
          mime_type: "image/jpeg",
          data: b64,
        },
      });
    }

    const result = await callGeminiServer(
      serverGeminiKey,
      {
        contents: [{ parts }],
        generationConfig: {
          temperature: 0,
          response_mime_type: "application/json",
        },
      },
      36000
    );

    if (!result.ok || !result.text) {
      return jsonResponse(
        { ok: false, status: result.status, code: result.code, error: result.error },
        result.status,
        corsHeaders
      );
    }

    try {
      const recipe = parseGeminiJson(result.text) as Record<string, unknown>;
      if (recipe && recipe.found === false) {
        return jsonResponse(
          {
            ok: false,
            status: 422,
            code: "NO_RECIPE_FOUND",
            error: String(recipe.reason || "Aucun texte de recette lisible sur cette image."),
          },
          422,
          corsHeaders
        );
      }
      return jsonResponse({ ok: true, recipe, model: result.model }, 200, corsHeaders);
    } catch {
      return jsonResponse(
        { ok: false, status: 502, code: "INVALID_AI_JSON", error: "L'IA n'a pas pu structurer la recette manuscrite." },
        502,
        corsHeaders
      );
    }
  }

  // 7. Suggestions de recettes personnalisées selon le carnet (budget global 26s < client 32s)
  if (action === "gemini-suggest") {
    const rawProfile = (body.profile && typeof body.profile === "object")
      ? (body.profile as Record<string, unknown>)
      : {};
    const craving = String(body.craving || "").trim().slice(0, 200);

    const counts = (rawProfile.counts && typeof rawProfile.counts === "object")
      ? (rawProfile.counts as Record<string, unknown>)
      : {};
    const totalCount = Number(rawProfile.totalCount) || 0;
    const dominantType = String(rawProfile.dominantType || "plat");
    const preferredType = String(rawProfile.preferredType || "auto");
    const topKeywords = Array.isArray(rawProfile.topKeywords)
      ? rawProfile.topKeywords.slice(0, 12).map((k) => String(k || "").slice(0, 40)).filter(Boolean)
      : [];
    const favoriteTitles = Array.isArray(rawProfile.favoriteTitles)
      ? rawProfile.favoriteTitles.slice(0, 10).map((t) => String(t || "").slice(0, 80)).filter(Boolean)
      : [];
    const existingTitles = Array.isArray(rawProfile.existingTitles)
      ? rawProfile.existingTitles.slice(0, 60).map((t) => String(t || "").slice(0, 80)).filter(Boolean)
      : [];
    const sampleRecipes = Array.isArray(rawProfile.sampleRecipes)
      ? rawProfile.sampleRecipes.slice(0, 12).map((item) => {
        const r = (item && typeof item === "object") ? (item as Record<string, unknown>) : {};
        return `${String(r.title || "").slice(0, 80)} [${String(r.type || "plat")}]`;
      })
      : [];

    const anchorObj = (rawProfile.anchorRecipe && typeof rawProfile.anchorRecipe === "object")
      ? (rawProfile.anchorRecipe as Record<string, unknown>)
      : null;
    const anchorKeywords = anchorObj && Array.isArray(anchorObj.keywords)
      ? anchorObj.keywords.slice(0, 6).map((k) => String(k || "").slice(0, 40)).filter(Boolean)
      : [];
    const anchorText = anchorObj
      ? `\nRECETTE D'INSPIRATION PRINCIPALE : "${String(anchorObj.title || "").slice(0, 80)}" (type: ${String(anchorObj.type || "plat")}, mots-clés: ${anchorKeywords.join(", ") || "aucun"}). Propose des variantes créatives ou des recettes cousines dans le même esprit gourmand.`
      : "";
    const cravingText = craving
      ? `\nENVIE PARTICULIÈRE D'ANNE : "${craving}".`
      : "";

    const typeInstruction = preferredType !== "auto"
      ? `Propose UNIQUEMENT des recettes de catégorie "${preferredType}".`
      : `Appuie-toi en priorité sur les types les plus présents dans le carnet d'Anne (catégorie dominante : "${dominantType}").`;

    const promptText = `Tu es le chef cuisinier personnel d'Anne, spécialiste de la cuisine familiale française gourmande et accessible.
Voici l'analyse du carnet d'Anne (${totalCount} recettes enregistrées) :
- Répartition : Entrées (${Number(counts.entree) || 0}), Plats (${Number(counts.plat) || 0}), Desserts (${Number(counts.dessert) || 0}), Boissons (${Number(counts.boisson) || 0})
- Saveurs et mots-clés fréquents : ${topKeywords.join(", ") || "cuisine familiale variée"}
- Coups de cœur (Favoris) : ${favoriteTitles.join(", ") || "non précisés"}
- Exemples du carnet : ${sampleRecipes.join(" ; ") || "aucune pour le moment"}${anchorText}${cravingText}

CONSIGNE :
${typeInstruction}
Propose exactement 4 NOUVELLES recettes complètes, appétissantes et réalistes, en lien clair avec ce qu'Anne aime déjà cuisiner.
INTERDIT de proposer des titres déjà présents dans son carnet : ${existingTitles.join(" | ") || "aucun"}.

Réponds STRICTEMENT avec un JSON valide (aucun texte autour) :
{
  "suggestions": [
    {
      "title": "Nom appétissant de la recette",
      "type": "entree" | "plat" | "dessert" | "boisson",
      "servings": 4,
      "prepTime": "30 min",
      "basedOn": "Nom d'une recette du carnet d'Anne ou du type dominant",
      "reason": "Courte phrase chaleureuse expliquant le lien avec ses recettes déjà enregistrées.",
      "keywords": ["mot-clé 1", "mot-clé 2", "mot-clé 3"],
      "ingredients": ["250 g de ...", "3 œufs"],
      "instructions": ["Étape 1...", "Étape 2..."]
    }
  ]
}`;

    const result = await callGeminiServer(
      serverGeminiKey,
      {
        contents: [{ parts: [{ text: promptText }] }],
        generationConfig: {
          temperature: 0.7,
          response_mime_type: "application/json",
        },
      },
      26000
    );

    if (!result.ok || !result.text) {
      return jsonResponse(
        { ok: false, status: result.status, code: result.code, error: result.error },
        result.status,
        corsHeaders
      );
    }

    try {
      const parsed = parseGeminiJson(result.text) as Record<string, unknown> | unknown[];
      const suggestions = Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed?.suggestions) ? parsed.suggestions : []);
      if (suggestions.length === 0) {
        return jsonResponse(
          { ok: false, status: 502, code: "INVALID_AI_JSON", error: "Aucune suggestion générée par l'IA." },
          502,
          corsHeaders
        );
      }
      return jsonResponse({ ok: true, suggestions, model: result.model }, 200, corsHeaders);
    } catch {
      return jsonResponse(
        { ok: false, status: 502, code: "INVALID_AI_JSON", error: "L'IA n'a pas pu structurer les suggestions." },
        502,
        corsHeaders
      );
    }
  }

  return jsonResponse(
    { ok: false, status: 400, code: "UNKNOWN_ACTION", error: `Action inconnue : ${action}` },
    400,
    corsHeaders
  );
});
