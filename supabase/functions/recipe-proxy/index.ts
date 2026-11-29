// Supabase Edge Function : recipe-proxy
// Rôle :
// 1. Protéger la clé API Google Gemini côté serveur (Secret GEMINI_API_KEY).
// 2. Télécharger le HTML et les images des sites de recettes sans blocage CORS.

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const GEMINI_PRIORITY_MODELS = [
  "gemini-3.8-flash",
  "gemini-3.5-flash",
  "gemini-3.1-flash-lite",
  "gemini-2.5-flash",
];

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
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

    const host = parsed.hostname.toLowerCase();
    if (!host) {
      return { safe: false, reason: "Nom d'hôte invalide." };
    }

    if (
      host === "localhost" ||
      host === "::1" ||
      host === "[::1]" ||
      host === "0.0.0.0" ||
      host.endsWith(".local") ||
      host.endsWith(".internal")
    ) {
      return { safe: false, reason: "Adresse locale interdite." };
    }

    // Bloquer les plages IPv4 privées / loopback / link-local
    const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4Match) {
      const a = Number(ipv4Match[1]);
      const b = Number(ipv4Match[2]);
      if (
        a === 127 ||
        a === 10 ||
        a === 0 ||
        (a === 169 && b === 254) ||
        (a === 192 && b === 168) ||
        (a === 172 && b >= 16 && b <= 31)
      ) {
        return { safe: false, reason: "Plage IP privée interdite." };
      }
    }

    return { safe: true, url: parsed };
  } catch {
    return { safe: false, reason: "URL malformée." };
  }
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

async function fetchAvailableFlashModelsServer(apiKey: string): Promise<string[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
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

async function callGeminiServer(
  apiKey: string,
  payload: Record<string, unknown>,
  timeoutMs: number
): Promise<GeminiServerResult> {
  const tryModels = async (models: string[]) => {
    let lastStatus = 502;
    let lastCode = "GEMINI_ERROR";
    let lastError = "Impossible de joindre Google Gemini.";
    let sawNotFound = false;

    for (const model of models) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify(payload),
        });
        clearTimeout(timer);

        if (res.ok) {
          const data = await res.json();
          const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (!text) {
            lastStatus = 502;
            lastCode = "EMPTY_RESPONSE";
            lastError = "Réponse vide de Google Gemini.";
            continue;
          }
          return { result: { ok: true, status: 200, model, text }, sawNotFound };
        }

        const errData = await res.json().catch(() => ({}));
        const msg = String(errData?.error?.message || `Erreur HTTP ${res.status}`);
        lastStatus = res.status;
        lastError = msg;

        if (res.status === 401 || res.status === 403 || /API key/i.test(msg)) {
          return { result: { ok: false, status: res.status, code: "INVALID_KEY", error: msg }, sawNotFound };
        }
        if (res.status === 429 || /quota|rate limit|resource_exhausted/i.test(msg)) {
          return { result: { ok: false, status: 429, code: "QUOTA_EXCEEDED", error: msg }, sawNotFound };
        }
        if (res.status === 413) {
          return { result: { ok: false, status: 413, code: "PAYLOAD_TOO_LARGE", error: msg }, sawNotFound };
        }
        if (res.status === 404 || /no longer available|not found/i.test(msg)) {
          lastCode = "MODEL_UNAVAILABLE";
          sawNotFound = true;
          continue; // Tester le modèle suivant
        }
      } catch (err) {
        clearTimeout(timer);
        const isAbort = err instanceof Error && err.name === "AbortError";
        lastStatus = isAbort ? 504 : 502;
        lastCode = isAbort ? "TIMEOUT" : "NETWORK_ERROR";
        lastError = isAbort
          ? "Délai dépassé lors de la communication avec Gemini."
          : (err instanceof Error ? err.message : "Erreur réseau Gemini.");
      }
    }

    return { result: { ok: false, status: lastStatus, code: lastCode, error: lastError }, sawNotFound };
  };

  const firstAttempt = await tryModels(GEMINI_PRIORITY_MODELS);
  if (firstAttempt.result.ok || !firstAttempt.sawNotFound) {
    return firstAttempt.result;
  }

  const discovered = (await fetchAvailableFlashModelsServer(apiKey)).filter(
    (m) => !GEMINI_PRIORITY_MODELS.includes(m)
  );
  if (discovered.length === 0) {
    return firstAttempt.result;
  }

  const secondAttempt = await tryModels(discovered);
  return secondAttempt.result;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { status: 204, headers: CORS_HEADERS });
  }

  if (req.method !== "POST") {
    return jsonResponse({ ok: false, status: 405, code: "METHOD_NOT_ALLOWED", error: "Méthode POST requise." }, 405);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ ok: false, status: 400, code: "BAD_JSON", error: "Corps JSON invalide." }, 400);
  }

  const action = String(body.action || "");
  const serverGeminiKey = (Deno.env.get("GEMINI_API_KEY") || "").trim();

  // 1. Health check
  if (action === "health") {
    return jsonResponse({
      ok: true,
      mode: "edge",
      hasGeminiKey: Boolean(serverGeminiKey),
    });
  }

  // 2. Téléchargement HTML sans CORS
  if (action === "fetch-url") {
    const rawUrl = String(body.url || "");
    const check = isSafePublicUrl(rawUrl);
    if (!check.safe || !check.url) {
      return jsonResponse({ ok: false, status: 400, code: "INVALID_URL", error: check.reason || "URL invalide." }, 400);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(check.url.toString(), {
        method: "GET",
        redirect: "follow",
        signal: controller.signal,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
          "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.5",
        },
      });
      clearTimeout(timer);

      if (!res.ok) {
        return jsonResponse(
          { ok: false, status: res.status, code: "SITE_BLOCKED", error: `Le site a répondu avec le code HTTP ${res.status}.` },
          res.status >= 400 ? res.status : 502
        );
      }

      const rawHtml = await res.text();
      const html = rawHtml.slice(0, 300000);
      return jsonResponse({
        ok: true,
        html,
        finalUrl: res.url || check.url.toString(),
      });
    } catch (err) {
      clearTimeout(timer);
      const isAbort = err instanceof Error && err.name === "AbortError";
      return jsonResponse(
        {
          ok: false,
          status: isAbort ? 504 : 502,
          code: isAbort ? "TIMEOUT" : "SITE_BLOCKED",
          error: isAbort ? "Le site met trop de temps à répondre." : "Impossible d'accéder au site distant.",
        },
        isAbort ? 504 : 502
      );
    }
  }

  // 3. Téléchargement d'image sans CORS (<= 5 Mo)
  if (action === "fetch-image") {
    const rawUrl = String(body.url || "");
    const check = isSafePublicUrl(rawUrl);
    if (!check.safe || !check.url) {
      return jsonResponse({ ok: false, status: 400, code: "INVALID_URL", error: check.reason || "URL image invalide." }, 400);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(check.url.toString(), {
        method: "GET",
        redirect: "follow",
        signal: controller.signal,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        },
      });
      clearTimeout(timer);

      if (!res.ok) {
        return jsonResponse({ ok: false, status: res.status, code: "IMAGE_FETCH_FAILED", error: `HTTP ${res.status}` }, 502);
      }

      const contentType = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (!contentType.startsWith("image/")) {
        return jsonResponse({ ok: false, status: 415, code: "NOT_AN_IMAGE", error: "La ressource distante n'est pas une image." }, 415);
      }

      const buffer = await res.arrayBuffer();
      const maxBytes = 5 * 1024 * 1024;
      if (buffer.byteLength > maxBytes) {
        return jsonResponse({ ok: false, status: 413, code: "PAYLOAD_TOO_LARGE", error: "Image supérieure à 5 Mo." }, 413);
      }

      const b64 = uint8ToBase64(new Uint8Array(buffer));
      const dataUrl = `data:${contentType};base64,${b64}`;
      return jsonResponse({ ok: true, dataUrl, mimeType: contentType });
    } catch (err) {
      clearTimeout(timer);
      const isAbort = err instanceof Error && err.name === "AbortError";
      return jsonResponse(
        { ok: false, status: isAbort ? 504 : 502, code: isAbort ? "TIMEOUT" : "IMAGE_FETCH_FAILED", error: "Échec récupération image." },
        isAbort ? 504 : 502
      );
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
      503
    );
  }

  // 4. Test de la clé Gemini serveur
  if (action === "gemini-test") {
    const result = await callGeminiServer(
      serverGeminiKey,
      { contents: [{ parts: [{ text: "Bonjour, réponds simplement avec le mot 'FONCTIONNE'." }] }] },
      10000
    );
    if (!result.ok) {
      return jsonResponse({ ok: false, status: result.status, code: result.code, error: result.error }, result.status);
    }
    return jsonResponse({ ok: true, model: result.model });
  }

  // 5. Extraction recette Web via Gemini
  if (action === "gemini-web") {
    const webUrl = String(body.webUrl || "");
    const htmlSnippet = String(body.htmlSnippet || "").slice(0, 12000);
    const targetPortions = Math.min(24, Math.max(1, Number(body.targetPortions) || 4));

    const promptText = `Tu es un chef cuisinier expert.
Analyse cette page de recette de cuisine issue de : ${webUrl}

Extrait du contenu :
"""
${htmlSnippet}
"""

Extrais précisément la recette au format JSON.
IMPORTANT : Calcule et adapte impérativement la quantité des ingrédients pour exactement ${targetPortions} personne(s).
Si le contenu est incomplet mais que l'URL est explicite, utilise tes connaissances culinaires pour fournir une version fidèle, équilibrée et prête à cuisiner.

Réponds STRICTEMENT avec un JSON valide :
{
  "title": "Nom précis de la recette",
  "type": "entree" | "plat" | "dessert" | "boisson",
  "servings": ${targetPortions},
  "keywords": ["mot-clé 1", "mot-clé 2"],
  "ingredients": [
    "250 g de farine",
    "3 œufs",
    "1/2 L de lait"
  ],
  "instructions": [
    "Dans un saladier, verser la farine...",
    "Ajouter les œufs un à un..."
  ],
  "imageUrl": "URL de l'image si repérée dans l'extrait, sinon null"
}`;

    const result = await callGeminiServer(
      serverGeminiKey,
      {
        contents: [{ parts: [{ text: promptText }] }],
        generationConfig: {
          temperature: 0.2,
          response_mime_type: "application/json",
        },
      },
      18000
    );

    if (!result.ok || !result.text) {
      return jsonResponse({ ok: false, status: result.status, code: result.code, error: result.error }, result.status);
    }

    try {
      const recipe = parseGeminiJson(result.text);
      return jsonResponse({ ok: true, recipe, model: result.model });
    } catch {
      return jsonResponse(
        { ok: false, status: 502, code: "INVALID_AI_JSON", error: "L'IA a retourné une réponse illisible." },
        502
      );
    }
  }

  // 6. Déchiffrage manuscrit via Gemini Vision
  if (action === "gemini-vision") {
    const imagesBase64 = Array.isArray(body.imagesBase64)
      ? body.imagesBase64.filter((item) => typeof item === "string" && item.length > 0)
      : [];

    if (imagesBase64.length === 0) {
      return jsonResponse({ ok: false, status: 400, code: "NO_IMAGES", error: "Aucune image fournie." }, 400);
    }

    const parts: Array<Record<string, unknown>> = [
      {
        text: `Tu es un chef cuisinier expert en déchiffrage et retranscription de recettes en français (recettes manuscrites de famille, carnets de cuisine anciens, pages de livres ou magazines, fiches imprimées ET captures d'écran de smartphone, Instagram, Facebook ou sites culinaires).
Analyse attentivement cette image (ou ces pages d'une même recette).
Déchiffre fidèlement l'écriture manuscrite humaine (même cursive, inclinée, pattes de mouche ou abréviations culinaires) comme le texte imprimé ou affiché à l'écran (ignore les éléments d'interface inutiles sur une capture d'écran : heure, batterie, boutons, commentaires).
Si un mot ou une quantité est difficile à lire, déduis-le logiquement d'après le contexte culinaire (ex: farine, sucre, cuillères à soupe, pincée, grammes, etc.).
Déduis ou extrait le nombre de personnes (servings, ex: 4).
Corrige les coquilles évidentes de retranscription pour que la recette soit immédiatement exploitable en cuisine.

Tu DOIS répondre STRICTEMENT sous la forme d'un objet JSON valide (sans aucun bloc de texte markdown ni balise extérieure, uniquement le JSON brut) avec la structure exacte suivante :
{
  "title": "Nom précis de la recette",
  "type": "entree" | "plat" | "dessert" | "boisson",
  "servings": 4,
  "keywords": ["mot-clé 1", "mot-clé 2"],
  "ingredients": [
    "250 g de farine",
    "3 œufs",
    "1 sachet de levure chimique"
  ],
  "instructions": [
    "Préchauffer le four à 180°C.",
    "Dans un saladier, fouetter les œufs avec le sucre..."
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
          temperature: 0.2,
          response_mime_type: "application/json",
        },
      },
      28000
    );

    if (!result.ok || !result.text) {
      return jsonResponse({ ok: false, status: result.status, code: result.code, error: result.error }, result.status);
    }

    try {
      const recipe = parseGeminiJson(result.text);
      return jsonResponse({ ok: true, recipe, model: result.model });
    } catch {
      return jsonResponse(
        { ok: false, status: 502, code: "INVALID_AI_JSON", error: "L'IA n'a pas pu structurer la recette manuscrite." },
        502
      );
    }
  }

  // 7. Suggestions de recettes personnalisées selon le carnet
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
    const anchorText = anchorObj
      ? `\nRECETTE D'INSPIRATION PRINCIPALE : "${String(anchorObj.title || "").slice(0, 80)}" (type: ${String(anchorObj.type || "plat")}).`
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
      22000
    );

    if (!result.ok || !result.text) {
      return jsonResponse({ ok: false, status: result.status, code: result.code, error: result.error }, result.status);
    }

    try {
      const parsed = parseGeminiJson(result.text) as Record<string, unknown> | unknown[];
      const suggestions = Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed?.suggestions) ? parsed.suggestions : []);
      return jsonResponse({ ok: true, suggestions, model: result.model });
    } catch {
      return jsonResponse(
        { ok: false, status: 502, code: "INVALID_AI_JSON", error: "L'IA n'a pas pu structurer les suggestions." },
        502
      );
    }
  }

  return jsonResponse({ ok: false, status: 400, code: "UNKNOWN_ACTION", error: `Action inconnue : ${action}` }, 400);
});
