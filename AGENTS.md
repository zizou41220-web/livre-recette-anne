# Guide de Développement et Spécifications des Agents - Livre de Recettes d'Anne

Ce document est la référence technique et architecturale du projet **« Livre de recettes d'Anne »**. Tout agent d'IA intervenant sur ce dépôt doit impérativement respecter les règles, patterns et protocoles décrits ci-dessous.

---

## 1. Vue d'Ensemble du Projet

* **Nom de l'application :** Livre de recettes d'Anne
* **Objectif :** Carnet de cuisine familial moderne, multi-plateforme (Smartphone & PC), permettant de conserver les recettes manuscrites authentiques (scans haute définition) et de les retranscrire automatiquement grâce à l'IA, tout en offrant les outils d'un assistant de cuisine professionnel (mode cuisine plein écran, calcul des portions par personne, liste de courses, import web intelligent).
* **Architecture :** Application Progressive Web App (PWA) Jamstack ultra-légère, sans framework lourd (Vanilla JS ES6+, HTML5, CSS3 moderne avec Glassmorphism).
* **Hébergement & Déploiement :** GitHub Pages avec déploiement automatique via GitHub Actions (`.github/workflows/deploy.yml`).
* **Base de données & Cloud :** Supabase (PostgreSQL + Storage).
* **Intelligence Artificielle :** Google Gemini API (Vision & Textuel, modèles `gemini-3.8-flash` et `gemini-3.5-flash`).

---

## 2. Structure des Fichiers

```text
livre-recette-anne/
├── index.html                  # Interface utilisateur principale (HTML5 sémantique, modales, PWA)
├── style.css                   # Feuilles de styles (variables CSS, Glassmorphism, Responsive Mobile-First)
├── app.js                      # Logique métier complète de l'application (Vanilla JS)
├── sw.js                       # Service Worker PWA (mise en cache, mode hors-ligne, auto-update)
├── manifest.webmanifest        # Manifeste PWA pour installation sur écran d'accueil (Android, iOS, PC)
├── server.ps1                  # Serveur local de développement PowerShell (avec détection automatique de l'IP Wi-Fi LAN)
├── lancer-application.bat      # Script de démarrage en 1 clic pour Windows
├── icon-192.png / icon-512.png # Icônes PWA de l'application
├── apple-touch-icon.png        # Icône pour appareils Apple iOS
├── bump-version.ps1            # Script d'incrémentation automatique du cache PWA (vXX)
├── supabase/
│   ├── README.md               # Guide de déploiement de l'Edge Function
│   └── functions/
│       └── recipe-proxy/
│           └── index.ts        # Edge Function sécurisée (proxy CORS + appels Gemini serveur)
├── .github/
│   └── workflows/
│       └── deploy.yml          # Pipeline CI/CD GitHub Actions pour GitHub Pages
└── AGENTS.md                   # Ce fichier de référence
```

---

## 3. Stack Technique & Composants

### 3.1. Frontend & PWA
* **Vanilla JavaScript (ES6+) :** Aucun framework (pas de React, Vue ou Angular). Tout est géré en JS natif pour garantir des performances optimales sur les smartphones plus modestes.
* **Service Worker (`sw.js`) :**
  * Stratégie réseau : *Network-first with Cache fallback* pour les assets locaux.
  * Stratégie réseau pour les API : Appel direct avec repli cache pour Supabase, Gemini et les CDN.
  * Mise à jour instantanée : Écoute de l'événement `controllerchange` pour recharger automatiquement l'application dès qu'une nouvelle version est activée.
* **Responsive Design & Double Thème :**
  * Breakpoints optimisés pour smartphone (< 768px), tablette et ordinateur.
  * Double thème commutable **Sombre « Soirée Bistrot »** (`data-theme="dark"`) et **Clair « Carnet Papier »** (`data-theme="light"`), persisté dans `localStorage` (`anne_theme`) via `initTheme()` / `applyTheme()`.
  * Barre de navigation mobile dédiée en bas d'écran (`.mobile-bottom-nav`) avec accès rapide aux fonctions clés (Recettes, Favoris, Courses, Scanner, Ajouter, État IA), tout en masquant `.desktop-only-actions` sur mobile pour libérer l'écran.

### 3.2. Base de Données, Edge Function & Stockage Cloud (Supabase)
* **Client :** Supabase JS SDK v2 via CDN.
* **Edge Function sécurisée (`supabase/functions/recipe-proxy/index.ts`) :**
  * Proxy HTTP + IA côté serveur (Deno) interrogé via `callEdgeProxy()` / `checkEdgeProxyHealth()`.
  * Protège la clé `GEMINI_API_KEY` côté serveur (actions `health`, `gemini-test`, `gemini-web`, `gemini-vision`) et télécharge les pages web/images sans CORS (`fetch-url`, `fetch-image` avec protection SSRF `isSafePublicUrl()`).
  * Si l'Edge Function n'est pas encore déployée ou sans secret, bascule automatiquement sur le mode client rétro-compatible (proxys CORS parallélisés via `raceFirstSuccess()` + clé locale).
* **Table principale :** `recipes`
  * Colonnes : `id`, `title`, `type` (`entree`, `plat`, `dessert`, `boisson`), `keywords` (tableau), `content` (texte contenant ingrédients et préparation), `url`, `image_url` (URL string unique ou tableau JSON d'URLs en multi-pages), `created_at`.
* **Stockage d'images :** Bucket Supabase Storage `recipe-images` avec repli automatique en Base64 si le bucket n'est pas accessible en écriture.
* **Synchronisation Cloud héritée (`__APP_CONFIG__`) :**
  * Si le mode serveur sécurisé n'est pas actif, la ligne `title: '__APP_CONFIG__'` (`type: 'system_config'`) sert de repli pour synchroniser la clé locale. Une fois l'Edge Function active, utiliser `purgeLegacyCloudKey()` (ou le bouton de la modale IA) pour la supprimer de la table publique.
  * **Règle absolue :** Tout agent doit s'assurer que `currentRecipes` filtre systématiquement cette ligne afin qu'elle n'apparaisse jamais comme une recette dans l'interface utilisateur.

### 3.3. Intelligence Artificielle Google Gemini
* **Endpoint :** `https://generativelanguage.googleapis.com/v1beta/models/...:generateContent`
* **Modèles supportés :**
  * Priorité 1 : `gemini-3.8-flash` (recommandé par Google).
  * Repli automatique : `gemini-3.5-flash`, `gemini-3.1-flash-lite`, `gemini-2.5-flash`.
  * *Important :* `gemini-2.0-flash` a été déprécié par Google et ne doit plus être appelé.
* **Détection dynamique :** L'application interroge l'endpoint `GET /v1beta/models` pour détecter automatiquement les modèles activés sur la clé de l'utilisateur.

---

## 4. Fonctionnalités Principales & Logique Métier

### 4.1. Studio Photo & Scanner Multi-Pages
* Permet de prendre en photo plusieurs pages d'une même recette (ex: page 1 ingrédients, page 2 préparation).
* **Filtres d'image sur Canvas :**
  * `scan-doc` (Scan Nettoyé) : Rehausse le contraste de l'encre manuscrite et blanchit le papier jauni.
  * `scan-bw` : Noir et blanc document binaire contrasté.
  * `vintage` : Teinte sépia chaude carnet de famille.
  * `original` : Rendu brut de la photo.
* **Optimisation mémoire Mobile :**
  * La fonction `createOcrCanvasForPage(page, 1600)` redimensionne l'image à un maximum de 1600px sur son plus grand côté avant envoi à Gemini Vision.
  * Cela réduit la taille du payload de 20 Mo à ~350 Ko, évitant tout crash mémoire (OOM) sur Safari iOS ou Chrome Android.
  * Chargement des fichiers via `URL.createObjectURL(file)` plutôt que `FileReader.readAsDataURL` pour préserver la RAM.

### 4.2. Importation Web Automatique depuis URL
* Permet de coller un lien (Marmiton, 750g, CuisineAZ, Recettes Cookeo, Chefclub, etc.).
* **Stratégie en cascade :**
  1. Proxy CORS rapide (timeout strict 3.5s).
  2. Extraction des métadonnées sémantiques `Schema.org/Recipe` (JSON-LD) incluant le titre, les ingrédients, la préparation, la photo et le nombre de parts (`recipeYield`).
  3. Si la page est protégée ou dynamique : analyse directe par l'IA `gemini-3.8-flash`.
* **Calcul des Portions par Personne :**
  * L'onglet URL dispose d'un sélecteur interactif (`- [ 4 pers. ] +`).
  * L'IA recalcule automatiquement les proportions pour le nombre de personnes demandé.
  * Le texte final est formaté sous la forme `INGRÉDIENTS (pour X personnes) :`.

### 4.3. Mode Cuisine Plein Écran (Cook Mode)
* Maintien de l'écran allumé sans mise en veille grâce à l'API `navigator.wakeLock.request('screen')`.
* Affichage pas-à-pas avec typographie agrandie pour lecture à distance sur le plan de travail.
* Checklist interactive des ingrédients pour cocher ce qui a déjà été versé.
* Minuteur culinaire intégré avec alarme sonore générée via la **Web Audio API** (aucun fichier audio externe requis).

### 4.4. Liste de Courses Intégrée
* Ajout en 1 clic des ingrédients d'une recette dans la liste.
* Cases à cocher interactives, ajout d'articles manuels, suppression.
* Partage natif via `navigator.share` (WhatsApp, SMS, e-mail) ou copie dans le presse-papier.

### 4.5. Calculateur Dynamique de Portions
* Analyse à la volée des fractions et mesures (`1/2 litre`, `250 g`, `3 cuillères à soupe`).
* Recalcul automatique des proportions pour 1 à 24 personnes.

---

## 5. Règles Impératives pour les Développeurs & Agents

### Règle 1 : Gestion des Versions et Cache PWA (Cache-Busting)
Les navigateurs mobiles et les PWA mettent agressivement les fichiers en cache. Lors de chaque modification significative, **exécuter impérativement le script automatisé** :
```powershell
.\bump-version.ps1
```
Ce script met à jour simultanément en `vXX` :
1. `index.html` (`style.css?v=XX`, `app.js?v=XX`, badge `vXX Pro`)
2. `app.js` (`sw.js?v=XX`)
3. `sw.js` (`CACHE_NAME = 'recettes-anne-vXX'`, assets avec `?v=XX`)

### Règle 2 : Déploiement GitHub Pages
Toute modification destinée à être vérifiée sur smartphone **doit être commitée et poussée sur GitHub** (`git push origin main`), car le smartphone utilise l'URL en ligne `https://zizou41220-web.github.io/livre-recette-anne/`. Des changements uniquement locaux ne seront visibles que sur le PC.

### Règle 3 : Respect des Ressources et Réseau Mobile
* Tout appel réseau externe (proxy CORS, téléchargement d'images distantes, API externe) doit comporter un **timeout strict** via `AbortController` (3.5s pour les proxys, 15-25s pour l'IA).
* Ne jamais laisser un `fetch` sans timeout ou sans bloc `try/catch`.
* Ne jamais transmettre des images haute résolution brutes (12-48MP) en Base64 à l'API Gemini ; toujours utiliser `createOcrCanvasForPage(page, 1600)`.

### Règle 4 : Normalisation des URLs
Toujours utiliser la fonction `normalizeRecipeUrl()` pour nettoyer les liens web collés par les utilisateurs (prévention des bugs de répétition de protocole comme `https://https//...` ou textes parasites de partage mobile).

### Règle 5 : Préservation des Données
Ne jamais écraser ou altérer la structure de la table Supabase `recipes` sans rétro-compatibilité. Veiller à ce que les recettes au format texte simple et celles avec images multi-pages restent lisibles.

### Règle 6 : Gestion des Erreurs et Boutons « Réessayer »
* Toujours passer les erreurs par `classifyAppError(err, context)` afin d'afficher un diagnostic précis en français (`OFFLINE`, `TIMEOUT`, `INVALID_KEY`, `QUOTA_EXCEEDED`, `MODEL_UNAVAILABLE`, `PAYLOAD_TOO_LARGE`, `SITE_BLOCKED`, `NO_RECIPE_FOUND`, `DB_ERROR`).
* Afficher l'erreur via `renderInlineError()` (ou `setUrlImportStatus('error', ...)` dans l'onglet URL) avec un bouton **« Réessayer »** sur toute opération réessayable, et s'assurer que tout texte injecté passe par `escapeHtml()`.
* Automatiser le versionnage via `.\bump-version.ps1` pour éviter tout oubli de cache PWA.