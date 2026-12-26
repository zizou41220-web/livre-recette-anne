/**
 * Livre de recettes d'Anne
 * Application PWA Cross-Platform (Smartphone & PC)
 * Scanner Multi-Pages & Traitement d'image pour recettes manuscrites + OCR Tesseract
 * Synchronisation Cloud Supabase
 */

const SUPABASE_URL = 'https://iwtuwtvgrocmxfkmidlk.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Iml3dHV3dHZncm9jbXhma21pZGxrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzgzNTM5NzUsImV4cCI6MjA5MzkyOTk3NX0.ISCfQxrD4dAnygL-teYon-KoJWrzDuTEHFZpe9tslmY';
const EDGE_PROXY_URL = `${SUPABASE_URL}/functions/v1/bright-responder`;

let edgeProxyState = {
    checked: false,
    available: false,
    hasServerKey: false
};
let hasLegacyCloudKey = false;

let supabaseClient = null;
if (window.supabase) {
    supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
} else {
    console.warn("Supabase n'a pas pu être chargé. Mode déconnecté.");
}

// Enregistrement PWA Service Worker avec mise à jour maîtrisée
if ('serviceWorker' in navigator) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let refreshingSw = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadController || refreshingSw) return;
        const recipeModal = document.getElementById('recipeModal');
        const scannerModal = document.getElementById('scannerModal');
        const isEditingOrScanning =
            (recipeModal && !recipeModal.classList.contains('hidden')) ||
            (scannerModal && !scannerModal.classList.contains('hidden'));
        if (isEditingOrScanning) {
            showToast("Nouvelle version prête : elle s'appliquera au prochain rechargement.", "info");
            return;
        }
        refreshingSw = true;
        window.location.reload();
    });

    window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js?v=29', { updateViaCache: 'none' })
            .then(reg => {
                console.log('Service Worker PWA actif:', reg.scope);
                reg.update();
            })
            .catch(err => console.log('Échec enregistrement Service Worker:', err));
    });
}

// Variables globales de l'application
let deferredInstallPrompt = null;
let currentRecipes = [];
let editingRecipeId = null;
let currentRecipeImages = []; // Images existantes en édition (URLs ou Blobs remplacés/réordonnés)
let pendingImageBlobs = [];   // Blobs des pages prêtes à être envoyées à Supabase
let urlCandidateImages = [];      // Photos candidates extraites d'une page web (import URL)
let urlCandidateSourceUrl = '';   // URL source correspondant au cache urlCandidateImages
let selectedUrlCoverImage = null; // URL sélectionnée comme photo de couverture
let photoReplaceTarget = null;    // { source: 'existing' | 'pending', index: number } pour #replaceSinglePhotoInput
let photoSearchRequestToken = 0;  // Anti-race condition pour la recherche photo en ligne
let coverPhotoApplyToken = 0;     // Anti-race condition pour le téléchargement asynchrone de couverture
let formSessionToken = 0;         // Identifiant de session du formulaire pour annuler les tâches en arrière-plan
let formAiSessionToken = 0;       // Identifiant de session pour ignorer une analyse IA du formulaire devenue obsolète
let scannerLoadEpoch = 0;         // Incrémenté à chaque réinitialisation du studio pour ignorer les chargements photo obsolètes
let scanFilterOnly = false;
let favFilterOnly = false;    // Filtre favoris
let favoriteRecipeIds = new Set();
let groceryList = []; // [{ id, text, checked, recipeTitle }]

// Variables Affichage & Tri (#4)
const VIEW_MODE_KEY = 'anne_view_mode';
const SORT_MODE_KEY = 'anne_sort_mode';
let currentViewMode = 'magazine'; // 'magazine' | 'gallery' | 'index'
let currentSortMode = 'recent';   // 'recent' | 'alpha' | 'fav'
let cardMenuGlobalListenersBound = false;

// Variables Mode Cuisine (Cook Mode)
let activeCookRecipe = null;
let activeCookSteps = [];
let activeCookScanPages = [];
let currentCookStepIndex = 0;
let cookWakeLock = null;
let cookAudioCtx = null;
let cookTimerInterval = null;
let cookTimerSecondsLeft = 300;
let cookTimerTotalSeconds = 300;
let isCookTimerRunning = false;
let cookTimerEngaged = false;
let cookTimerFlashTimeout = null;
const COOK_TIMER_RING_CIRCUMFERENCE = 213.63;
const COOK_FONT_SIZE_KEY = 'anne_cook_font_size';
let currentCookMobileTab = 'steps';
let currentCookDetectedMinutes = null;

// Variables Fiche Recette, Lightbox & Courses (#8)
let currentViewingRecipe = null;
let currentViewingHasExplicitServings = false;
let lightboxImages = [];
let lightboxIndex = 0;
let lightboxCaption = '';
const GROCERY_VIEW_MODE_KEY = 'anne_grocery_view_mode';
const GROCERY_UPDATED_AT_KEY = 'anne_grocery_updated_at';
let currentGroceryViewMode = 'all'; // 'all' | 'by-aisle' | 'by-recipe'
let localGroceryUpdatedAt = 0;

// Variables Semainier & Rayons de courses (v28)
const PLANNER_DAYS = [
    { key: 'lun', label: 'Lundi', jsDay: 1 },
    { key: 'mar', label: 'Mardi', jsDay: 2 },
    { key: 'mer', label: 'Mercredi', jsDay: 3 },
    { key: 'jeu', label: 'Jeudi', jsDay: 4 },
    { key: 'ven', label: 'Vendredi', jsDay: 5 },
    { key: 'sam', label: 'Samedi', jsDay: 6 },
    { key: 'dim', label: 'Dimanche', jsDay: 0 }
];
const GROCERY_AISLES = [
    {
        id: 'fruits_legumes',
        label: 'Fruits & Légumes',
        icon: 'fa-carrot',
        emoji: '🥬',
        keywords: [
            'pomme de terre', 'patate douce', 'tomate cerise', 'haricot vert', 'chou-fleur', 'chou fleur',
            'poivron', 'courgette', 'aubergine', 'carotte', 'oignon', 'echalote', 'ail', 'poireau',
            'brocoli', 'epinard', 'salade', 'laitue', 'mache', 'roquette', 'endive', 'concombre',
            'radis', 'celeri', 'navet', 'panais', 'potimarron', 'potiron', 'courge', 'butternut',
            'champignon', 'avocat', 'fenouil', 'artichaut', 'asperge', 'betterave', 'chou', 'mais',
            'pomme', 'poire', 'banane', 'orange', 'citron', 'lime', 'fraise', 'framboise', 'myrtille',
            'cerise', 'peche', 'nectarine', 'abricot', 'prune', 'raisin', 'melon', 'pasteque', 'kiwi',
            'mangue', 'ananas', 'figue', 'grenade', 'rhubarbe', 'clementine', 'mandarine', 'pamplemousse',
            'persil', 'basilic', 'coriandre', 'ciboulette', 'menthe', 'thym', 'romarin', 'laurier',
            'gingembre', 'patate', 'tomate', 'haricots verts', 'petits pois', 'feve', 'legume', 'fruit'
        ]
    },
    {
        id: 'boucherie_poisson',
        label: 'Boucherie & Poissonnerie',
        icon: 'fa-drumstick-bite',
        emoji: '🥩',
        keywords: [
            'poulet', 'dinde', 'canard', 'pintade', 'boeuf', 'veau', 'porc', 'agneau', 'lapin',
            'lardon', 'jambon', 'saucisse', 'merguez', 'chipolata', 'chorizo', 'bacon', 'steak',
            'escalope', 'filet', 'roti', 'cotelette', 'bavette', 'entrecote', 'magret', 'viande',
            'hache', 'chair a saucisse', 'saucisson', 'pate de campagne', 'rillettes',
            'saumon', 'cabillaud', 'colin', 'merlu', 'thon', 'sardine', 'maquereau', 'truite',
            'dorade', 'bar', 'lieu', 'sole', 'crevette', 'gambas', 'moule', 'saint-jacques',
            'saint jacques', 'noix de saint', 'calamar', 'seiche', 'poulpe', 'crabe', 'poisson', 'surimi'
        ]
    },
    {
        id: 'frais_cremerie',
        label: 'Frais & Crèmerie',
        icon: 'fa-cheese',
        emoji: '🧀',
        keywords: [
            'pate feuilletee', 'pate brisee', 'pate sablee', 'pate a pizza', 'pate a tarte',
            'creme fraiche', 'creme liquide', 'creme epaisse', 'creme entiere', 'beurre', 'margarine',
            'oeuf', 'lait entier', 'lait demi', 'lait ecreme', 'lait ribot', 'babeurre', 'lait',
            'yaourt', 'fromage blanc', 'faisselle', 'petit suisse', 'mascarpone', 'ricotta',
            'mozzarella', 'parmesan', 'gruyere', 'emmental', 'comte', 'chevre', 'roquefort',
            'camembert', 'brie', 'feta', 'reblochon', 'raclette', 'cantal', 'beaufort', 'gorgonzola',
            'cheddar', 'halloumi', 'burrata', 'pecorino', 'fromage', 'creme', 'tofu', 'houmous',
            'ravioli', 'gnocchi', 'lardons'
        ]
    },
    {
        id: 'boulangerie',
        label: 'Boulangerie & Viennoiserie',
        icon: 'fa-bread-slice',
        emoji: '🥖',
        keywords: [
            'pain de mie', 'pain complet', 'pain campagne', 'baguette', 'brioche', 'croissant',
            'pain pita', 'tortilla', 'wrap', 'bun', 'biscotte', 'chapelure', 'pain'
        ]
    },
    {
        id: 'epicerie',
        label: 'Épicerie & Condiments',
        icon: 'fa-jar',
        emoji: '🥫',
        keywords: [
            'lait de coco', 'creme de coco', 'sauce soja', 'sauce tomate', 'concentre de tomate',
            'puree de tomate', 'coulis de tomate', 'huile olive', 'huile d\'olive', 'huile tournesol',
            'huile colza', 'huile sesame', 'vinaigre balsamique', 'vinaigre cidre', 'vinaigre',
            'farine', 'sucre glace', 'sucre roux', 'sucre vanille', 'cassonade', 'vergeoise', 'sucre',
            'levure chimique', 'levure boulangere', 'levure', 'bicarbonate', 'maizena', 'fecule',
            'chocolat noir', 'chocolat au lait', 'chocolat blanc', 'chocolat', 'cacao', 'pepites',
            'vanille', 'cannelle', 'muscade', 'paprika', 'curry', 'curcuma', 'cumin', 'safran',
            'herbes de provence', 'origan', 'piment', 'poivre', 'fleur de sel', 'gros sel', 'sel',
            'moutarde', 'mayonnaise', 'ketchup', 'pesto', 'harissa', 'tabasco', 'worcestershire',
            'bouillon cube', 'bouillon', 'fond de veau', 'miel', 'sirop d\'erable', 'sirop', 'confiture',
            'pate a tartiner', 'beurre de cacahuete', 'amande', 'noisette', 'noix', 'pistache',
            'pignon', 'noix de coco', 'raisin sec', 'cranberry', 'datte', 'pruneau', 'sesame',
            'pates', 'spaghetti', 'tagliatelle', 'penne', 'fusilli', 'macaroni', 'lasagne', 'nouille',
            'riz basmati', 'riz arborio', 'riz rond', 'riz', 'semoule', 'boulgour', 'quinoa', 'couscous',
            'lentille', 'pois chiche', 'haricot rouge', 'haricot blanc', 'flageolet', 'polenta',
            'avoine', 'flocon', 'granola', 'cereale', 'biscuit', 'boudoir', 'speculoos', 'olive',
            'capre', 'cornichon', 'anchois', 'huile', 'sauce', 'conserve', 'gelatine', 'agar'
        ]
    },
    {
        id: 'boissons',
        label: 'Boissons & Cave',
        icon: 'fa-wine-glass',
        emoji: '🍹',
        keywords: [
            'vin blanc', 'vin rouge', 'vin rose', 'vin', 'cidre', 'biere', 'champagne', 'rhum',
            'cognac', 'armagnac', 'grand marnier', 'cointreau', 'amaretto', 'kirsch', 'liqueur',
            'porto', 'marsala', 'jus d\'orange', 'jus de citron', 'jus de pomme', 'jus', 'eau gazeuse',
            'eau', 'cafe', 'espresso', 'the', 'infusion', 'verveine', 'tisane', 'lait vegetal',
            'lait amande', 'lait soja', 'lait avoine', 'limonade', 'tonic'
        ]
    },
    {
        id: 'surgeles',
        label: 'Surgelés & Glaces',
        icon: 'fa-snowflake',
        emoji: '🧊',
        keywords: ['surgele', 'congele', 'glace', 'sorbet', 'creme glacee', 'frites surgelees']
    },
    {
        id: 'autres',
        label: 'Autres',
        icon: 'fa-basket-shopping',
        emoji: '🧺',
        keywords: []
    }
];
let activePlannerPickSlot = null; // { dayKey, mealKey }
let activePlannerPickFilter = 'all';
let plannerAssignRecipePending = null; // recipe object when adding from card/view

// Variables Vitrine « À la Une », Carnets thématiques & Carnet familial (#1-#2-#3)
const CARNET_META_KEY = 'anne_carnet_meta_v1';
const CARNET_META_ROW_TITLE = '__ANNE_CARNET_META__';
const SPOTLIGHT_HIDDEN_KEY = 'anne_spotlight_hidden';
const COLLECTION_EMOJIS = ['🎄', '🧒', '👵', '🍽️', '☀️', '❄️', '⚡', '🎂', '🥗', '🍲', '🥂', '❤️'];
let carnetMeta = {
    version: 1,
    updatedAt: 0,
    collectionsSeeded: false,
    collections: [],
    notes: {}
};
let activeCollectionId = null; // null | 'smart_quick' | 'smart_top' | collection.id
let featuredSpotlightRecipeId = null;
let carnetCloudSaveTimer = null;
let editingCollectionId = null;
let assigningRecipeId = null;
let selectedCollectionEmoji = '🍽️';
let isUploadingResultPhoto = false;

// Variables pour le calculateur de portions
let currentRecipePortions = 4;
let activeRecipeBasePortions = 4;
let activeRecipeIngredientsParsed = [];

// Variables pour le Studio Scanner Multi-Pages
let scannedPages = []; // [{ originalImage, filter, rotation, contrast, canvasBlob, previewUrl }]
let activePageIndex = 0;
let scannerLaunchedFromForm = false; // Indique si le scanner a été ouvert depuis le formulaire d'ajout/édition
let formPreviewObjectUrls = [];      // ObjectURLs temporaires à nettoyer pour éviter les fuites mémoire
let isOcrRunning = false;
let isSavingScan = false;
let pendingScannerLoads = 0;
let ocrRequestToken = 0;
let tesseractLoadPromise = null;
const AUTO_AI_SCAN_KEY = 'anne_auto_ai_scan';
const RECIPES_CACHE_KEY = 'anne_recipes_cache_v1';

function isAutoAiScanEnabled() {
    return localStorage.getItem(AUTO_AI_SCAN_KEY) !== 'false';
}

function setAutoAiScanEnabled(enabled) {
    localStorage.setItem(AUTO_AI_SCAN_KEY, enabled ? 'true' : 'false');
    const toggle = document.getElementById('autoAiTranscribeToggle');
    const hint = document.getElementById('autoAiModeHint');
    if (toggle) toggle.checked = Boolean(enabled);
    if (hint) {
        hint.textContent = enabled
            ? "Activé : l'IA déchiffre et remplit la recette dès la prise de photo ou le collage."
            : "Mode multi-pages / manuel : scannez toutes vos pages puis cliquez sur « Transcrire avec l'IA ».";
    }
}

// Variables pour le visualiseur recette
let viewRecipeActiveImages = [];
let currentViewPageIndex = 0;
let currentZoom = 1;
let lastPoppedFavId = null;

// Variables pour les suggestions IA personnalisées ("Pour Anne")
let suggestionsSelectedType = 'auto';
let suggestionsAnchorRecipe = null;
let lastGeneratedSuggestions = [];
let lastSuggestionsAnchorId = null;
let isGeneratingSuggestions = false;
let suggestionsRequestToken = 0;

document.addEventListener('DOMContentLoaded', () => {
    initApp();
});

function initApp() {
    initTheme();
    initNetworkStatusUI();
    loadFavoritesFromStorage();
    loadGroceryFromStorage();
    loadCarnetMetaFromStorage();

    setupPwaInstallation();
    setupNavigationAndModals();
    setupCompactStickyHeader();
    setupSpotlightControls();
    setupCollectionsUI();
    setupScannerStudio();
    setupRecipeForm();
    setupSearchAndFilters();
    setupViewAndSortControls();
    setupPhotoLightbox();
    setupDeviceSyncModal();
    setupAiSettings();
    setupPasteSupport();
    setupGroceryModal();
    setupPlannerUI();
    setupCookMode();
    setupImportPortionsSelector();
    setupBackToTopButton();
    setupSuggestionsModal();

    updateAiKeyStatusUI();
    updateGroceryCountBadge();
    updatePlannerCountBadge();
    loadRecipes();
    checkEdgeProxyHealth().then(() => syncCloudApiKey());
}

/* ============================================================ */
/* UTILITAIRES : SÉCURITÉ HTML, THÈME & GESTION D'ERREURS       */
/* ============================================================ */
function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Valide qu'une URL d'image utilise un schéma sûr (sans échappement HTML — pour affectation DOM .src)
 */
function normalizeSafeImageUrl(url) {
    if (!url || typeof url !== 'string') return '';
    const trimmed = url.trim();
    if (!trimmed) return '';
    const isAllowed =
        /^https?:\/\//i.test(trimmed) ||
        /^blob:/i.test(trimmed) ||
        /^data:image\/(?:jpeg|jpg|png|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(trimmed);
    return isAllowed ? trimmed : '';
}

/**
 * Valide et échappe une URL d'image avant injection dans un attribut HTML src="..."
 */
function sanitizeImageUrl(url) {
    const safe = normalizeSafeImageUrl(url);
    return safe ? escapeHtml(safe) : '';
}

/**
 * Verrouille le défilement de l'arrière-plan tant qu'une modale ou le Mode Cuisine est ouvert
 */
function syncBodyModalLock() {
    const hasOpenModal = Boolean(
        document.querySelector('.modal:not(.hidden)') ||
        document.querySelector('#cookModeOverlay:not(.hidden)') ||
        document.querySelector('#photoLightboxModal:not(.hidden)')
    );
    document.body.classList.toggle('modal-open', hasOpenModal);
}

/**
 * Met à jour l'indicateur réseau en ligne / hors-ligne
 */
function updateNetworkStatusUI() {
    const indicator = document.getElementById('syncStatusIndicator');
    if (!indicator) return;
    const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
    indicator.classList.toggle('offline', !isOnline);
    if (isOnline) {
        indicator.innerHTML = '<i class="fa-solid fa-cloud-check"></i> Synchronisé';
        indicator.title = 'Synchronisation active via le cloud Supabase';
    } else {
        indicator.innerHTML = '<i class="fa-solid fa-wifi"></i> Hors-ligne';
        indicator.title = 'Connexion absente : consultation du cache local';
    }
}

function initNetworkStatusUI() {
    updateNetworkStatusUI();
    window.addEventListener('online', () => {
        updateNetworkStatusUI();
        showToast("Connexion rétablie : actualisation du carnet...", "info");
        loadRecipes();
    });
    window.addEventListener('offline', () => {
        updateNetworkStatusUI();
        showToast("Mode hors-ligne : vos recettes en cache restent consultables.", "info");
    });
}

function saveRecipesToLocalCache(recipes) {
    if (!Array.isArray(recipes)) return;
    try {
        const lightweight = recipes.map(r => {
            let safeImageUrl = r.image_url || null;
            if (typeof safeImageUrl === 'string' && safeImageUrl.length > 50000) {
                if (safeImageUrl.trim().startsWith('[')) {
                    try {
                        const arr = JSON.parse(safeImageUrl);
                        if (Array.isArray(arr)) {
                            const kept = arr.filter(u => typeof u === 'string' && u.length <= 50000);
                            safeImageUrl = kept.length > 1 ? JSON.stringify(kept) : (kept[0] || null);
                        } else {
                            safeImageUrl = null;
                        }
                    } catch {
                        safeImageUrl = null;
                    }
                } else {
                    safeImageUrl = null;
                }
            }
            return { ...r, image_url: safeImageUrl };
        });
        localStorage.setItem(RECIPES_CACHE_KEY, JSON.stringify({
            savedAt: Date.now(),
            recipes: lightweight
        }));
    } catch (e) {
        console.warn("Impossible d'enregistrer le cache local des recettes:", e);
    }
}

function loadRecipesFromLocalCache() {
    try {
        const raw = localStorage.getItem(RECIPES_CACHE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.recipes)) {
            return parsed.recipes;
        }
    } catch { }
    return null;
}

/**
 * Charge Tesseract.js paresseusement uniquement à la demande de l'utilisateur
 */
function loadTesseractLazy() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (tesseractLoadPromise) return tesseractLoadPromise;

    tesseractLoadPromise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
        script.async = true;
        script.onload = () => {
            if (window.Tesseract) {
                resolve(window.Tesseract);
            } else {
                tesseractLoadPromise = null;
                reject(new Error("Module Tesseract indisponible après chargement."));
            }
        };
        script.onerror = () => {
            tesseractLoadPromise = null;
            reject(new Error("Impossible de télécharger le moteur OCR local Tesseract."));
        };
        document.head.appendChild(script);
    });
    return tesseractLoadPromise;
}

function highlightSearchTerm(text, term) {
    const safeText = escapeHtml(text);
    if (!term) return safeText;
    const escapedTerm = escapeHtml(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!escapedTerm) return safeText;
    try {
        const re = new RegExp(`(${escapedTerm})`, 'gi');
        return safeText.replace(re, '<mark class="search-highlight">$1</mark>');
    } catch {
        return safeText;
    }
}

function setupBackToTopButton() {
    const btn = document.getElementById('backToTopBtn');
    if (!btn) return;

    window.addEventListener('scroll', () => {
        btn.classList.toggle('hidden', window.scrollY < 350);
    }, { passive: true });

    btn.addEventListener('click', () => {
        window.scrollTo({ top: 0, behavior: 'smooth' });
    });
}

function applyTheme(theme) {
    const safeTheme = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', safeTheme);
    localStorage.setItem('anne_theme', safeTheme);

    const metaTheme = document.getElementById('metaThemeColor');
    if (metaTheme) {
        metaTheme.setAttribute('content', safeTheme === 'light' ? '#faf6f0' : '#110f16');
    }

    const themeBtn = document.getElementById('themeToggleBtn');
    const isLight = safeTheme === 'light';
    if (themeBtn) {
        themeBtn.innerHTML = isLight
            ? '<i class="fa-solid fa-moon"></i>'
            : '<i class="fa-solid fa-sun"></i>';
        themeBtn.title = isLight
            ? 'Passer au thème sombre (Soirée Bistrot)'
            : 'Passer au thème clair (Carnet Papier)';
    }
    const compactThemeBtn = document.getElementById('compactThemeBtn');
    if (compactThemeBtn) {
        compactThemeBtn.innerHTML = isLight
            ? '<i class="fa-solid fa-moon"></i>'
            : '<i class="fa-solid fa-sun"></i>';
        compactThemeBtn.title = isLight
            ? 'Passer au thème sombre (Soirée Bistrot)'
            : 'Passer au thème clair (Carnet Papier)';
    }
}

function initTheme() {
    const savedTheme = localStorage.getItem('anne_theme') || 'dark';
    applyTheme(savedTheme);

    const themeBtn = document.getElementById('themeToggleBtn');
    if (themeBtn && !themeBtn.dataset.bound) {
        themeBtn.dataset.bound = '1';
        themeBtn.addEventListener('click', () => {
            const current = document.documentElement.getAttribute('data-theme') || 'dark';
            applyTheme(current === 'light' ? 'dark' : 'light');
        });
    }
}

/**
 * Classifie toute erreur réseau, IA, CORS ou base de données en un message clair en français
 */
function classifyAppError(err, context = 'general') {
    const rawMsg = (err && (err.message || String(err))) || '';
    const status = err && typeof err.status === 'number' ? err.status : 0;
    const code = (err && err.code) || '';

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return {
            code: 'OFFLINE',
            title: 'Pas de connexion Internet',
            message: 'Vérifiez le Wi-Fi ou les données mobiles puis réessayez.',
            retryable: true
        };
    }

    if (
        (err && err.name === 'AbortError') ||
        code === 'TIMEOUT' ||
        status === 504 ||
        /aborted|timeout|délai dépassé|timed out/i.test(rawMsg)
    ) {
        return {
            code: 'TIMEOUT',
            title: 'Délai de réponse dépassé',
            message: 'Le serveur ou le site de recette met trop de temps à répondre. Réessayez dans un instant.',
            retryable: true
        };
    }

    if (code === 'EDGE_OUTDATED') {
        return {
            code: 'EDGE_OUTDATED',
            title: 'Mise à jour de la fonction Supabase requise',
            message: 'Votre fonction serveur Supabase (bright-responder) utilise une ancienne version. Mettez-la à jour avec supabase/functions/recipe-proxy/index.ts ou configurez une clé Gemini locale.',
            retryable: false,
            actionType: 'open-ai-settings',
            actionLabel: 'Ouvrir les réglages IA'
        };
    }

    if (
        code === 'SITE_BLOCKED' ||
        (context === 'url-import' && (status === 401 || status === 403) && code !== 'INVALID_KEY' && code !== 'SERVER_KEY_MISSING') ||
        /CORS|protection anti-bot|Accès direct au site restreint|bloqué/i.test(rawMsg)
    ) {
        return {
            code: 'SITE_BLOCKED',
            title: 'Site web protégé ou inaccessible',
            message: context === 'url-import'
                ? 'Ce site bloque la lecture automatique de la page. Pour garder la recette exacte (sans que l’IA n’invente), faites une capture d’écran puis cliquez sur « Coller une image », ou copiez-collez le texte directement.'
                : 'Impossible d’accéder à la page demandée.',
            retryable: true,
            actionType: null
        };
    }

    if (
        code === 'NO_RECIPE_FOUND' ||
        (context === 'url-import' && status === 404 && code !== 'MODEL_UNAVAILABLE') ||
        /Impossible de trouver une recette|NO_RECIPE_FOUND/i.test(rawMsg)
    ) {
        const isOcr = context === 'scanner-ocr';
        return {
            code: 'NO_RECIPE_FOUND',
            title: isOcr
                ? 'Aucun texte de recette lisible'
                : (status === 404 ? 'Page web introuvable (404)' : 'Aucune recette exploitable trouvée'),
            message: isOcr
                ? 'Aucun texte de recette lisible n’a été détecté sur cette image. Reprenez la photo bien nette, droite et éclairée.'
                : 'La page récupérée ne contient pas de texte de recette exploitable (cookie, blocage ou page d’accueil). Essayez par capture d’écran + « Coller une image ».',
            retryable: true
        };
    }

    if (
        code === 'PAYLOAD_TOO_LARGE' ||
        status === 413 ||
        /payload too large|too large|trop volumineux|supérieure à 5 Mo/i.test(rawMsg)
    ) {
        return {
            code: 'PAYLOAD_TOO_LARGE',
            title: 'Image trop volumineuse',
            message: 'Essayez avec moins de pages à la fois ou reprenez la photo de plus près.',
            retryable: true
        };
    }

    if (
        code === 'QUOTA_EXCEEDED' ||
        status === 429 ||
        /quota|rate limit|resource_exhausted|too many requests/i.test(rawMsg)
    ) {
        return {
            code: 'QUOTA_EXCEEDED',
            title: 'Quota Google Gemini temporairement atteint',
            message: 'Trop de requêtes ont été envoyées en peu de temps. Patientez 30 secondes puis réessayez.',
            retryable: true
        };
    }

    if (
        code === 'INVALID_KEY' ||
        code === 'SERVER_KEY_MISSING' ||
        status === 401 ||
        status === 403 ||
        /API key not valid|API_KEY_INVALID|permission denied|clé.*manquante|clé.*invalide|clé.*requise/i.test(rawMsg)
    ) {
        return {
            code: 'INVALID_KEY',
            title: 'Clé Google Gemini invalide ou manquante',
            message: edgeProxyState.hasServerKey
                ? 'La clé serveur GEMINI_API_KEY sur Supabase semble invalide ou expirée.'
                : 'Vérifiez votre clé API Google Gemini dans les réglages IA.',
            retryable: false,
            actionType: 'open-ai-settings',
            actionLabel: 'Configurer l’IA'
        };
    }

    if (
        code === 'MODEL_UNAVAILABLE' ||
        status === 404 ||
        /no longer available|not found|not supported for generateContent/i.test(rawMsg)
    ) {
        return {
            code: 'MODEL_UNAVAILABLE',
            title: 'Modèle IA indisponible',
            message: 'Le modèle Gemini interrogé n’est plus accessible sur votre clé. Réessayez pour basculer automatiquement.',
            retryable: true
        };
    }

    if (code === 'INVALID_AI_JSON') {
        return {
            code: 'INVALID_AI_JSON',
            title: 'Réponse IA inexploitable',
            message: 'L’IA n’a pas renvoyé de recette exploitable. Réessayez, ou importez la photo en manuscrit.',
            retryable: true
        };
    }

    if (code === 'TOO_MANY_PAGES') {
        return {
            code: 'TOO_MANY_PAGES',
            title: 'Trop de pages pour l’IA',
            message: 'Maximum 6 pages par analyse IA. Supprimez des pages (croix sur l’onglet) ou importez la photo en manuscrit.',
            retryable: true
        };
    }

    if (context === 'db' || /supabase|postgrest|PGRST|Failed to fetch/i.test(rawMsg)) {
        return {
            code: 'DB_ERROR',
            title: 'Connexion au cloud Supabase interrompue',
            message: 'Impossible de joindre votre carnet en ligne pour le moment.',
            retryable: true
        };
    }

    return {
        code: 'UNKNOWN',
        title: 'Une erreur est survenue',
        message: rawMsg || 'Opération impossible pour le moment.',
        retryable: true
    };
}

/**
 * Affiche un encart d'erreur clair avec bouton Réessayer et raccourci de configuration si utile
 */
function renderInlineError(container, classified, options = {}) {
    if (!container) return;
    const { onRetry = null, onDismiss = null, compact = false } = options;

    container.classList.remove('hidden', 'success', 'loading');
    container.classList.add('error');

    const titleHtml = escapeHtml(classified.title || 'Erreur');
    const msgHtml = escapeHtml(classified.message || '');

    container.innerHTML = `
        <div class="inline-error-header">
            <i class="fa-solid fa-triangle-exclamation"></i>
            <div class="inline-error-text">
                <strong>${titleHtml}</strong>
                ${msgHtml ? `<p>${msgHtml}</p>` : ''}
            </div>
            ${onDismiss ? '<button type="button" class="inline-error-close" title="Fermer">&times;</button>' : ''}
        </div>
        ${(classified.retryable && onRetry) || classified.actionType ? `
            <div class="inline-error-actions ${compact ? 'compact' : ''}">
                ${classified.retryable && onRetry ? '<button type="button" class="btn primary-btn mini-btn inline-retry-btn"><i class="fa-solid fa-rotate-right"></i> Réessayer</button>' : ''}
                ${classified.actionType === 'open-ai-settings' ? `<button type="button" class="btn ghost-btn mini-btn inline-action-btn"><i class="fa-solid fa-wand-magic-sparkles"></i> ${escapeHtml(classified.actionLabel || 'Configurer l’IA')}</button>` : ''}
            </div>
        ` : ''}
    `;

    const retryBtn = container.querySelector('.inline-retry-btn');
    if (retryBtn && typeof onRetry === 'function') {
        retryBtn.addEventListener('click', () => onRetry());
    }

    const actionBtn = container.querySelector('.inline-action-btn');
    if (actionBtn && classified.actionType === 'open-ai-settings') {
        actionBtn.addEventListener('click', () => openAiSettingsModal());
    }

    const closeBtn = container.querySelector('.inline-error-close');
    if (closeBtn && typeof onDismiss === 'function') {
        closeBtn.addEventListener('click', () => onDismiss());
    }
}

function setUrlImportStatus(mode, textOrClassified, onRetry = null) {
    const statusBox = document.getElementById('urlImportStatus');
    if (!statusBox) return;

    if (mode === 'hidden') {
        statusBox.className = 'url-import-status hidden';
        statusBox.innerHTML = '';
        return;
    }

    if (mode === 'loading') {
        statusBox.className = 'url-import-status loading';
        statusBox.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i><span id="urlImportStatusText">${escapeHtml(textOrClassified || 'Analyse en cours...')}</span>`;
        return;
    }

    if (mode === 'success') {
        statusBox.className = 'url-import-status success';
        statusBox.innerHTML = `<i class="fa-solid fa-circle-check"></i><span id="urlImportStatusText">${escapeHtml(textOrClassified || 'Recette importée avec succès !')}</span>`;
        return;
    }

    if (mode === 'error') {
        statusBox.className = 'url-import-status error';
        const classified = typeof textOrClassified === 'object'
            ? textOrClassified
            : classifyAppError(new Error(String(textOrClassified || '')), 'url-import');
        renderInlineError(statusBox, classified, { onRetry, compact: true });
    }
}

/**
 * Utilitaire pour extraire la liste des images d'une recette
 * Supporte rétroactivement une URL unique string OU un tableau JSON d'URLs
 */
function getRecipeImages(recipe) {
    if (!recipe || !recipe.image_url) return [];
    if (typeof recipe.image_url === 'string') {
        const trimmed = recipe.image_url.trim();
        if (trimmed.startsWith('[')) {
            try {
                const parsed = JSON.parse(trimmed);
                if (Array.isArray(parsed)) return parsed.filter(Boolean);
            } catch (e) {
                return [trimmed];
            }
        }
        return [trimmed];
    }
    if (Array.isArray(recipe.image_url)) return recipe.image_url.filter(Boolean);
    return [];
}

/**
 * Nettoie et normalise une URL de recette (corrige les doublons "https://https//...", "https//...", texte de partage mobile multi-lignes, etc.)
 * Conserve http:// lorsqu'il est explicitement présent sans corruption.
 */
function normalizeRecipeUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    let url = rawUrl.trim();
    if (!url) return '';

    // Si le texte collé contient une phrase ou des retours à la ligne (ex: partage mobile), extraire l'URL
    const urlMatch = url.match(/(?:https?:?\/+|www\.)[^\s"'<>]+/i);
    if (urlMatch && /\s/.test(url)) {
        url = urlMatch[0];
    }

    // Détecter si l'utilisateur a explicitement saisi une URL http:// non doublée
    const keepHttp = /^http:\/\/(?!https?:?\/+)/i.test(url);

    // Nettoyer toutes les répétitions ou corruptions de protocole en début de chaîne
    // Ex: "https://https//www...", "https://https://...", "http://https//...", "https//...", "://..."
    url = url.replace(/^(?:https?:?\/+\s*|:\/+\s*)+/i, keepHttp ? 'http://' : 'https://');

    // Sécurité supplémentaire si un second préfixe http(s) était collé juste après
    url = url.replace(/^(https?:\/\/)(?:https?:?\/+)/i, '$1');

    // Si l'utilisateur a saisi "www.marmiton.org/..." sans protocole
    if (!/^https?:\/\//i.test(url)) {
        url = 'https://' + url.replace(/^\/+/, '');
    }

    return url;
}

/* ============================================================ */
/* 1. GESTION DE L'INSTALLATION PWA ET SYNCHRONISATION          */
/* ============================================================ */
function setupPwaInstallation() {
    const installBtn = document.getElementById('installPwaBtn');
    const installBtns = [installBtn].filter(Boolean);

    const setInstallBtnsVisible = (visible) => {
        installBtns.forEach(btn => btn.classList.toggle('hidden', !visible));
    };

    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredInstallPrompt = e;
        setInstallBtnsVisible(true);
    });

    const triggerInstall = async () => {
        if (!deferredInstallPrompt) return;
        deferredInstallPrompt.prompt();
        const { outcome } = await deferredInstallPrompt.userChoice;
        if (outcome === 'accepted') {
            showToast("Application installée avec succès !", "success");
            setInstallBtnsVisible(false);
        }
        deferredInstallPrompt = null;
    };

    installBtns.forEach(btn => btn.addEventListener('click', triggerInstall));

    window.addEventListener('appinstalled', () => {
        setInstallBtnsVisible(false);
        showToast("L'application est maintenant installée sur cet appareil !", "success");
    });
}

function setupDeviceSyncModal() {
    const deviceBtn = document.getElementById('deviceSyncBtn');
    const deviceModal = document.getElementById('deviceModal');
    const closeBtn = document.querySelector('.device-close-btn');
    const qrImg = document.getElementById('qrCodeImg');
    const customUrlInput = document.getElementById('customPhoneUrlInput');
    const copyUrlBtn = document.getElementById('copyUrlBtn');
    const useWifiIpBtn = document.getElementById('useWifiIpBtn');
    const useOnlineUrlBtn = document.getElementById('useOnlineUrlBtn');

    let localWifiUrl = 'http://192.168.1.15:8080/';
    const GITHUB_PAGES_URL = 'https://zizou41220-web.github.io/livre-recette-anne/';

    // Si l'utilisateur navigue déjà sur une IP locale ou si server.ps1 fournit l'IP réelle du PC
    if (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(window.location.hostname)) {
        localWifiUrl = `${window.location.origin}/`;
    } else if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
        const ipController = new AbortController();
        const ipTimer = setTimeout(() => ipController.abort(), 4000);
        fetch('/api/local-ip', { signal: ipController.signal })
            .then(r => r.ok ? r.json() : null)
            .then(data => {
                if (data && data.url) {
                    localWifiUrl = data.url;
                    if (useWifiIpBtn) {
                        useWifiIpBtn.innerHTML = `<i class="fa-solid fa-wifi"></i> Wi-Fi local (${escapeHtml(data.ip)})`;
                    }
                }
            })
            .catch(() => { })
            .finally(() => clearTimeout(ipTimer));
    }

    const updateQr = (url, syncInput = true) => {
        if (!url) return;
        if (syncInput && customUrlInput) customUrlInput.value = url;
        if (qrImg) qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(url)}`;
        localStorage.setItem('anne_phone_url', url);
    };

    const openDeviceModal = () => {
        const savedUrl = localStorage.getItem('anne_phone_url');
        // Par défaut, privilégier l'URL en ligne GitHub Pages (sauf si l'utilisateur a choisi une autre URL valide)
        const isOldHardcodedWifi = savedUrl === 'http://192.168.1.15:8080/';
        const defaultUrl = (savedUrl && !isOldHardcodedWifi) ? savedUrl : GITHUB_PAGES_URL;
        updateQr(defaultUrl, true);

        if (useWifiIpBtn && useOnlineUrlBtn) {
            const isLocal = defaultUrl.includes('192.168.') || defaultUrl.includes('10.') || defaultUrl.includes(':8080');
            useWifiIpBtn.classList.toggle('active', isLocal);
            useOnlineUrlBtn.classList.toggle('active', !isLocal);
        }

        if (deviceModal) {
            deviceModal.classList.remove('hidden');
            syncBodyModalLock();
        }
    };

    const closeDeviceModal = () => {
        if (deviceModal) {
            deviceModal.classList.add('hidden');
            syncBodyModalLock();
        }
    };

    if (deviceBtn) deviceBtn.addEventListener('click', openDeviceModal);

    if (useWifiIpBtn) {
        useWifiIpBtn.addEventListener('click', () => {
            useWifiIpBtn.classList.add('active');
            if (useOnlineUrlBtn) useOnlineUrlBtn.classList.remove('active');
            updateQr(localWifiUrl, true);
        });
    }

    if (useOnlineUrlBtn) {
        useOnlineUrlBtn.addEventListener('click', () => {
            useOnlineUrlBtn.classList.add('active');
            if (useWifiIpBtn) useWifiIpBtn.classList.remove('active');
            updateQr(GITHUB_PAGES_URL, true);
        });
    }

    if (customUrlInput) {
        let qrDebounceTimer = null;
        customUrlInput.addEventListener('input', (e) => {
            const val = e.target.value.trim();
            clearTimeout(qrDebounceTimer);
            if (!val) return;
            qrDebounceTimer = setTimeout(() => {
                updateQr(val, false);
            }, 300);
        });
    }

    if (closeBtn) {
        closeBtn.addEventListener('click', closeDeviceModal);
    }

    if (copyUrlBtn) {
        copyUrlBtn.addEventListener('click', () => {
            const urlToCopy = customUrlInput ? customUrlInput.value : window.location.href;
            navigator.clipboard.writeText(urlToCopy).then(() => {
                showToast("Lien copié dans le presse-papier !", "success");
            }).catch(() => {
                showToast("Impossible de copier automatiquement le lien.", "error");
            });
        });
    }
}

/* ============================================================ */
/* 2. NAVIGATION ET GESTION DES MODALES                         */
/* ============================================================ */
function setActiveMobileNav(activeBtnId) {
    document.querySelectorAll('.mobile-bottom-nav .mob-nav-item').forEach(btn => {
        btn.classList.toggle('active', btn.id === activeBtnId);
    });
}

function closeRecipeModal() {
    const recipeModal = document.getElementById('recipeModal');
    if (recipeModal) recipeModal.classList.add('hidden');
    editingRecipeId = null;
    formSessionToken++;
    formAiSessionToken++;
    photoSearchRequestToken++;
    coverPhotoApplyToken++;
    urlCandidateImages = [];
    urlCandidateSourceUrl = '';
    selectedUrlCoverImage = null;
    photoReplaceTarget = null;
    hideUrlPhotoPickerBanner();
    clearPhotoSearchPanel();
    formPreviewObjectUrls.forEach(u => URL.revokeObjectURL(u));
    formPreviewObjectUrls = [];
    syncBodyModalLock();
}

function setupMoreMenuPopover() {
    const toggleBtn = document.getElementById('openMoreMenuBtn');
    const popover = document.getElementById('moreMenuPopover');
    if (!toggleBtn || !popover) return;

    const closeMenu = () => {
        if (popover.classList.contains('hidden')) return;
        popover.classList.add('hidden');
        toggleBtn.setAttribute('aria-expanded', 'false');
    };

    const toggleMenu = (e) => {
        e.stopPropagation();
        const willOpen = popover.classList.contains('hidden');
        popover.classList.toggle('hidden', !willOpen);
        toggleBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    };

    toggleBtn.addEventListener('click', toggleMenu);

    popover.querySelectorAll('.more-menu-item').forEach(item => {
        item.addEventListener('click', () => {
            closeMenu();
        });
    });

    document.addEventListener('click', (e) => {
        if (!e.target.closest('.more-menu-wrap')) {
            closeMenu();
        }
    });
}

function closeMoreMenuPopover() {
    const toggleBtn = document.getElementById('openMoreMenuBtn');
    const popover = document.getElementById('moreMenuPopover');
    if (popover) popover.classList.add('hidden');
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'false');
}

function syncCreateModeChooser(activeTabId) {
    const manualBtn = document.getElementById('createChoiceManualBtn');
    const scanBtn = document.getElementById('createChoiceScanBtn');
    const urlBtn = document.getElementById('createChoiceUrlBtn');
    const setActive = (btn, isActive) => {
        if (!btn) return;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    };
    setActive(manualBtn, activeTabId === 'text-tab');
    setActive(scanBtn, activeTabId === 'image-tab');
    setActive(urlBtn, activeTabId === 'url-tab');
}

function setupNavigationAndModals() {
    setupMoreMenuPopover();

    const addBtn = document.getElementById('addRecipeBtn');
    const mobAddBtn = document.getElementById('mobAddBtn');
    const mobHomeBtn = document.getElementById('mobHomeBtn');

    const recipeModal = document.getElementById('recipeModal');
    const viewModal = document.getElementById('viewRecipeModal');
    const scannerModal = document.getElementById('scannerModal');
    const deviceModal = document.getElementById('deviceModal');
    const aiModal = document.getElementById('aiSettingsModal');
    const groceryModal = document.getElementById('groceryModal');
    const suggestionsModal = document.getElementById('suggestionsModal');

    const formCloseBtn = document.querySelector('.form-close-btn');
    const viewCloseBtn = document.querySelector('.view-close-btn');
    const scannerCloseBtn = document.querySelector('.scanner-close-btn');
    const aiCloseBtn = document.querySelector('.ai-close-btn');
    const openAiBtn = document.getElementById('openAiSettingsBtn');

    if (openAiBtn) openAiBtn.addEventListener('click', openAiSettingsModal);
    if (aiCloseBtn) aiCloseBtn.addEventListener('click', closeAiSettingsModal);

    // Ouverture formulaire ajout (point d'entrée unique « Créer une recette »)
    const openNewRecipe = () => {
        closeMoreMenuPopover();
        resetRecipeForm();
        recipeModal.classList.remove('hidden');
        syncBodyModalLock();
    };
    if (addBtn) addBtn.addEventListener('click', openNewRecipe);
    if (mobAddBtn) mobAddBtn.addEventListener('click', openNewRecipe);

    // Choix rapides dans la modale « Créer une recette »
    const createChoiceManualBtn = document.getElementById('createChoiceManualBtn');
    const createChoiceScanBtn = document.getElementById('createChoiceScanBtn');
    const createChoiceUrlBtn = document.getElementById('createChoiceUrlBtn');

    if (createChoiceManualBtn) {
        createChoiceManualBtn.addEventListener('click', () => {
            switchFormTab('text-tab');
            document.getElementById('recipeTitle')?.focus();
        });
    }
    if (createChoiceScanBtn) {
        createChoiceScanBtn.addEventListener('click', () => {
            scannerLaunchedFromForm = false;
            editingRecipeId = null;
            recipeModal?.classList.add('hidden');
            resetScannerStudio();
            updateAiKeyStatusUI();
            scannerModal?.classList.remove('hidden');
            syncBodyModalLock();
        });
    }
    if (createChoiceUrlBtn) {
        createChoiceUrlBtn.addEventListener('click', () => {
            switchFormTab('url-tab');
            document.getElementById('recipeUrl')?.focus();
        });
    }

    // Raccourci accueil mobile
    if (mobHomeBtn) {
        mobHomeBtn.addEventListener('click', () => {
            window.scrollTo({ top: 0, behavior: 'smooth' });
            const searchInput = document.getElementById('searchInput');
            if (searchInput) searchInput.value = '';
            const compactSearchInput = document.getElementById('compactSearchInput');
            if (compactSearchInput) compactSearchInput.value = '';
            scanFilterOnly = false;
            favFilterOnly = false;
            activeCollectionId = null;
            document.getElementById('filterScanOnlyBtn')?.classList.remove('active');
            document.getElementById('filterFavOnlyBtn')?.classList.remove('active');
            setActiveMobileNav('mobHomeBtn');
            setActiveCategoryFilter('all');
        });
    }

    const mobGroceryBtn = document.getElementById('mobGroceryBtn');
    if (mobGroceryBtn) {
        mobGroceryBtn.addEventListener('click', () => {
            openGroceryModal();
        });
    }

    const openGroceryBtn = document.getElementById('openGroceryBtn');
    if (openGroceryBtn) {
        openGroceryBtn.addEventListener('click', () => {
            openGroceryModal();
        });
    }

    const closeScannerAndRestoreIfNeeded = () => {
        ocrRequestToken++;
        isOcrRunning = false;
        const quickOcrBtnEl = document.getElementById('quickOcrBtn');
        const chooseOcrBtnEl = document.getElementById('chooseOcrBtn');
        if (quickOcrBtnEl) quickOcrBtnEl.disabled = false;
        if (chooseOcrBtnEl) chooseOcrBtnEl.style.pointerEvents = '';
        document.getElementById('scannerPrepLoader')?.classList.add('hidden');
        document.getElementById('ocrProgressContainer')?.classList.add('hidden');
        scannerModal.classList.add('hidden');
        if (scannerLaunchedFromForm) {
            scannerLaunchedFromForm = false;
            recipeModal.classList.remove('hidden');
        }
        syncBodyModalLock();
    };

    const closeViewModal = () => {
        viewModal.classList.add('hidden');
        syncBodyModalLock();
    };

    // Fermetures
    if (formCloseBtn) formCloseBtn.addEventListener('click', closeRecipeModal);
    if (viewCloseBtn) viewCloseBtn.addEventListener('click', closeViewModal);
    if (scannerCloseBtn) scannerCloseBtn.addEventListener('click', closeScannerAndRestoreIfNeeded);

    // Fermeture par clic sur l'arrière-plan
    window.addEventListener('click', (e) => {
        if (e.target === recipeModal) closeRecipeModal();
        if (e.target === viewModal) closeViewModal();
        if (e.target === scannerModal) closeScannerAndRestoreIfNeeded();
        if (e.target === deviceModal) {
            deviceModal.classList.add('hidden');
            syncBodyModalLock();
        }
        if (e.target === aiModal) closeAiSettingsModal();
        if (e.target === suggestionsModal) {
            suggestionsModal.classList.add('hidden');
            syncBodyModalLock();
        }
        const collectionModal = document.getElementById('collectionModal');
        if (e.target === collectionModal) {
            collectionModal.classList.add('hidden');
            syncBodyModalLock();
        }
        const assignCollectionModal = document.getElementById('assignCollectionModal');
        if (e.target === assignCollectionModal) {
            assignCollectionModal.classList.add('hidden');
            syncBodyModalLock();
        }
        const plannerPickModal = document.getElementById('plannerPickModal');
        if (e.target === plannerPickModal) {
            closePlannerPickModal();
        }
        const plannerModal = document.getElementById('plannerModal');
        if (e.target === plannerModal) {
            closePlannerModal();
        }
    });

    // Touche Échap : ferme uniquement la couche active la plus haute
    window.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;

        const lightboxModal = document.getElementById('photoLightboxModal');
        if (lightboxModal && !lightboxModal.classList.contains('hidden')) {
            closePhotoLightbox();
            return;
        }
        const plannerPickModal = document.getElementById('plannerPickModal');
        if (plannerPickModal && !plannerPickModal.classList.contains('hidden')) {
            closePlannerPickModal();
            return;
        }
        const plannerModal = document.getElementById('plannerModal');
        if (plannerModal && !plannerModal.classList.contains('hidden')) {
            closePlannerModal();
            return;
        }
        const assignCollectionModal = document.getElementById('assignCollectionModal');
        if (assignCollectionModal && !assignCollectionModal.classList.contains('hidden')) {
            assignCollectionModal.classList.add('hidden');
            syncBodyModalLock();
            return;
        }
        const collectionModal = document.getElementById('collectionModal');
        if (collectionModal && !collectionModal.classList.contains('hidden')) {
            collectionModal.classList.add('hidden');
            syncBodyModalLock();
            return;
        }
        const moreMenuPopover = document.getElementById('moreMenuPopover');
        if (moreMenuPopover && !moreMenuPopover.classList.contains('hidden')) {
            closeMoreMenuPopover();
            return;
        }
        if (document.querySelector('.card-action-menu:not(.hidden)')) {
            closeAllCardActionMenus();
            return;
        }
        const cookOverlay = document.getElementById('cookModeOverlay');
        if (cookOverlay && !cookOverlay.classList.contains('hidden')) {
            exitCookMode();
            return;
        }
        if (aiModal && !aiModal.classList.contains('hidden')) {
            closeAiSettingsModal();
            return;
        }
        if (groceryModal && !groceryModal.classList.contains('hidden')) {
            closeGroceryModal();
            return;
        }
        if (suggestionsModal && !suggestionsModal.classList.contains('hidden')) {
            suggestionsModal.classList.add('hidden');
            syncBodyModalLock();
            return;
        }
        if (scannerModal && !scannerModal.classList.contains('hidden')) {
            closeScannerAndRestoreIfNeeded();
            return;
        }
        if (recipeModal && !recipeModal.classList.contains('hidden')) {
            closeRecipeModal();
            return;
        }
        if (viewModal && !viewModal.classList.contains('hidden')) {
            closeViewModal();
            return;
        }
        if (deviceModal && !deviceModal.classList.contains('hidden')) {
            deviceModal.classList.add('hidden');
            syncBodyModalLock();
        }
    });
}

/* ============================================================ */
/* 3. STUDIO PHOTO & SCANNER MULTI-PAGES                        */
/* ============================================================ */
function releaseCanvasMemory(canvas) {
    if (!canvas) return;
    canvas.width = 0;
    canvas.height = 0;
}

/**
 * Compresse et redimensionne un Blob/File image en JPEG (évite les uploads ou Base64 géants sur mobile)
 */
async function compressImageBlob(blob, maxDim = 1600, quality = 0.85) {
    if (!(blob instanceof Blob)) return null;
    const objectUrl = URL.createObjectURL(blob);
    let tempCanvas = null;
    try {
        const img = await new Promise((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error("Image illisible"));
            el.src = objectUrl;
        });

        let w = img.width;
        let h = img.height;
        if (w > maxDim || h > maxDim) {
            if (w > h) {
                h = Math.round((h * maxDim) / w);
                w = maxDim;
            } else {
                w = Math.round((w * maxDim) / h);
                h = maxDim;
            }
        }

        tempCanvas = document.createElement('canvas');
        tempCanvas.width = w;
        tempCanvas.height = h;
        const ctx = tempCanvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);

        const compressed = await canvasToBlobPromise(tempCanvas, 'image/jpeg', quality);
        return compressed || blob;
    } catch {
        return blob;
    } finally {
        URL.revokeObjectURL(objectUrl);
        releaseCanvasMemory(tempCanvas);
    }
}

/**
 * Affiche / masque l'indicateur de préparation de la photo dans le studio scanner
 */
function setScannerPrepLoading(visible, message = "Préparation de la photo...") {
    const loader = document.getElementById('scannerPrepLoader');
    const msg = document.getElementById('scannerPrepMsg');
    if (msg && visible && message) msg.textContent = message;
    if (loader) loader.classList.toggle('hidden', !visible);
}

function handleScannerImageFile(file, isAppend = false, options = {}) {
    if (!file || (file.type && !file.type.startsWith('image/'))) {
        showToast("Veuillez sélectionner un fichier image valide.", "error");
        return;
    }

    const scanUploadZone = document.getElementById('scanUploadZone');
    const scanEditorArea = document.getElementById('scanEditorArea');

    const shouldAppend = Boolean(isAppend || pendingScannerLoads > 0);
    pendingScannerLoads++;
    const loadEpoch = scannerLoadEpoch;
    const isStaleLoad = () => loadEpoch !== scannerLoadEpoch;

    // Retour visuel immédiat : l'utilisateur voit tout de suite que la photo est prise en compte
    setScannerPrepLoading(true, "Préparation de la photo...");
    try {
        const scannerModalEl = document.getElementById('scannerModal');
        if (scannerModalEl) {
            scannerModalEl.scrollTop = 0;
            const modalScroll = scannerModalEl.querySelector('.modal-content');
            if (modalScroll) modalScroll.scrollTop = 0;
        }
    } catch { }

    // Décrémente toujours une seule fois le compteur et masque le loader quand plus rien n'est en cours
    let settled = false;
    const settleLoad = () => {
        if (settled) return;
        settled = true;
        pendingScannerLoads = Math.max(0, pendingScannerLoads - 1);
        if (pendingScannerLoads === 0) setScannerPrepLoading(false);
    };

    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
        URL.revokeObjectURL(objectUrl);
        if (isStaleLoad()) return;

        let dataUrl = '';
        try {
            // Redimensionner à une taille de travail optimale (max 1800px)
            const maxDim = 1800;
            let w = img.width;
            let h = img.height;
            if (w > maxDim || h > maxDim) {
                if (w > h) {
                    h = Math.round((h * maxDim) / w);
                    w = maxDim;
                } else {
                    w = Math.round((w * maxDim) / h);
                    h = maxDim;
                }
            }

            const tempCanvas = document.createElement('canvas');
            tempCanvas.width = w;
            tempCanvas.height = h;
            try {
                const tempCtx = tempCanvas.getContext('2d');
                tempCtx.drawImage(img, 0, 0, w, h);
                dataUrl = tempCanvas.toDataURL('image/jpeg', 0.90);
            } finally {
                releaseCanvasMemory(tempCanvas);
            }
            if (!dataUrl || dataUrl === 'data:,') {
                throw new Error("Canvas vide (mémoire insuffisante).");
            }
        } catch (err) {
            console.error("Erreur préparation photo scanner:", err);
            settleLoad();
            showToast("Impossible de préparer cette photo sur votre appareil.", "error");
            return;
        }

        const cleanImg = new Image();
        cleanImg.onload = () => {
            if (isStaleLoad()) return;
            try {
                settleLoad();
                const newPageObj = {
                    originalImage: cleanImg,
                    filter: 'scan-doc',
                    rotation: 0,
                    contrast: 15
                };

                const appendNow = shouldAppend && scannedPages.length > 0;
                if (!appendNow) {
                    scannedPages = [newPageObj];
                    activePageIndex = 0;
                } else {
                    scannedPages.push(newPageObj);
                    activePageIndex = scannedPages.length - 1;
                    showToast(`Page ${scannedPages.length} ajoutée ! Cliquez sur « Transcrire avec l'IA » quand toutes les pages sont prêtes.`, "success");
                }

                if (scanUploadZone) scanUploadZone.classList.add('hidden');
                if (scanEditorArea) scanEditorArea.classList.remove('hidden');

                updateScannerPagesBar();
                loadActivePageControls();
                renderScannedImage();

                const shouldAutoAi = options.forceAutoAi === true || (!appendNow && pendingScannerLoads === 0 && isAutoAiScanEnabled());
                if (shouldAutoAi && !isOcrRunning) {
                    const scheduledToken = ocrRequestToken;
                    setTimeout(() => {
                        const scannerModal = document.getElementById('scannerModal');
                        if (
                            scheduledToken === ocrRequestToken &&
                            scannerModal && !scannerModal.classList.contains('hidden') &&
                            scannedPages.length > 0 && !isOcrRunning
                        ) {
                            runGeminiVisionOcr({ autoTriggered: true });
                        }
                    }, 80);
                }
            } catch (err) {
                console.error("Erreur affichage page scannée:", err);
                settleLoad();
                showToast("Impossible de préparer cette photo sur votre appareil.", "error");
            }
        };
        cleanImg.onerror = () => {
            if (isStaleLoad()) return;
            settleLoad();
            showToast("Impossible de préparer l'image sur cet appareil.", "error");
        };
        cleanImg.src = dataUrl;
    };
    img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        if (isStaleLoad()) return;
        settleLoad();
        showToast("Impossible de charger l'image sur cet appareil.", "error");
    };
    img.src = objectUrl;
}

/**
 * Lit une image copiée dans le presse-papier (mobile & desktop) via Clipboard API
 */
async function readImageFromClipboard() {
    if (!navigator.clipboard || typeof navigator.clipboard.read !== 'function') {
        showToast("Le collage direct par bouton n'est pas supporté sur ce navigateur : faites Ctrl+V sur PC ou utilisez « Choisir une image ».", "info");
        return null;
    }

    try {
        const items = await navigator.clipboard.read();
        for (const item of items) {
            const imageType = item.types.find(t => t.startsWith('image/'));
            if (imageType) {
                const blob = await item.getType(imageType);
                if (blob) return blob;
            }
        }
        showToast("Aucune image détectée dans le presse-papier. Copiez une image puis réessayez, ou utilisez « Choisir une image ».", "info");
        return null;
    } catch (err) {
        console.warn("Lecture presse-papier refusée ou impossible:", err);
        showToast("Accès au presse-papier bloqué par le navigateur. Faites Ctrl+V sur PC ou utilisez « Choisir une image ».", "info");
        return null;
    }
}

function setupScannerStudio() {
    const cameraInput = document.getElementById('cameraDirectInput');
    const galleryInput = document.getElementById('galleryFileInput');
    const addAnotherPageInput = document.getElementById('addAnotherPageInput');
    const pasteClipboardBtn = document.getElementById('pasteClipboardBtn');
    const autoAiToggle = document.getElementById('autoAiTranscribeToggle');
    const scanUploadZone = document.getElementById('scanUploadZone');
    const retakeBtn = document.getElementById('retakePhotoBtn');
    const filterPills = document.querySelectorAll('.filter-pill');
    const rotateLeftBtn = document.getElementById('rotateLeftBtn');
    const rotateRightBtn = document.getElementById('rotateRightBtn');
    const contrastRange = document.getElementById('contrastRange');
    const contrastVal = document.getElementById('contrastVal');

    const chooseOcrBtn = document.getElementById('chooseOcrBtn');
    const chooseScanDocBtn = document.getElementById('chooseScanDocBtn');
    const quickOcrBtn = document.getElementById('quickOcrBtn');
    const quickScanOnlyBtn = document.getElementById('quickScanOnlyBtn');

    setAutoAiScanEnabled(isAutoAiScanEnabled());
    if (autoAiToggle) {
        autoAiToggle.addEventListener('change', () => {
            setAutoAiScanEnabled(autoAiToggle.checked);
        });
    }

    if (pasteClipboardBtn) {
        pasteClipboardBtn.addEventListener('click', async () => {
            const blob = await readImageFromClipboard();
            if (blob) {
                handleScannerImageFile(blob, scannedPages.length > 0 || pendingScannerLoads > 0);
            }
        });
    }

    const bindScannerDropZone = (zoneEl) => {
        if (!zoneEl) return;
        zoneEl.addEventListener('dragover', (e) => {
            e.preventDefault();
            zoneEl.classList.add('drag-over');
        });
        zoneEl.addEventListener('dragleave', () => {
            zoneEl.classList.remove('drag-over');
        });
        zoneEl.addEventListener('drop', (e) => {
            e.preventDefault();
            zoneEl.classList.remove('drag-over');
            const files = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
            const validImages = files.filter(f => !f.type || f.type.startsWith('image/'));
            if (validImages.length === 0) return;
            validImages.forEach((f, idx) => {
                const append = scannedPages.length > 0 || pendingScannerLoads > 0 || idx > 0;
                handleScannerImageFile(f, append);
            });
        });
    };
    bindScannerDropZone(scanUploadZone);
    bindScannerDropZone(document.getElementById('scanEditorArea'));

    if (cameraInput) {
        cameraInput.addEventListener('change', (e) => {
            if (e.target.files && e.target.files[0]) {
                handleScannerImageFile(e.target.files[0], false);
                cameraInput.value = '';
            }
        });
    }

    if (galleryInput) {
        galleryInput.addEventListener('change', (e) => {
            if (e.target.files && e.target.files[0]) {
                handleScannerImageFile(e.target.files[0], false);
                galleryInput.value = '';
            }
        });
    }

    // Ajout d'une page supplémentaire (Page 2, 3...)
    if (addAnotherPageInput) {
        addAnotherPageInput.addEventListener('change', (e) => {
            if (e.target.files && e.target.files[0]) {
                handleScannerImageFile(e.target.files[0], true);
                addAnotherPageInput.value = '';
            }
        });
    }

    if (retakeBtn) {
        retakeBtn.addEventListener('click', resetScannerStudio);
    }

    // Gestion des filtres
    filterPills.forEach(pill => {
        pill.addEventListener('click', () => {
            filterPills.forEach(p => p.classList.remove('active'));
            pill.classList.add('active');
            if (scannedPages[activePageIndex]) {
                scannedPages[activePageIndex].filter = pill.dataset.filter;
                renderScannedImage();
            }
        });
    });

    // Rotation (normalisée 0 / 90 / 180 / 270)
    if (rotateLeftBtn) {
        rotateLeftBtn.addEventListener('click', () => {
            if (scannedPages[activePageIndex]) {
                scannedPages[activePageIndex].rotation = ((scannedPages[activePageIndex].rotation - 90) % 360 + 360) % 360;
                renderScannedImage();
            }
        });
    }

    if (rotateRightBtn) {
        rotateRightBtn.addEventListener('click', () => {
            if (scannedPages[activePageIndex]) {
                scannedPages[activePageIndex].rotation = ((scannedPages[activePageIndex].rotation + 90) % 360 + 360) % 360;
                renderScannedImage();
            }
        });
    }

    // Curseur de contraste
    if (contrastRange) {
        contrastRange.addEventListener('input', (e) => {
            const val = parseInt(e.target.value, 10);
            contrastVal.textContent = val;
            if (scannedPages[activePageIndex]) {
                scannedPages[activePageIndex].contrast = val;
                renderScannedImage();
            }
        });
    }

    // Option 1 : Rédiger automatiquement via IA Google Gemini (multi-pages)
    // Active une carte-option non <button> au clavier (Entrée / Espace)
    const bindKeyboardActivation = (el, handler) => {
        if (!el || el.tagName === 'BUTTON') return;
        el.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
                e.preventDefault();
                handler();
            }
        });
    };

    if (chooseOcrBtn) {
        chooseOcrBtn.addEventListener('click', async () => {
            await runGeminiVisionOcr();
        });
        bindKeyboardActivation(chooseOcrBtn, () => runGeminiVisionOcr());
    }

    if (quickOcrBtn) {
        quickOcrBtn.addEventListener('click', async () => {
            await runGeminiVisionOcr();
        });
    }

    const useLocalTesseractBtn = document.getElementById('useLocalTesseractBtn');
    if (useLocalTesseractBtn) {
        useLocalTesseractBtn.addEventListener('click', async () => {
            await runLocalTesseractOcr();
        });
    }

    const scannerConfigureAiBtn = document.getElementById('scannerConfigureAiBtn');
    if (scannerConfigureAiBtn) {
        scannerConfigureAiBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            openAiSettingsModal();
        });
    }

    // Option 2 : Conserver le Scan Manuscrit (multi-pages)
    if (chooseScanDocBtn) {
        chooseScanDocBtn.addEventListener('click', async () => {
            await keepAsHandwrittenScan();
        });
        bindKeyboardActivation(chooseScanDocBtn, () => keepAsHandwrittenScan());
    }

    if (quickScanOnlyBtn) {
        quickScanOnlyBtn.addEventListener('click', async () => {
            await keepAsHandwrittenScan();
        });
    }
}

/**
 * Mise à jour de la barre d'onglets des pages dans le scanner
 */
function updateScannerPagesBar() {
    const list = document.getElementById('scannerPagesList');
    const addBtnText = document.getElementById('addPageBtnText');
    if (!list) return;

    list.innerHTML = '';
    scannedPages.forEach((page, idx) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `page-chip ${idx === activePageIndex ? 'active' : ''}`;
        chip.innerHTML = `<span>Page ${idx + 1}</span>`;

        if (scannedPages.length > 1) {
            const removeIcon = document.createElement('i');
            removeIcon.className = 'fa-solid fa-xmark remove-page-icon';
            removeIcon.title = `Supprimer la page ${idx + 1}`;
            removeIcon.onclick = (e) => {
                e.stopPropagation();
                removeScannedPage(idx);
            };
            chip.appendChild(removeIcon);
        }

        chip.addEventListener('click', () => {
            activePageIndex = idx;
            updateScannerPagesBar();
            loadActivePageControls();
            renderScannedImage();
        });

        list.appendChild(chip);
    });

    if (addBtnText) {
        addBtnText.textContent = `Ajouter la page ${scannedPages.length + 1}...`;
    }
}

function removeScannedPage(index) {
    if (scannedPages.length <= 1) return;
    scannedPages.splice(index, 1);
    if (activePageIndex >= scannedPages.length) {
        activePageIndex = scannedPages.length - 1;
    }
    updateScannerPagesBar();
    loadActivePageControls();
    renderScannedImage();
    showToast("Page supprimée.", "info");
}

function loadActivePageControls() {
    const page = scannedPages[activePageIndex];
    if (!page) return;

    const filterPills = document.querySelectorAll('.filter-pill');
    filterPills.forEach(p => p.classList.toggle('active', p.dataset.filter === page.filter));

    const contrastRange = document.getElementById('contrastRange');
    const contrastVal = document.getElementById('contrastVal');
    if (contrastRange) contrastRange.value = page.contrast;
    if (contrastVal) contrastVal.textContent = page.contrast;
}

// Support du collage direct (Ctrl+V) depuis le presse-papier
function setupPasteSupport() {
    window.addEventListener('paste', (e) => {
        // Ne pas intercepter Ctrl+V si une autre modale incompatible ou le Mode Cuisine est ouvert
        const blockingModalIds = ['cookModeOverlay', 'viewRecipeModal', 'groceryModal', 'aiSettingsModal', 'suggestionsModal', 'deviceModal'];
        const isBlockedByOtherModal = blockingModalIds.some(id => {
            const el = document.getElementById(id);
            return el && !el.classList.contains('hidden');
        });
        if (isBlockedByOtherModal) return;

        const clipboard = e.clipboardData || e.originalEvent?.clipboardData;
        if (!clipboard) return;

        let blob = null;
        const items = clipboard.items;
        if (items) {
            for (const item of items) {
                if (item.type && item.type.indexOf('image') === 0) {
                    blob = item.getAsFile();
                    if (blob) break;
                }
            }
        }
        if (!blob && clipboard.files && clipboard.files.length > 0) {
            const candidate = Array.from(clipboard.files).find(f => !f.type || f.type.startsWith('image/'));
            if (candidate) blob = candidate;
        }
        if (!blob) return;

        const scannerModal = document.getElementById('scannerModal');
        const recipeModal = document.getElementById('recipeModal');
        const wasScannerOpen = scannerModal && !scannerModal.classList.contains('hidden');

        if (!wasScannerOpen && scannerModal) {
            if (recipeModal && !recipeModal.classList.contains('hidden')) {
                scannerLaunchedFromForm = true;
                recipeModal.classList.add('hidden');
            } else {
                scannerLaunchedFromForm = false;
                editingRecipeId = null;
            }
            resetScannerStudio();
            updateAiKeyStatusUI();
            scannerModal.classList.remove('hidden');
            syncBodyModalLock();
        }

        const isAppend = Boolean(wasScannerOpen && (scannedPages.length > 0 || pendingScannerLoads > 0));
        handleScannerImageFile(blob, isAppend);
        if (!isAppend) {
            showToast(isAutoAiScanEnabled() ? "Image collée : analyse IA lancée !" : "Image collée dans le studio scanner !", "info");
        }
    });
}

function resetScannerStudio() {
    // Annule toute analyse IA / enregistrement en cours et libère tous les verrous
    ocrRequestToken++;
    scannerLoadEpoch++;
    isOcrRunning = false;
    isSavingScan = false;
    pendingScannerLoads = 0;
    scannedPages = [];
    activePageIndex = 0;

    const quickOcrBtnEl = document.getElementById('quickOcrBtn');
    const chooseOcrBtnEl = document.getElementById('chooseOcrBtn');
    const quickScanOnlyBtnEl = document.getElementById('quickScanOnlyBtn');
    const chooseScanDocBtnEl = document.getElementById('chooseScanDocBtn');
    if (quickOcrBtnEl) quickOcrBtnEl.disabled = false;
    if (chooseOcrBtnEl) chooseOcrBtnEl.style.pointerEvents = '';
    if (quickScanOnlyBtnEl) quickScanOnlyBtnEl.disabled = false;
    if (chooseScanDocBtnEl) chooseScanDocBtnEl.style.pointerEvents = '';
    setScannerPrepLoading(false);

    const canvas = document.getElementById('scannerCanvas');
    if (canvas) {
        releaseCanvasMemory(canvas);
    }

    const cameraInput = document.getElementById('cameraDirectInput');
    const galleryInput = document.getElementById('galleryFileInput');
    const addAnotherInput = document.getElementById('addAnotherPageInput');
    if (cameraInput) cameraInput.value = '';
    if (galleryInput) galleryInput.value = '';
    if (addAnotherInput) addAnotherInput.value = '';

    document.getElementById('scanUploadZone')?.classList.remove('hidden');
    document.getElementById('scanEditorArea')?.classList.add('hidden');
    document.getElementById('ocrProgressContainer')?.classList.add('hidden');
    const scannerErr = document.getElementById('scannerErrorBox');
    if (scannerErr) {
        scannerErr.classList.add('hidden');
        scannerErr.innerHTML = '';
    }
}

/**
 * Rendu de la page active sur le canvas du studio
 */
function renderScannedImage() {
    const page = scannedPages[activePageIndex];
    if (!page || !page.originalImage) return;

    const canvas = document.getElementById('scannerCanvas');
    renderPageToCanvasElement(page, canvas);
}

/**
 * Dessine une page avec ses filtres et rotation sur un élément canvas donné
 */
function renderPageToCanvasElement(page, canvas) {
    const img = page.originalImage;
    const ctx = canvas.getContext('2d');

    const rad = (page.rotation * Math.PI) / 180;
    const isSideways = Math.abs(page.rotation % 180) === 90;

    canvas.width = isSideways ? img.height : img.width;
    canvas.height = isSideways ? img.width : img.height;

    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(rad);
    ctx.drawImage(img, -img.width / 2, -img.height / 2);
    ctx.restore();

    if (page.filter !== 'original' || page.contrast !== 0) {
        applyScanFilter(ctx, canvas.width, canvas.height, page.filter, page.contrast);
    }
}

function createProcessedCanvasForPage(page) {
    const c = document.createElement('canvas');
    renderPageToCanvasElement(page, c);
    return c;
}

/**
 * Crée un canvas optimisé pour l'IA Gemini Vision (max 1600px pour éviter la saturation mémoire mobile et accélérer l'analyse).
 * Par défaut (applyFilter = false), l'IA reçoit l'image originale nette sans blanchiment destructif pour préserver l'encre pâle et les captures d'écran.
 */
function createOcrCanvasForPage(page, maxDim = 1600, applyFilter = false) {
    const img = page.originalImage;
    const isSideways = Math.abs(page.rotation % 180) === 90;
    const fullW = isSideways ? img.height : img.width;
    const fullH = isSideways ? img.width : img.height;

    let targetW = fullW;
    let targetH = fullH;
    if (targetW > maxDim || targetH > maxDim) {
        if (targetW > targetH) {
            targetH = Math.round((targetH * maxDim) / targetW);
            targetW = maxDim;
        } else {
            targetW = Math.round((targetW * maxDim) / targetH);
            targetH = maxDim;
        }
    }

    const c = document.createElement('canvas');
    c.width = targetW;
    c.height = targetH;
    const ctx = c.getContext('2d');

    const rad = (page.rotation * Math.PI) / 180;
    ctx.save();
    ctx.translate(c.width / 2, c.height / 2);
    ctx.rotate(rad);
    const drawW = isSideways ? c.height : c.width;
    const drawH = isSideways ? c.width : c.height;
    ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();

    if (applyFilter && (page.filter !== 'original' || page.contrast !== 0)) {
        applyScanFilter(ctx, c.width, c.height, page.filter, page.contrast);
    }
    return c;
}

function canvasToBlobPromise(canvas, format = 'image/jpeg', quality = 0.92) {
    return new Promise(resolve => canvas.toBlob(resolve, format, quality));
}

/**
 * Algorithme de filtrage de scan de documents
 * Blanchit le fond tout en préservant et contrastant l'encre manuscrite
 */
function applyScanFilter(ctx, width, height, mode, contrastVal) {
    const imgData = ctx.getImageData(0, 0, width, height);
    const data = imgData.data;

    // Facteur de contraste
    const factor = (259 * (contrastVal + 255)) / (255 * (259 - contrastVal));

    for (let i = 0; i < data.length; i += 4) {
        let r = data[i];
        let g = data[i + 1];
        let b = data[i + 2];

        if (contrastVal !== 0) {
            r = factor * (r - 128) + 128;
            g = factor * (g - 128) + 128;
            b = factor * (b - 128) + 128;
            r = Math.min(255, Math.max(0, r));
            g = Math.min(255, Math.max(0, g));
            b = Math.min(255, Math.max(0, b));
        }

        const gray = 0.299 * r + 0.587 * g + 0.114 * b;

        if (mode === 'scan-doc') {
            if (gray > 140) {
                const boost = Math.min(255, gray + (255 - gray) * 0.82);
                data[i] = boost;
                data[i + 1] = boost;
                data[i + 2] = boost;
            } else {
                data[i] = Math.max(0, r * 0.65);
                data[i + 1] = Math.max(0, g * 0.65);
                data[i + 2] = Math.max(0, b * 0.65);
            }
        } else if (mode === 'scan-bw') {
            const threshold = 142;
            const val = gray < threshold ? 15 : 255;
            data[i] = val;
            data[i + 1] = val;
            data[i + 2] = val;
        } else if (mode === 'vintage') {
            const sepiaR = (gray * 1.05) + 25;
            const sepiaG = (gray * 0.95) + 15;
            const sepiaB = (gray * 0.78) + 5;
            data[i] = Math.min(255, Math.max(0, sepiaR));
            data[i + 1] = Math.min(255, Math.max(0, sepiaG));
            data[i + 2] = Math.min(255, Math.max(0, sepiaB));
        } else {
            data[i] = r;
            data[i + 1] = g;
            data[i + 2] = b;
        }
    }

    ctx.putImageData(imgData, 0, 0);
}

/* ============================================================ */
/* 4. OPTION 1 : DÉCHIFFREMENT IA GOOGLE GEMINI VISION          */
/* ============================================================ */

async function callEdgeProxy(payload, timeoutMs = 15000) {
    let timer = null;
    try {
        const controller = new AbortController();
        timer = setTimeout(() => controller.abort(), timeoutMs);
        const response = await fetch(EDGE_PROXY_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'apikey': SUPABASE_ANON_KEY,
                'Authorization': `Bearer ${SUPABASE_ANON_KEY}`
            },
            signal: controller.signal,
            body: JSON.stringify(payload)
        });
        clearTimeout(timer);

        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.ok === false) {
            const err = new Error(data.error || `Erreur serveur proxy (HTTP ${response.status})`);
            err.status = data.status || response.status;
            err.code = data.code || '';
            throw err;
        }
        return data;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

async function checkEdgeProxyHealth() {
    try {
        const data = await callEdgeProxy({ action: 'health' }, 3500);
        edgeProxyState = {
            checked: true,
            available: Boolean(data && data.ok),
            hasServerKey: Boolean(data && data.hasGeminiKey)
        };
    } catch {
        edgeProxyState = {
            checked: true,
            available: false,
            hasServerKey: false
        };
    }
    updateAiKeyStatusUI();
    return edgeProxyState;
}

function getGeminiApiKey() {
    return (localStorage.getItem('anne_gemini_api_key') || '').trim();
}

async function setGeminiApiKey(key) {
    const trimmed = (key || '').trim();
    cachedGeminiModels = null;
    if (trimmed) {
        localStorage.setItem('anne_gemini_api_key', trimmed);
    } else {
        localStorage.removeItem('anne_gemini_api_key');
    }
    updateAiKeyStatusUI();

    // Si le mode sécurisé serveur est actif, ne jamais ré-exposer la clé dans la table publique recipes
    if (edgeProxyState.hasServerKey) {
        return;
    }

    // Repli rétro-compatible uniquement tant que l'Edge Function serveur n'est pas configurée
    if (supabaseClient) {
        try {
            const { data } = await supabaseClient
                .from('recipes')
                .select('id')
                .eq('title', '__APP_CONFIG__')
                .maybeSingle();

            const configPayload = {
                title: '__APP_CONFIG__',
                type: 'system_config',
                keywords: ['config'],
                content: JSON.stringify({ gemini_api_key: trimmed }),
                url: null,
                image_url: null
            };

            if (data && data.id) {
                await supabaseClient.from('recipes').update(configPayload).eq('id', data.id);
                hasLegacyCloudKey = Boolean(trimmed);
            } else if (trimmed) {
                await supabaseClient.from('recipes').insert([configPayload]);
                hasLegacyCloudKey = true;
            }
            updateAiKeyStatusUI();
        } catch (err) {
            console.warn("Échec synchronisation clé cloud:", err);
        }
    }
}

async function purgeLegacyCloudKey() {
    if (!supabaseClient) return;
    try {
        const { error } = await supabaseClient
            .from('recipes')
            .delete()
            .eq('title', '__APP_CONFIG__');

        if (error) throw error;
        hasLegacyCloudKey = false;
        updateAiKeyStatusUI();
        showToast("Ancienne clé supprimée de la base publique. Vos appels passent désormais par le serveur sécurisé !", "success");
    } catch (err) {
        console.error("Erreur purge clé legacy:", err);
        showToast("Impossible de supprimer la ligne __APP_CONFIG__ (vérifiez les droits Supabase).", "error");
    }
}

/**
 * Synchronise la clé API depuis Supabase si le mode sécurisé serveur n'est pas encore activé
 */
async function syncCloudApiKey() {
    if (!supabaseClient) return;
    try {
        const { data } = await supabaseClient
            .from('recipes')
            .select('id, content')
            .eq('title', '__APP_CONFIG__')
            .maybeSingle();

        hasLegacyCloudKey = Boolean(data && data.id);

        if (edgeProxyState.hasServerKey) {
            updateAiKeyStatusUI();
            return;
        }

        const currentLocalKey = getGeminiApiKey();

        if (data && data.content) {
            try {
                const conf = JSON.parse(data.content);
                if (conf && conf.gemini_api_key && conf.gemini_api_key.trim()) {
                    if (!currentLocalKey) {
                        localStorage.setItem('anne_gemini_api_key', conf.gemini_api_key.trim());
                        updateAiKeyStatusUI();
                        console.log("Clé Gemini synchronisée depuis Supabase pour cet appareil.");
                    }
                } else if (currentLocalKey) {
                    await supabaseClient.from('recipes').update({
                        content: JSON.stringify({ gemini_api_key: currentLocalKey })
                    }).eq('id', data.id);
                }
            } catch (e) { }
        } else if (currentLocalKey) {
            await supabaseClient.from('recipes').insert([{
                title: '__APP_CONFIG__',
                type: 'system_config',
                keywords: ['config'],
                content: JSON.stringify({ gemini_api_key: currentLocalKey }),
                url: null,
                image_url: null
            }]);
            hasLegacyCloudKey = true;
        }
        updateAiKeyStatusUI();
    } catch (err) {
        console.warn("Synchronisation clé cloud:", err);
    }
}

function updateAiKeyStatusUI() {
    const key = getGeminiApiKey();
    const hasServerKey = Boolean(edgeProxyState && edgeProxyState.hasServerKey);
    const hasKey = hasServerKey || Boolean(key);

    // Badge dans l'en-tête
    const headerBtn = document.getElementById('openAiSettingsBtn');
    const headerBadge = document.getElementById('headerAiBadge');
    if (headerBtn) {
        headerBtn.classList.toggle('header-ai-active', hasKey);
        headerBtn.title = hasServerKey
            ? "IA Gemini sécurisée côté serveur Supabase"
            : (hasKey ? "IA Gemini active : prête pour transcrire les recettes manuscrites" : "Configurer l'IA Google Gemini");
    }
    if (headerBadge) {
        if (hasServerKey) {
            headerBadge.innerHTML = '<i class="fa-solid fa-shield-halved" style="color:#6ee7b7;"></i> IA Sécurisée';
        } else if (hasKey) {
            headerBadge.innerHTML = '<i class="fa-solid fa-circle-check" style="color:#6ee7b7;"></i> IA Prête';
        } else {
            headerBadge.textContent = 'IA Gemini';
        }
    }

    // Pilule dans le scanner
    const pill = document.getElementById('scannerAiKeyPill');
    const configBtn = document.getElementById('scannerConfigureAiBtn');
    if (pill) {
        if (hasServerKey) {
            pill.className = 'badge-pill ai-active';
            pill.innerHTML = '<i class="fa-solid fa-shield-halved"></i> IA Sécurisée (Serveur)';
        } else if (hasKey) {
            pill.className = 'badge-pill ai-active';
            pill.innerHTML = '<i class="fa-solid fa-circle-check"></i> IA Gemini Prête';
        } else {
            pill.className = 'badge-pill ai-missing';
            pill.innerHTML = '<i class="fa-solid fa-circle-exclamation"></i> Clé Gemini requise';
        }
    }
    if (configBtn) {
        configBtn.textContent = hasServerKey ? "Voir l'état serveur" : (hasKey ? "Modifier la clé" : "Configurer la clé gratuite");
    }

    // Bandeau de sécurité dans la modale IA
    const securityBanner = document.getElementById('edgeSecurityBanner');
    if (securityBanner) {
        if (hasServerKey) {
            securityBanner.className = 'edge-security-banner secure';
            securityBanner.innerHTML = `
                <i class="fa-solid fa-shield-halved"></i>
                <div>
                    <strong>Mode Sécurisé Serveur Actif (Supabase Edge Function)</strong>
                    <p>Votre clé Gemini est protégée côté serveur et les imports web contournent les blocages CORS sans proxy public.</p>
                </div>`;
        } else if (edgeProxyState.available) {
            securityBanner.className = 'edge-security-banner legacy';
            securityBanner.innerHTML = `
                <i class="fa-solid fa-circle-info"></i>
                <div>
                    <strong>Fonction Edge détectée — Secret manquant</strong>
                    <p>Ajoutez le secret <code>GEMINI_API_KEY</code> dans les réglages Edge Functions de Supabase pour activer le mode 100 % sécurisé.</p>
                </div>`;
        } else {
            securityBanner.className = 'edge-security-banner legacy';
            securityBanner.innerHTML = `
                <i class="fa-solid fa-key"></i>
                <div>
                    <strong>Mode Clé Navigateur (Repli local)</strong>
                    <p>Pour sécuriser la clé côté serveur et accélérer les imports web, déployez la fonction <code>bright-responder</code> décrite dans <code>supabase/README.md</code>.</p>
                </div>`;
        }
    }

    // Bouton de nettoyage de l'ancienne clé __APP_CONFIG__ exposée
    const purgeBtn = document.getElementById('purgeLegacyCloudKeyBtn');
    if (purgeBtn) {
        purgeBtn.classList.toggle('hidden', !(hasLegacyCloudKey && hasServerKey));
    }

    // Bouton de suppression dans la modale
    const deleteBtn = document.getElementById('deleteAiKeyBtn');
    if (deleteBtn) {
        deleteBtn.classList.toggle('hidden', !key);
    }
}

function openAiSettingsModal() {
    const modal = document.getElementById('aiSettingsModal');
    const input = document.getElementById('geminiApiKeyInput');
    const testResult = document.getElementById('aiTestResult');

    if (!modal) return;
    if (input) input.value = getGeminiApiKey();
    if (testResult) {
        testResult.className = 'ai-test-result hidden';
        testResult.textContent = '';
    }
    updateAiKeyStatusUI();
    modal.classList.remove('hidden');
    syncBodyModalLock();
}

function closeAiSettingsModal() {
    const modal = document.getElementById('aiSettingsModal');
    if (modal) modal.classList.add('hidden');
    syncBodyModalLock();
}

function setupAiSettings() {
    const input = document.getElementById('geminiApiKeyInput');
    const toggleBtn = document.getElementById('toggleApiKeyVisibility');
    const saveBtn = document.getElementById('saveAiKeyBtn');
    const deleteBtn = document.getElementById('deleteAiKeyBtn');
    const testBtn = document.getElementById('testAiKeyBtn');
    const purgeBtn = document.getElementById('purgeLegacyCloudKeyBtn');
    const testResult = document.getElementById('aiTestResult');

    if (toggleBtn && input) {
        toggleBtn.addEventListener('click', () => {
            const isPassword = input.type === 'password';
            input.type = isPassword ? 'text' : 'password';
            toggleBtn.innerHTML = isPassword ? '<i class="fa-solid fa-eye-slash"></i>' : '<i class="fa-solid fa-eye"></i>';
        });
    }

    if (saveBtn) {
        saveBtn.addEventListener('click', async () => {
            const key = input ? input.value.trim() : '';
            if (!key) {
                showToast("Veuillez saisir votre clé API Gemini.", "error");
                return;
            }
            await setGeminiApiKey(key);
            showToast("Clé IA Gemini enregistrée avec succès !", "success");
            closeAiSettingsModal();

            // Si le scanner est ouvert avec des pages en attente, lancer la transcription
            if (scannedPages.length > 0 && !document.getElementById('scannerModal').classList.contains('hidden')) {
                runGeminiVisionOcr();
            }
        });
    }

    if (deleteBtn) {
        deleteBtn.addEventListener('click', async () => {
            if (confirm("Supprimer la clé API Gemini de cet appareil ?")) {
                await setGeminiApiKey('');
                if (input) input.value = '';
                showToast("Clé Gemini supprimée.", "info");
                closeAiSettingsModal();
            }
        });
    }

    if (purgeBtn) {
        purgeBtn.addEventListener('click', async () => {
            purgeBtn.disabled = true;
            await purgeLegacyCloudKey();
            purgeBtn.disabled = false;
        });
    }

    if (testBtn) {
        testBtn.addEventListener('click', async () => {
            const key = input ? input.value.trim() : '';
            if (!key && !edgeProxyState.hasServerKey) {
                showToast("Veuillez d'abord saisir une clé pour la tester.", "error");
                return;
            }

            testBtn.disabled = true;
            testBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Test en cours...';
            if (testResult) {
                testResult.className = 'ai-test-result';
                testResult.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Test de connexion aux serveurs Google Gemini...';
                testResult.classList.remove('hidden');
            }

            try {
                const res = await testGeminiApiKey(key);
                const modeLabel = res.via === 'edge' ? ' (via serveur sécurisé)' : '';
                if (testResult) {
                    testResult.className = 'ai-test-result success';
                    testResult.innerHTML = `<i class="fa-solid fa-circle-check"></i> <strong>Connexion réussie${modeLabel} !</strong> Le modèle <em>${escapeHtml(res.model)}</em> répond parfaitement.`;
                }
                showToast("Connexion Gemini valide !", "success");
            } catch (err) {
                const classified = classifyAppError(err, 'ai-test');
                if (testResult) {
                    testResult.className = 'ai-test-result error';
                    testResult.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> <strong>${escapeHtml(classified.title)} :</strong> ${escapeHtml(classified.message)}`;
                }
                showToast(classified.title, "error");
            } finally {
                testBtn.disabled = false;
                testBtn.innerHTML = '<i class="fa-solid fa-vial-circle-check"></i> Tester la clé';
            }
        });
    }
}

// Modèles Gemini par ordre de priorité (3.8-flash recommandé par Google, 2.5-flash-lite en repli ultra-rapide)
const GEMINI_DEFAULT_MODELS = [
    'gemini-3.8-flash',
    'gemini-3.5-flash',
    'gemini-3.1-flash-lite',
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite'
];

let cachedGeminiModels = null;

function buildGeminiGenConfig(model, baseConfig = {}) {
    const config = { ...baseConfig };
    // Désactiver le budget de réflexion interne sur les modèles 2.5 pour des réponses en ~1-2 s (évite les 504)
    if (model && model.startsWith('gemini-2.5-')) {
        config.thinkingConfig = { thinkingBudget: 0 };
    }
    return config;
}

function shouldFallbackFromEdgeError(err, apiKey) {
    if (!apiKey || !err) return false;
    const status = typeof err.status === 'number' ? err.status : 0;
    const code = err.code || '';
    return code === 'TIMEOUT' || code === 'UNKNOWN_ACTION' || code === 'NETWORK_ERROR' || status === 504 || status === 502 || status === 503;
}

function promoteWorkingGeminiModel(model) {
    if (!model) return;
    const base = Array.isArray(cachedGeminiModels) && cachedGeminiModels.length > 0
        ? cachedGeminiModels
        : GEMINI_DEFAULT_MODELS;
    cachedGeminiModels = [model, ...base.filter(m => m !== model)];
}

async function getGeminiCandidateModels(apiKey) {
    if (cachedGeminiModels && cachedGeminiModels.length > 0) {
        return cachedGeminiModels;
    }
    return GEMINI_DEFAULT_MODELS;
}

async function fetchAvailableGeminiModels(apiKey) {
    if (!apiKey) return GEMINI_DEFAULT_MODELS;
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4000);
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`, {
            signal: controller.signal
        });
        clearTimeout(timer);

        if (res.ok) {
            const data = await res.json();
            if (Array.isArray(data.models)) {
                const available = data.models
                    .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
                    .map(m => m.name.replace(/^models\//, ''))
                    .filter(name => !name.includes('2.0'));

                const ordered = [];
                GEMINI_DEFAULT_MODELS.forEach(m => {
                    if (available.includes(m) && !ordered.includes(m)) ordered.push(m);
                });
                available.filter(m => m.includes('flash')).forEach(m => {
                    if (!ordered.includes(m)) ordered.push(m);
                });
                available.forEach(m => {
                    if (!ordered.includes(m)) ordered.push(m);
                });

                if (ordered.length > 0) {
                    cachedGeminiModels = ordered;
                    return cachedGeminiModels;
                }
            }
        }
    } catch (e) {
        console.warn("Échec requête liste modèles Gemini:", e);
    }
    return GEMINI_DEFAULT_MODELS;
}

async function testGeminiApiKey(apiKey) {
    if (edgeProxyState.hasServerKey && !apiKey) {
        const data = await callEdgeProxy({ action: 'gemini-test' }, 20000);
        return { success: true, model: data.model, via: 'edge' };
    }

    if (edgeProxyState.hasServerKey && apiKey) {
        try {
            const data = await callEdgeProxy({ action: 'gemini-test' }, 20000);
            return { success: true, model: data.model, via: 'edge' };
        } catch (err) {
            if (!shouldFallbackFromEdgeError(err, apiKey)) throw err;
            console.warn("Edge gemini-test timeout/indisponible, repli clé locale:", err.message);
        }
    }

    if (!apiKey) {
        const err = new Error("Clé manquante.");
        err.status = 401;
        err.code = 'INVALID_KEY';
        throw err;
    }

    const attemptList = async (models) => {
        let lastErr = null;
        let sawNotFound = false;

        for (const model of models) {
            let timer = null;
            try {
                const controller = new AbortController();
                timer = setTimeout(() => controller.abort(), 8000);
                const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
                const response = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    signal: controller.signal,
                    body: JSON.stringify({
                        contents: [{ parts: [{ text: "Bonjour, réponds simplement avec le mot 'FONCTIONNE'." }] }],
                        generationConfig: buildGeminiGenConfig(model, { temperature: 0 })
                    })
                });
                clearTimeout(timer);

                if (response.ok) {
                    promoteWorkingGeminiModel(model);
                    return { ok: true, model };
                }

                const errJson = await response.json().catch(() => ({}));
                const err = new Error(errJson?.error?.message || `Erreur HTTP ${response.status}`);
                err.status = response.status;
                if (response.status === 401 || response.status === 403 || response.status === 429) {
                    throw err;
                }
                if (response.status === 404) sawNotFound = true;
                lastErr = err;
            } catch (err) {
                if (err && (err.status === 401 || err.status === 403 || err.status === 429)) {
                    throw err;
                }
                lastErr = err;
            } finally {
                if (timer) clearTimeout(timer);
            }
        }
        return { ok: false, sawNotFound, lastErr };
    };

    const models = await getGeminiCandidateModels(apiKey);
    const firstTry = await attemptList(models);
    if (firstTry.ok) return { success: true, model: firstTry.model, via: 'direct' };

    if (firstTry.sawNotFound && !cachedGeminiModels) {
        const refreshed = await fetchAvailableGeminiModels(apiKey);
        const retry = await attemptList(refreshed);
        if (retry.ok) return { success: true, model: retry.model, via: 'direct' };
        if (retry.lastErr) throw retry.lastErr;
    }

    throw firstTry.lastErr || new Error("Impossible de joindre Google Gemini.");
}

/**
 * Appel à l'IA Google Gemini Vision pour transcrire une ou plusieurs pages de recette
 */
async function callGeminiVision(apiKey, imagesBase64) {
    if (edgeProxyState.hasServerKey) {
        try {
            const data = await callEdgeProxy({ action: 'gemini-vision', imagesBase64 }, 42000);
            if (data && data.recipe) {
                if (data.recipe.found === false) {
                    const err = new Error(data.recipe.reason || "Aucun texte de recette lisible sur cette image.");
                    err.code = 'NO_RECIPE_FOUND';
                    throw err;
                }
                return data.recipe;
            }
            const emptyErr = new Error("Le serveur IA a répondu sans recette exploitable.");
            emptyErr.code = 'INVALID_AI_JSON';
            throw emptyErr;
        } catch (err) {
            const canFallbackLocally = Boolean(apiKey) && err && err.code === 'INVALID_AI_JSON';
            if (!canFallbackLocally && !shouldFallbackFromEdgeError(err, apiKey)) throw err;
            console.warn("Edge gemini-vision timeout/indisponible, repli clé locale:", err.message);
        }
    }

    if (!apiKey) {
        const err = new Error("Clé Gemini requise.");
        err.status = 401;
        err.code = 'INVALID_KEY';
        throw err;
    }

    const parts = [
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
}`
        }
    ];

    imagesBase64.forEach((b64) => {
        parts.push({
            inline_data: {
                mime_type: "image/jpeg",
                data: b64
            }
        });
    });

    const attemptVision = async (models) => {
        let lastError = null;
        let sawNotFound = false;

        for (const model of models) {
            let timer = null;
            try {
                const controller = new AbortController();
                timer = setTimeout(() => controller.abort(), 25000); // 25s max pour l'analyse vision

                const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
                const response = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    signal: controller.signal,
                    body: JSON.stringify({
                        contents: [{ parts }],
                        generationConfig: buildGeminiGenConfig(model, {
                            temperature: 0,
                            response_mime_type: "application/json"
                        })
                    })
                });
                clearTimeout(timer);

                if (!response.ok) {
                    const errJson = await response.json().catch(() => ({}));
                    const err = new Error(errJson?.error?.message || `HTTP ${response.status}`);
                    err.status = response.status;
                    if (response.status === 401 || response.status === 403 || response.status === 413 || response.status === 429) {
                        throw err;
                    }
                    if (response.status === 404) sawNotFound = true;
                    throw err;
                }

                const data = await response.json();
                const textResponse = data.candidates?.[0]?.content?.parts?.[0]?.text;
                if (!textResponse) throw new Error("Réponse vide de Gemini");

                let cleanJsonStr = textResponse.trim();
                if (cleanJsonStr.startsWith('```')) {
                    cleanJsonStr = cleanJsonStr.replace(/^```(json)?\n?/, '').replace(/\n?```$/, '').trim();
                }

                const parsed = JSON.parse(cleanJsonStr);
                promoteWorkingGeminiModel(model);
                if (parsed && parsed.found === false) {
                    const notFoundErr = new Error(parsed.reason || "Aucun texte de recette lisible sur cette image.");
                    notFoundErr.code = 'NO_RECIPE_FOUND';
                    throw notFoundErr;
                }
                return { ok: true, parsed };
            } catch (err) {
                console.warn(`Échec Gemini Vision avec le modèle ${model}:`, err);
                if (err && (err.code === 'NO_RECIPE_FOUND' || err.status === 401 || err.status === 403 || err.status === 413 || err.status === 429)) {
                    throw err;
                }
                lastError = err;
            } finally {
                if (timer) clearTimeout(timer);
            }
        }
        return { ok: false, sawNotFound, lastError };
    };

    const models = await getGeminiCandidateModels(apiKey);
    const firstTry = await attemptVision(models);
    if (firstTry.ok) return firstTry.parsed;

    if (firstTry.sawNotFound && !cachedGeminiModels) {
        const refreshed = await fetchAvailableGeminiModels(apiKey);
        const retry = await attemptVision(refreshed);
        if (retry.ok) return retry.parsed;
        if (retry.lastError) throw retry.lastError;
    }

    throw firstTry.lastError || new Error("Impossible de communiquer avec Google Gemini.");
}

/**
 * Extrait les données JSON-LD ou microdonnées Schema.org Recipe d'un document HTML
 */
function collectJsonLdNodes(node, out = []) {
    if (!node) return out;
    if (Array.isArray(node)) {
        for (const entry of node) collectJsonLdNodes(entry, out);
        return out;
    }
    if (typeof node === 'object') {
        out.push(node);
        if (Array.isArray(node['@graph'])) {
            collectJsonLdNodes(node['@graph'], out);
        }
    }
    return out;
}

function extractSchemaRecipeFromHtml(html, pageUrl) {
    try {
        const parser = new DOMParser();
        const doc = parser.parseFromString(html, 'text/html');

        // 1. Chercher récursivement dans toutes les balises JSON-LD (<script type="application/ld+json">)
        const jsonLdScripts = doc.querySelectorAll('script[type="application/ld+json"]');
        let partialSchema = null;
        for (const script of jsonLdScripts) {
            try {
                const data = JSON.parse(script.textContent);
                const items = collectJsonLdNodes(data);
                for (const item of items) {
                    const type = item['@type'];
                    const isRecipe = type === 'Recipe' || (Array.isArray(type) && type.includes('Recipe'));
                    if (isRecipe) {
                        const parsedSchema = parseSchemaRecipeObject(item, pageUrl, doc);
                        if (parsedSchema.ingredients.length > 0 && parsedSchema.instructions.length > 0) {
                            return parsedSchema;
                        }
                        if (!partialSchema) partialSchema = parsedSchema;
                    }
                }
            } catch (e) {
                // JSON malformé, continuer
            }
        }

        // 2. Fallback / fusion DOM (couvre les sites comme notretemps.com dont le JSON-LD est partiel)
        const domRecipe = extractRecipeFromDom(doc, pageUrl);
        if (partialSchema && domRecipe) {
            return {
                title: partialSchema.title || domRecipe.title,
                type: partialSchema.type || domRecipe.type,
                servings: partialSchema.servings || domRecipe.servings || null,
                keywords: partialSchema.keywords && partialSchema.keywords.length > 0 ? partialSchema.keywords : domRecipe.keywords,
                ingredients: partialSchema.ingredients.length > 0 ? partialSchema.ingredients : domRecipe.ingredients,
                instructions: partialSchema.instructions.length > 0 ? partialSchema.instructions : domRecipe.instructions,
                imageUrl: partialSchema.imageUrl || domRecipe.imageUrl,
                source: (partialSchema.ingredients.length > 0 && partialSchema.instructions.length > 0) ? 'schema' : 'schema+dom',
                _rawSchemaItem: partialSchema._rawSchemaItem
            };
        }
        return domRecipe || partialSchema;
    } catch (err) {
        console.warn("Échec parsing DOM/Schema:", err);
        return null;
    }
}

function parseSchemaRecipeObject(item, pageUrl, doc) {
    const title = item.name ? cleanHtmlEntities(item.name) : (doc?.title || "");

    // Ingrédients
    let ingredients = [];
    if (Array.isArray(item.recipeIngredient)) {
        ingredients = item.recipeIngredient.map(i => cleanHtmlEntities(String(i).trim())).filter(Boolean);
    } else if (typeof item.recipeIngredient === 'string') {
        ingredients = [cleanHtmlEntities(item.recipeIngredient)];
    }

    // Instructions
    let instructions = [];
    if (Array.isArray(item.recipeInstructions)) {
        item.recipeInstructions.forEach((step) => {
            if (typeof step === 'string') {
                instructions.push(cleanHtmlEntities(step.trim()));
            } else if (step && typeof step === 'object') {
                // HowToStep ou HowToSection
                if (step.text) {
                    instructions.push(cleanHtmlEntities(step.text.trim()));
                } else if (Array.isArray(step.itemListElement)) {
                    step.itemListElement.forEach(sub => {
                        if (typeof sub === 'string') {
                            instructions.push(cleanHtmlEntities(sub.trim()));
                        } else if (sub && sub.text) {
                            instructions.push(cleanHtmlEntities(sub.text.trim()));
                        }
                    });
                }
            }
        });
    } else if (typeof item.recipeInstructions === 'string') {
        instructions = item.recipeInstructions.split('\n').map(s => cleanHtmlEntities(s.trim())).filter(Boolean);
    }

    // Image
    let imageUrl = null;
    if (typeof item.image === 'string') {
        imageUrl = item.image;
    } else if (Array.isArray(item.image) && item.image.length > 0) {
        imageUrl = typeof item.image[0] === 'string' ? item.image[0] : item.image[0]?.url;
    } else if (item.image && typeof item.image === 'object' && item.image.url) {
        imageUrl = item.image.url;
    }

    if (!imageUrl && doc) {
        const ogImage = doc.querySelector('meta[property="og:image"]')?.getAttribute('content');
        if (ogImage) imageUrl = ogImage;
    }

    // Catégorie
    const category = (item.recipeCategory ? String(item.recipeCategory).toLowerCase() : "") + " " + title.toLowerCase();
    let type = 'plat';
    if (/dessert|g[aâ]teau|tarte|chocolat|biscuit|cr[èe]me|flan|pâtisserie/i.test(category)) {
        type = 'dessert';
    } else if (/entr[ée]e|salade|soupe|velout[ée]|apéritif|apero/i.test(category)) {
        type = 'entree';
    } else if (/boisson|cocktail|jus|smoothie/i.test(category)) {
        type = 'boisson';
    }

    // Mots-clés
    const keywords = [];
    if (item.keywords) {
        const rawKw = Array.isArray(item.keywords) ? item.keywords.join(',') : String(item.keywords);
        rawKw.split(',').forEach(k => {
            const trimmed = cleanHtmlEntities(k.trim());
            if (trimmed && trimmed.length > 2 && !keywords.includes(trimmed)) {
                keywords.push(trimmed);
            }
        });
    }

    // Portions / Nombre de personnes
    let servings = null;
    if (item.recipeYield) {
        const rawYield = Array.isArray(item.recipeYield) ? item.recipeYield[0] : item.recipeYield;
        const match = String(rawYield).match(/\d+/);
        if (match) {
            const parsedNum = parseInt(match[0], 10);
            if (parsedNum >= 1 && parsedNum <= 50) {
                servings = parsedNum;
            }
        }
    }

    return {
        title,
        type,
        servings,
        keywords: keywords.slice(0, 6),
        ingredients,
        instructions,
        imageUrl: imageUrl ? makeAbsoluteUrl(imageUrl, pageUrl) : null,
        source: 'schema',
        _rawSchemaItem: item
    };
}

function extractRecipeFromDom(doc, pageUrl) {
    const title = cleanHtmlEntities(
        doc.querySelector('h1')?.textContent?.trim() ||
        doc.title?.replace(/[-|].*$/, '').trim() ||
        "Recette Web"
    );
    const ogImage = doc.querySelector('meta[property="og:image"]')?.getAttribute('content') || null;

    // 1. Sélecteurs CSS classiques
    const ingredientNodes = doc.querySelectorAll('.recipe-ingredients li, .ingredients li, [class*="ingredient"] li');
    let ingredients = Array.from(ingredientNodes)
        .map(n => cleanHtmlEntities(n.textContent || ''))
        .filter(t => t.length > 1);

    const stepNodes = doc.querySelectorAll('.recipe-steps li, .steps li, .instructions li, [class*="instruction"] li, [class*="step"] p');
    let instructions = Array.from(stepNodes)
        .map(n => cleanHtmlEntities(n.textContent || ''))
        .filter(t => t.length > 5);

    // 2. Extraction sémantique par titres <h2>/<h3>/<h4> ("Ingrédients", "Préparation", etc.)
    const contentRoot = doc.querySelector('.content-article, article, main, [itemtype*="Recipe" i]') || doc.body;
    if (contentRoot && (ingredients.length === 0 || instructions.length === 0)) {
        const collectSectionNodes = (heading, mode) => {
            const level = parseInt((heading.tagName || 'H2').slice(1), 10) || 2;
            const collected = [];
            let sibling = heading.nextElementSibling;
            let guard = 0;

            while (sibling && guard < 25) {
                guard++;
                const tag = (sibling.tagName || '').toUpperCase();
                if (/^H[1-6]$/.test(tag)) {
                    const sibLevel = parseInt(tag.slice(1), 10) || 2;
                    if (sibLevel <= level) break;
                }
                if (tag === 'SECTION' || tag === 'FOOTER' || tag === 'ASIDE' || tag === 'NAV') break;

                const cls = String(sibling.className || '').toLowerCase();
                const isNoise = /\b(ads?|pub|embed|video|dailymotion|youtube|newsletter|share|social|comment|related|sidebar|author)\b/.test(cls);
                if (!isNoise) {
                    if (mode === 'ingredients') {
                        const listItems = sibling.tagName === 'LI' ? [sibling] : Array.from(sibling.querySelectorAll('li'));
                        for (const li of listItems) {
                            const txt = cleanHtmlEntities(li.textContent || '');
                            if (txt.length > 1 && txt.length < 220) collected.push(txt);
                        }
                    } else {
                        const olItems = Array.from(sibling.querySelectorAll('ol > li'));
                        const liItems = olItems.length > 0 ? olItems : (sibling.tagName === 'LI' ? [sibling] : Array.from(sibling.querySelectorAll('li')));
                        if (liItems.length > 0) {
                            for (const li of liItems) {
                                const txt = cleanHtmlEntities(li.textContent || '');
                                if (txt.length > 5) collected.push(txt);
                            }
                        } else if (tag === 'P' || sibling.querySelector('p')) {
                            const pItems = tag === 'P' ? [sibling] : Array.from(sibling.querySelectorAll('p'));
                            for (const p of pItems) {
                                const txt = cleanHtmlEntities(p.textContent || '');
                                if (txt.length > 15 && !/publicit[ée]|cookies?|abonne/i.test(txt)) collected.push(txt);
                            }
                        }
                    }
                }
                sibling = sibling.nextElementSibling;
            }
            return collected;
        };

        const headings = Array.from(contentRoot.querySelectorAll('h2, h3, h4'));
        for (const h of headings) {
            const hText = cleanHtmlEntities(h.textContent || '');
            if (ingredients.length === 0 && /ingr[ée]dients?/i.test(hText) && hText.length < 60) {
                const foundIngs = collectSectionNodes(h, 'ingredients');
                if (foundIngs.length >= 2) ingredients = foundIngs;
            } else if (instructions.length === 0 && /pr[ée]paration|[ée]tapes?|instructions?|r[ée]alisation/i.test(hText) && hText.length < 60) {
                const foundSteps = collectSectionNodes(h, 'instructions');
                if (foundSteps.length >= 1) instructions = foundSteps;
            }
        }
    }

    if (ingredients.length === 0 && instructions.length === 0) {
        return null;
    }

    // 3. Détection prudente du nombre de personnes dans l'en-tête de l'article
    let servings = null;
    const headerSample = cleanHtmlEntities((contentRoot?.textContent || '').slice(0, 1200));
    const servingsMatch = headerSample.match(/\bpour\s+(\d{1,2})\s*(?:personnes?|pers\.?|parts?|portions?)\b/i);
    if (servingsMatch) {
        const parsedNum = parseInt(servingsMatch[1], 10);
        if (parsedNum >= 1 && parsedNum <= 50) servings = parsedNum;
    }

    // 4. Catégorie simple d'après le titre
    let type = 'plat';
    if (/dessert|g[aâ]teau|tarte|chocolat|biscuit|cr[èe]me|flan|cr[êe]pe|muffin|p[âa]tisserie/i.test(title)) {
        type = 'dessert';
    } else if (/entr[ée]e|salade|soupe|velout[ée]|ap[ée]ritif|ap[ée]ro/i.test(title)) {
        type = 'entree';
    } else if (/boisson|cocktail|jus|smoothie/i.test(title)) {
        type = 'boisson';
    }

    return {
        title,
        type,
        servings,
        keywords: ['recette web'],
        ingredients,
        instructions,
        imageUrl: ogImage ? makeAbsoluteUrl(ogImage, pageUrl) : null,
        source: 'dom'
    };
}

/**
 * Extrait le texte utile d'un document HTML (hors scripts, styles, nav, header, footer)
 * et le tronque à maxChars (12 Ko) avant envoi à Gemini
 */
function extractReadableTextFromHtml(rawHtml, maxChars = 12000) {
    if (!rawHtml || typeof rawHtml !== 'string') return '';
    try {
        const parser = new DOMParser();
        const doc = parser.parseFromString(rawHtml, 'text/html');
        const pageTitle = (doc.title || '').trim();
        const ogImage = doc.querySelector('meta[property="og:image"]')?.getAttribute('content') || '';

        doc.querySelectorAll('script, style, noscript, svg, nav, header, footer, iframe, aside, form').forEach(el => el.remove());

        const preferredRoot =
            doc.querySelector('[itemtype*="Recipe" i]') ||
            doc.querySelector('main') ||
            doc.querySelector('article') ||
            doc.body;

        const rootText = (preferredRoot?.innerText || preferredRoot?.textContent || '').replace(/\s+/g, ' ').trim();
        const bodyText = (doc.body?.innerText || doc.body?.textContent || '').replace(/\s+/g, ' ').trim();
        const mainText = rootText.length >= 250 ? rootText : bodyText;

        const headerLines = [];
        if (pageTitle) headerLines.push(`TITRE PAGE : ${pageTitle}`);
        if (ogImage) headerLines.push(`IMAGE OG : ${ogImage}`);

        const combined = headerLines.length > 0 ? `${headerLines.join('\n')}\n\n${mainText}` : mainText;
        return combined.slice(0, maxChars);
    } catch {
        return rawHtml.replace(/<script[\s\S]*?<\/script>/gi, ' ')
            .replace(/<style[\s\S]*?<\/style>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, maxChars);
    }
}

function cleanHtmlEntities(str) {
    if (!str) return "";
    return str
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/\s+/g, ' ')
        .trim();
}

function makeAbsoluteUrl(relUrl, baseUrl) {
    try {
        return new URL(relUrl, baseUrl).href;
    } catch {
        return relUrl;
    }
}

/* ============================================================ */
/* 4b. EXTRACTION MULTI-PHOTOS, RECHERCHE EN LIGNE & COUVERTURE */
/* ============================================================ */
const EXCLUDED_PAGE_IMAGE_RE = /(?:^|[\/._-])(logo|avatar|icon|icone|favicon|sprite|pixel|spacer|blank|placeholder|spinner|loader|loading|badge|btn|button|banner|ads?|advert|pub|promo|partner|sponsor|social|facebook|twitter|pinterest|instagram|youtube|tiktok|whatsapp|author|auteur|profile|profil|gravatar|emoji|smiley|star|rating|arrow|chevron|close|search|menu|cart|flag|drapeau|1x1)(?:$|[\/._-])/i;
const BAD_WIKIMEDIA_NAME_RE = /(?:^|[\s\/._-])(logo|map|carte|flag|drapeau|portrait|blason|coat_of_arms|coat-of-arms|diagram|diagramme|icon|icone|plan|signature|stamp|timbre|armoiries|emblem|embleme|seal|sceau|chart|graph|schema|silhouette|avatar|wikibooks|wikipedia|wikimedia|commons-logo)(?:$|[\s\/._-])/i;
const CULINARY_PHOTO_STOPWORDS = new Set([
    'la', 'le', 'les', 'l', 'de', 'du', 'des', 'd', 'aux', 'a', 'et', 'au', 'en', 'un', 'une',
    'sur', 'avec', 'sans', 'pour', 'par', 'dans', 'mon', 'ma', 'mes', 'son', 'sa', 'ses', 'nos', 'notre',
    'recette', 'recettes', 'meilleure', 'meilleur', 'meilleurs', 'meilleures', 'facile', 'faciles',
    'rapide', 'rapides', 'simple', 'simples', 'fondant', 'fondante', 'fondants', 'fondantes',
    'revisitee', 'revisite', 'cremeuse', 'cremeux', 'maison', 'grand-mere', 'grand', 'mere', 'maman',
    'anne', 'traditionnel', 'traditionnelle', 'authentique', 'delicieux', 'delicieuse', 'gourmand',
    'gourmande', 'express', 'parfait', 'parfaite', 'inratable', 'leger', 'legere', 'healthy',
    'facon', 'style', 'cookeo', 'thermomix', 'airfryer', 'four', 'poele', 'cocotte', 'idee', 'ia',
    'personnes', 'pers', 'parts', 'plat', 'entree', 'dessert', 'boisson', 'veritable', 'vraie', 'vrai',
    'super', 'ultra', 'tres', 'bien', 'bon', 'bonne', 'petit', 'petite', 'petits', 'petites',
    'frais', 'fraiche', 'chaud', 'chaude', 'froid', 'froide', 'dore', 'doree', 'croustillant', 'croustillante'
]);

function getCanonicalImageKey(url) {
    if (!url || typeof url !== 'string') return '';
    try {
        const parsed = new URL(url);
        const cleanPath = parsed.pathname
            .replace(/-\d{2,4}x\d{2,4}(?=\.[a-z0-9]+$)/i, '')
            .replace(/\/thumb\/(.+?)\/\d+px-[^\/]+$/i, '/$1')
            .toLowerCase();
        return `${parsed.hostname.toLowerCase()}${cleanPath}`;
    } catch {
        return url
            .toLowerCase()
            .replace(/-\d{2,4}x\d{2,4}(?=\.[a-z0-9]+(?:\?|$))/i, '')
            .split('?')[0];
    }
}

function getWordPressImageDimensionsFromUrl(url) {
    if (!url || typeof url !== 'string') return null;
    const match = url.match(/-(\d{2,4})x(\d{2,4})\.(?:jpe?g|png|webp|avif)(?:[?#]|$)/i);
    if (!match) return null;
    const width = parseInt(match[1], 10);
    const height = parseInt(match[2], 10);
    if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
    return { width, height };
}

function isSafeHttpImageUrl(url) {
    const safe = normalizeSafeImageUrl(url);
    return safe && /^https?:\/\//i.test(safe) ? safe : '';
}

function isExcludedPageImageUrl(url) {
    const safe = isSafeHttpImageUrl(url);
    if (!safe) return true;
    const lower = safe.toLowerCase();
    if (/^data:/i.test(lower)) return true;
    if (/\.(?:svg|gif|ico|pdf|bmp)(?:[?#]|$)/i.test(lower)) return true;
    let decodedPath = lower;
    try {
        const u = new URL(safe);
        decodedPath = decodeURIComponent(u.pathname + ' ' + u.search).toLowerCase();
    } catch { }
    if (EXCLUDED_PAGE_IMAGE_RE.test(decodedPath)) return true;
    return false;
}

function extractSchemaImageUrls(schemaItem, pageUrl) {
    const results = [];
    if (!schemaItem || !schemaItem.image) return results;

    const pushCandidate = (entry) => {
        if (!entry) return;
        if (typeof entry === 'string') {
            const abs = makeAbsoluteUrl(entry.trim(), pageUrl);
            if (abs) results.push(abs);
        } else if (Array.isArray(entry)) {
            entry.forEach(pushCandidate);
        } else if (typeof entry === 'object') {
            const urlVal = entry.url || entry.contentUrl || entry['@id'];
            if (typeof urlVal === 'string' && urlVal.trim()) {
                const abs = makeAbsoluteUrl(urlVal.trim(), pageUrl);
                if (abs) results.push(abs);
            }
        }
    };

    pushCandidate(schemaItem.image);
    return results;
}

function parseBestSrcsetUrl(srcset) {
    if (!srcset || typeof srcset !== 'string') return '';
    let bestUrl = '';
    let bestScore = -1;
    srcset.split(',').forEach(part => {
        const tokens = part.trim().split(/\s+/);
        if (!tokens[0]) return;
        const candidateUrl = tokens[0];
        let score = 0;
        if (tokens[1]) {
            const wMatch = tokens[1].match(/^(\d+)w$/i);
            const xMatch = tokens[1].match(/^(\d+(?:\.\d+)?)x$/i);
            if (wMatch) score = parseInt(wMatch[1], 10);
            else if (xMatch) score = Math.round(parseFloat(xMatch[1]) * 500);
        }
        if (score >= bestScore) {
            bestScore = score;
            bestUrl = candidateUrl;
        }
    });
    return bestUrl;
}

/**
 * Collecte jusqu'à 8 URLs d'images uniques et sûres depuis le HTML d'une page recette :
 * 1) Toutes les images de schemaItem.image (string, tableau, objets { url })
 * 2) <meta property="og:image"> et <meta name="twitter:image">
 * 3) Les <img> significatives dans main / article / contenu (src, data-src, data-lazy-src)
 *    en excluant logos/avatars/icônes/sprites/pubs/SVG/base64/petites dimensions et en dédoublonnant WordPress -WxH.
 */
function extractCandidateImagesFromHtml(html, pageUrl, schemaItem = null) {
    if (!html || typeof html !== 'string') return [];

    const orderedEntries = []; // [{ url, key, wpArea, isOriginal }]
    const indexByKey = new Map();

    const addCandidate = (rawUrl, { strictSize = false } = {}) => {
        if (!rawUrl || typeof rawUrl !== 'string') return;
        const trimmed = rawUrl.trim();
        if (!trimmed || /^data:/i.test(trimmed)) return;
        const absUrl = makeAbsoluteUrl(trimmed, pageUrl);
        const safeUrl = isSafeHttpImageUrl(absUrl);
        if (!safeUrl) return;
        if (isExcludedPageImageUrl(safeUrl)) return;

        const wpDims = getWordPressImageDimensionsFromUrl(safeUrl);
        if (strictSize && wpDims && (wpDims.width < 180 || wpDims.height < 140)) {
            return;
        }

        const key = getCanonicalImageKey(safeUrl);
        if (!key) return;

        const isOriginal = !wpDims;
        const wpArea = wpDims ? (wpDims.width * wpDims.height) : Number.MAX_SAFE_INTEGER;

        if (indexByKey.has(key)) {
            // Remplacer une variante WordPress miniature par l'original ou une variante plus grande
            const existingIdx = indexByKey.get(key);
            const existing = orderedEntries[existingIdx];
            if ((isOriginal && !existing.isOriginal) || wpArea > existing.wpArea) {
                orderedEntries[existingIdx] = { url: safeUrl, key, wpArea, isOriginal };
            }
            return;
        }

        if (orderedEntries.length >= 8) return;
        indexByKey.set(key, orderedEntries.length);
        orderedEntries.push({ url: safeUrl, key, wpArea, isOriginal });
    };

    try {
        const parser = new DOMParser();
        const doc = parser.parseFromString(html, 'text/html');

        // 1. Images Schema.org Recipe (fournies ou trouvées dans JSON-LD)
        if (schemaItem) {
            extractSchemaImageUrls(schemaItem, pageUrl).forEach(u => addCandidate(u, { strictSize: false }));
        } else {
            const jsonLdScripts = doc.querySelectorAll('script[type="application/ld+json"]');
            for (const script of jsonLdScripts) {
                try {
                    const data = JSON.parse(script.textContent);
                    const nodes = collectJsonLdNodes(data);
                    for (const node of nodes) {
                        const type = node['@type'];
                        const isRecipe = type === 'Recipe' || (Array.isArray(type) && type.includes('Recipe'));
                        if (isRecipe) {
                            extractSchemaImageUrls(node, pageUrl).forEach(u => addCandidate(u, { strictSize: false }));
                        }
                    }
                } catch { }
            }
        }

        // 2. Meta OpenGraph et Twitter
        const metaSelectors = [
            'meta[property="og:image"]',
            'meta[property="og:image:secure_url"]',
            'meta[name="twitter:image"]',
            'meta[name="twitter:image:src"]'
        ];
        metaSelectors.forEach(sel => {
            doc.querySelectorAll(sel).forEach(metaEl => {
                const content = metaEl.getAttribute('content');
                if (content) addCandidate(content, { strictSize: false });
            });
        });

        // 3. Images significatives dans le contenu principal (main / article / recette / corps)
        const contentContainers = [];
        const preferredSelectors = [
            '[itemtype*="Recipe" i]',
            'main',
            'article',
            '[class*="recipe" i]',
            '[class*="entry-content" i]',
            '[class*="post-content" i]'
        ];
        preferredSelectors.forEach(sel => {
            doc.querySelectorAll(sel).forEach(el => {
                if (!contentContainers.includes(el)) contentContainers.push(el);
            });
        });
        if (contentContainers.length === 0 && doc.body) {
            contentContainers.push(doc.body);
        }

        const seenImgEls = new Set();
        const parseNumericAttr = (imgEl, attr) => {
            const rawAttr = imgEl.getAttribute(attr);
            if (rawAttr && /^\d+(?:\.\d+)?(?:px)?$/i.test(rawAttr.trim())) {
                return parseFloat(rawAttr);
            }
            const styleVal = imgEl.getAttribute('style') || '';
            const styleMatch = styleVal.match(new RegExp(`${attr}\\s*:\\s*(\\d+(?:\\.\\d+)?)px`, 'i'));
            if (styleMatch) return parseFloat(styleMatch[1]);
            return null;
        };

        for (const container of contentContainers) {
            if (orderedEntries.length >= 8) break;
            const imgs = container.querySelectorAll('img');
            for (const imgEl of imgs) {
                if (orderedEntries.length >= 8) break;
                if (seenImgEls.has(imgEl)) continue;
                seenImgEls.add(imgEl);

                // Exclure header / footer / nav / commentaires / auteur / pubs
                if (imgEl.closest('header, footer, nav, [class*="comment" i], [class*="author" i], [class*="avatar" i], [class*="social" i], [class*="share" i], [class*="advert" i], [class*="sponsor" i]')) {
                    continue;
                }

                const metaTokens = `${imgEl.className || ''} ${imgEl.id || ''} ${imgEl.getAttribute('alt') || ''}`;
                if (EXCLUDED_PAGE_IMAGE_RE.test(metaTokens)) continue;

                const attrWidth = parseNumericAttr(imgEl, 'width');
                const attrHeight = parseNumericAttr(imgEl, 'height');
                if ((attrWidth !== null && attrWidth < 180) || (attrHeight !== null && attrHeight < 140)) {
                    continue;
                }

                const rawCandidates = [
                    imgEl.getAttribute('data-lazy-src'),
                    imgEl.getAttribute('data-src'),
                    imgEl.getAttribute('data-original'),
                    parseBestSrcsetUrl(imgEl.getAttribute('data-srcset') || imgEl.getAttribute('srcset')),
                    imgEl.getAttribute('src')
                ];
                const chosenSrc = rawCandidates.find(c => c && c.trim() && !/^data:/i.test(c.trim()));
                if (chosenSrc) {
                    addCandidate(chosenSrc, { strictSize: true });
                }
            }
        }
    } catch (err) {
        console.warn("Erreur extraction images candidates HTML:", err);
    }

    return orderedEntries.slice(0, 8).map(e => e.url);
}

/**
 * Nettoie un titre culinaire français pour maximiser la pertinence Wikipédia / Wikimedia Commons
 */
function cleanCulinaryPhotoQuery(rawText, keywords = []) {
    const cleanedBase = String(rawText || '')
        .replace(/\([^)]*\)/g, ' ')
        .replace(/[’']/g, "'")
        .replace(/\b[ldjctnsm]'/gi, ' ')
        .replace(/[^\p{L}\s-]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    const words = cleanedBase
        .split(/\s+/)
        .map(w => w.replace(/^-+|-+$/g, ''))
        .filter(w => {
            if (!w || w.length < 3) return false;
            const norm = normalizeSuggestionToken(w);
            return norm.length >= 3 && !CULINARY_PHOTO_STOPWORDS.has(norm);
        });

    const uniqueWords = [];
    const seenNorm = new Set();
    words.forEach(w => {
        const norm = normalizeSuggestionToken(w);
        if (!seenNorm.has(norm)) {
            seenNorm.add(norm);
            uniqueWords.push(w);
        }
    });

    const primaryQuery = uniqueWords.slice(0, 5).join(' ') || cleanedBase;
    const fallbackQuery = uniqueWords.length >= 2 ? uniqueWords.slice(0, 2).join(' ') : '';

    let secondaryFallback = '';
    if (uniqueWords.length >= 1 && uniqueWords[0].length >= 4) {
        secondaryFallback = uniqueWords[0];
    } else if (Array.isArray(keywords)) {
        const cleanKw = keywords
            .map(k => String(k || '').trim())
            .find(k => k.length >= 4 && !CULINARY_PHOTO_STOPWORDS.has(normalizeSuggestionToken(k)) && !TECHNICAL_KEYWORD_STOPWORDS.has(normalizeSuggestionToken(k)));
        if (cleanKw) secondaryFallback = cleanKw;
    }

    return { primaryQuery, fallbackQuery, secondaryFallback };
}

function isBadWikimediaPhotoName(nameOrUrl) {
    if (!nameOrUrl) return true;
    let decoded = String(nameOrUrl);
    try {
        decoded = decodeURIComponent(decoded);
    } catch { }
    return BAD_WIKIMEDIA_NAME_RE.test(decoded);
}

function isAllowedRasterPhotoUrl(url) {
    const safe = isSafeHttpImageUrl(url);
    if (!safe) return false;
    // Rejeter SVG, GIF, PDF, TIFF, DjVu même rendus en miniature (.svg.png, .pdf.jpg)
    if (/\.(?:svg|gif|pdf|djvu|tif|tiff|ogg|ogv|webm)(?:\.|[?#]|$)/i.test(safe)) return false;
    return /\.(?:jpe?g|png|webp)(?:[?#]|$)/i.test(safe);
}

/**
 * Exécute une passe parallèle Wikipédia FR + Wikimedia Commons avec timeout strict AbortController
 */
async function fetchWikimediaPhotoSearchOnce(query, timeoutMs = 3500) {
    if (!query || !query.trim() || timeoutMs < 400) return [];

    const wikiUrl = `https://fr.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrlimit=5&prop=pageimages&piprop=thumbnail|original&pithumbsize=900&format=json&origin=*`;
    const commonsUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrnamespace=6&gsrlimit=8&prop=imageinfo&iiprop=url|mime|size&iiurlwidth=900&format=json&origin=*`;

    const fetchJsonWithTimeout = async (url) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const res = await fetch(url, { signal: controller.signal });
            if (!res.ok) return null;
            return await res.json();
        } catch {
            return null;
        } finally {
            clearTimeout(timer);
        }
    };

    const [wikiData, commonsData] = await Promise.all([
        fetchJsonWithTimeout(wikiUrl),
        fetchJsonWithTimeout(commonsUrl)
    ]);

    const results = [];
    const seenKeys = new Set();

    const pushPhoto = (thumbUrl, fullUrl, title, source) => {
        const safeThumb = isSafeHttpImageUrl(thumbUrl);
        const safeFull = isSafeHttpImageUrl(fullUrl || thumbUrl);
        if (!safeThumb || !safeFull) return;
        const key = getCanonicalImageKey(safeFull) || getCanonicalImageKey(safeThumb);
        if (!key || seenKeys.has(key)) return;
        seenKeys.add(key);
        results.push({
            thumbUrl: safeThumb,
            fullUrl: safeFull,
            title: String(title || '').replace(/^Fichier:|^File:/i, '').replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' ').trim() || query,
            source
        });
    };

    // 1. Priorité aux photos d'articles Wikipédia FR (souvent la photo emblématique du plat)
    const wikiPages = wikiData?.query?.pages ? Object.values(wikiData.query.pages) : [];
    wikiPages.sort((a, b) => (a.index || 99) - (b.index || 99));
    for (const page of wikiPages) {
        const thumb = page?.thumbnail;
        const orig = page?.original;
        const thumbSrc = thumb?.source || '';
        const origSrc = orig?.source || '';
        const candidateCheckUrl = origSrc || thumbSrc;
        if (!candidateCheckUrl) continue;
        if (!isAllowedRasterPhotoUrl(candidateCheckUrl)) continue;
        if (thumbSrc && !isAllowedRasterPhotoUrl(thumbSrc)) continue;

        const maxWidth = Math.max(Number(orig?.width || 0), Number(thumb?.width || 0));
        if (maxWidth < 350) continue;

        const w = Number(thumb?.width || orig?.width || 0);
        const h = Number(thumb?.height || orig?.height || 0);
        if (w > 0 && h > 0 && (w / h > 4 || h / w > 4)) continue;

        if (isBadWikimediaPhotoName(page.title) || isBadWikimediaPhotoName(candidateCheckUrl)) continue;

        // Utiliser le thumb 900px comme fullUrl si l'original dépasse 1800px pour rester rapide sur mobile
        const chosenFull = (origSrc && Number(orig?.width || 0) <= 1800) ? origSrc : (thumbSrc || origSrc);
        pushPhoto(thumbSrc || origSrc, chosenFull, page.title, 'Wikipédia');
    }

    // 2. Photos Wikimedia Commons (espace Fichier)
    const commonsPages = commonsData?.query?.pages ? Object.values(commonsData.query.pages) : [];
    commonsPages.sort((a, b) => (a.index || 99) - (b.index || 99));
    for (const page of commonsPages) {
        const info = Array.isArray(page?.imageinfo) ? page.imageinfo[0] : null;
        if (!info) continue;
        const mime = String(info.mime || '').toLowerCase();
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) continue;

        const width = Number(info.width || 0);
        const height = Number(info.height || 0);
        if (width < 350) continue;
        if (height > 0 && (width / height > 4 || height / width > 4)) continue;

        const thumbSrc = info.thumburl || info.url || '';
        const origSrc = info.url || info.thumburl || '';
        if (!isAllowedRasterPhotoUrl(origSrc)) continue;
        if (isBadWikimediaPhotoName(page.title) || isBadWikimediaPhotoName(origSrc)) continue;

        const chosenFull = (width > 1800 || Number(info.size || 0) > 2500000) && info.thumburl
            ? info.thumburl
            : origSrc;
        pushPhoto(thumbSrc, chosenFull, page.title, 'Wikimedia');
    }

    return results.slice(0, 6);
}

/**
 * Recherche gratuite de photos de plats sur Wikipédia FR & Wikimedia Commons (CORS natif, 0 clé API)
 * Retourne jusqu'à 6 objets { thumbUrl, fullUrl, title, source }
 */
async function searchRecipePhotosOnline(queryOrTitle, type = '', keywords = [], timeoutMs = 4500) {
    const cleanText = String(queryOrTitle || '').trim();
    if (!cleanText && (!Array.isArray(keywords) || keywords.length === 0)) return [];

    const deadline = Date.now() + Math.max(1000, timeoutMs);
    const { primaryQuery, fallbackQuery, secondaryFallback } = cleanCulinaryPhotoQuery(cleanText, keywords);

    if (!primaryQuery) return [];

    let results = await fetchWikimediaPhotoSearchOnce(primaryQuery, Math.min(timeoutMs, deadline - Date.now()));

    // Repli automatique sur les 2 mots principaux du plat si la 1re recherche est vide
    if (results.length === 0 && fallbackQuery && fallbackQuery.toLowerCase() !== primaryQuery.toLowerCase()) {
        const remaining = deadline - Date.now();
        if (remaining >= 900) {
            results = await fetchWikimediaPhotoSearchOnce(fallbackQuery, remaining);
        }
    }

    // Dernier repli sur le mot-clé principal du plat s'il reste assez de budget temps
    if (results.length === 0 && secondaryFallback &&
        secondaryFallback.toLowerCase() !== primaryQuery.toLowerCase() &&
        secondaryFallback.toLowerCase() !== fallbackQuery.toLowerCase()) {
        const remaining = deadline - Date.now();
        if (remaining >= 900) {
            results = await fetchWikimediaPhotoSearchOnce(secondaryFallback, remaining);
        }
    }

    return results.slice(0, 6);
}

function setPhotoSearchStatus(mode, message = '') {
    const statusEl = document.getElementById('photoSearchStatus');
    if (!statusEl) return;
    if (mode === 'hidden' || !message) {
        statusEl.className = 'photo-search-status hidden';
        statusEl.innerHTML = '';
        return;
    }
    const icon = mode === 'loading'
        ? '<i class="fa-solid fa-spinner fa-spin"></i>'
        : (mode === 'success'
            ? '<i class="fa-solid fa-circle-check"></i>'
            : '<i class="fa-solid fa-triangle-exclamation"></i>');
    statusEl.className = `photo-search-status ${mode}`;
    statusEl.innerHTML = `${icon}<span>${escapeHtml(message)}</span>`;
}

function clearPhotoSearchPanel() {
    setPhotoSearchStatus('hidden');
    const grid = document.getElementById('photoCandidatesGrid');
    if (grid) {
        grid.innerHTML = '';
        grid.classList.add('hidden');
    }
    const queryInput = document.getElementById('photoSearchQueryInput');
    if (queryInput) queryInput.value = '';
    const directInput = document.getElementById('directPhotoUrlInput');
    if (directInput) directInput.value = '';
}

function hideUrlPhotoPickerBanner() {
    const banner = document.getElementById('urlPhotoPickerBanner');
    const grid = document.getElementById('urlPhotoPickerGrid');
    if (banner) banner.classList.add('hidden');
    if (grid) grid.innerHTML = '';
}

function syncPickFromUrlPhotosBtn() {
    const btn = document.getElementById('pickFromUrlPhotosBtn');
    const urlInput = document.getElementById('recipeUrl');
    if (!btn) return;
    const rawVal = urlInput ? urlInput.value.trim() : '';
    const normalized = rawVal ? normalizeRecipeUrl(rawVal) : '';
    const hasValidUrl = Boolean(normalized && /^https?:\/\/[^/\s]+\.[^/\s]+/i.test(normalized));
    btn.classList.toggle('hidden', !hasValidUrl && urlCandidateImages.length === 0);
}

function updateCandidateSelectionUI() {
    const selectedKey = selectedUrlCoverImage ? getCanonicalImageKey(selectedUrlCoverImage) : '';
    document.querySelectorAll('.photo-candidate-card').forEach(card => {
        const cardUrl = card.dataset.photoUrl || '';
        const isSelected = Boolean(
            selectedUrlCoverImage &&
            (cardUrl === selectedUrlCoverImage || (selectedKey && getCanonicalImageKey(cardUrl) === selectedKey))
        );
        card.classList.toggle('selected', isSelected);
        let badge = card.querySelector('.photo-selected-badge');
        if (isSelected && !badge) {
            badge = document.createElement('span');
            badge.className = 'photo-selected-badge';
            badge.innerHTML = '<i class="fa-solid fa-check"></i> Choisie';
            card.appendChild(badge);
        } else if (!isSelected && badge) {
            badge.remove();
        }
    });
}

/**
 * Applique une URL d'image comme photo de couverture (position 0) du formulaire,
 * puis tente en arrière-plan de la télécharger en Blob pour un stockage fiable dans Supabase.
 */
async function applyCoverPhotoFromUrl(imageUrl, options = {}) {
    const { replaceExistingCover = true, fetchBlob = true, silent = false } = options;
    const safeUrl = isSafeHttpImageUrl(imageUrl);
    if (!safeUrl) return false;

    const allSlots = [
        ...currentRecipeImages,
        ...pendingImageBlobs.filter(b => b instanceof Blob)
    ];

    const hadUrlCover = Boolean(selectedUrlCoverImage);
    const shouldReplaceFirst = allSlots.length > 0 && (replaceExistingCover || hadUrlCover || allSlots.length === 1);

    if (shouldReplaceFirst) {
        allSlots[0] = safeUrl;
    } else {
        allSlots.unshift(safeUrl);
    }

    currentRecipeImages = allSlots;
    pendingImageBlobs = [];
    selectedUrlCoverImage = safeUrl;

    renderFormImagePreviews();
    updateCandidateSelectionUI();

    if (!silent) {
        showToast("Photo de couverture mise à jour !", "success");
    }

    if (fetchBlob) {
        const myToken = ++coverPhotoApplyToken;
        const mySession = formSessionToken;
        try {
            const imgBlob = await fetchImageAsBlob(safeUrl);
            if (
                imgBlob &&
                myToken === coverPhotoApplyToken &&
                mySession === formSessionToken &&
                currentRecipeImages[0] === safeUrl
            ) {
                const compressed = await compressImageBlob(imgBlob, 1600, 0.85) || imgBlob;
                compressed._sourceUrl = safeUrl;
                currentRecipeImages[0] = compressed;
                renderFormImagePreviews();
                updateCandidateSelectionUI();
            }
        } catch { }
    }

    return true;
}

/**
 * Affiche une grille cliquable de photos candidates dans #urlPhotoPickerGrid ou #photoCandidatesGrid
 */
function renderCandidateCardsIntoGrid(gridEl, items, options = {}) {
    if (!gridEl) return;
    const { replaceExistingCover = true, showSource = false } = options;

    gridEl.innerHTML = '';
    const normalizedItems = (Array.isArray(items) ? items : [])
        .map((entry, idx) => {
            if (typeof entry === 'string') {
                const safe = isSafeHttpImageUrl(entry);
                return safe ? { thumbUrl: safe, fullUrl: safe, title: `Photo ${idx + 1}`, source: '' } : null;
            }
            if (entry && typeof entry === 'object') {
                const safeThumb = isSafeHttpImageUrl(entry.thumbUrl || entry.fullUrl);
                const safeFull = isSafeHttpImageUrl(entry.fullUrl || entry.thumbUrl);
                if (!safeThumb || !safeFull) return null;
                return {
                    thumbUrl: safeThumb,
                    fullUrl: safeFull,
                    title: String(entry.title || `Photo ${idx + 1}`),
                    source: String(entry.source || '')
                };
            }
            return null;
        })
        .filter(Boolean);

    if (normalizedItems.length === 0) {
        gridEl.classList.add('hidden');
        return;
    }

    gridEl.classList.remove('hidden');

    normalizedItems.forEach((item) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'photo-candidate-card';
        btn.dataset.photoUrl = item.fullUrl;
        btn.title = item.title;
        btn.setAttribute('aria-label', `Choisir la photo : ${item.title}`);

        const img = document.createElement('img');
        img.src = item.thumbUrl;
        img.alt = item.title;
        img.loading = 'lazy';
        img.onerror = () => {
            btn.remove();
            if (gridEl.children.length === 0) {
                gridEl.classList.add('hidden');
            }
        };
        btn.appendChild(img);

        if (showSource && item.source) {
            const srcBadge = document.createElement('span');
            srcBadge.className = 'photo-candidate-source';
            srcBadge.textContent = item.source;
            btn.appendChild(srcBadge);
        }

        btn.addEventListener('click', () => {
            applyCoverPhotoFromUrl(item.fullUrl, { replaceExistingCover });
        });

        gridEl.appendChild(btn);
    });

    updateCandidateSelectionUI();
}

function renderUrlPhotoPicker(candidateItems, customTitle = '') {
    const banner = document.getElementById('urlPhotoPickerBanner');
    const titleEl = document.getElementById('urlPhotoPickerTitle');
    const gridEl = document.getElementById('urlPhotoPickerGrid');
    if (!banner || !gridEl) return;

    const list = Array.isArray(candidateItems) ? candidateItems.filter(Boolean) : [];
    if (list.length < 2) {
        hideUrlPhotoPickerBanner();
        return;
    }

    if (titleEl) {
        titleEl.textContent = customTitle || `📸 ${list.length} photos trouvées — choisissez celle que vous voulez :`;
    }
    const hasSources = typeof list[0] === 'object' && Boolean(list[0]?.source);
    renderCandidateCardsIntoGrid(gridEl, list, { replaceExistingCover: true, showSource: hasSources });
    banner.classList.remove('hidden');
}

async function runOnlinePhotoSearchInForm(rawQuery, type = '', keywords = [], options = {}) {
    const query = String(rawQuery || '').trim();
    const gridEl = document.getElementById('photoCandidatesGrid');
    const autoBtn = document.getElementById('autoFindPhotoBtn');
    const runBtn = document.getElementById('runPhotoSearchBtn');

    if (!query) {
        setPhotoSearchStatus('error', "Saisissez d'abord le titre de la recette ou un mot-clé photo.");
        document.getElementById('photoSearchQueryInput')?.focus();
        return [];
    }

    const myToken = ++photoSearchRequestToken;
    const mySession = formSessionToken;

    if (autoBtn) autoBtn.disabled = true;
    if (runBtn) runBtn.disabled = true;
    setPhotoSearchStatus('loading', `Recherche de photos pour « ${query} »...`);

    try {
        const photos = await searchRecipePhotosOnline(query, type, keywords, 4500);
        if (myToken !== photoSearchRequestToken || mySession !== formSessionToken) return [];

        if (photos.length === 0) {
            if (gridEl) {
                gridEl.innerHTML = '';
                gridEl.classList.add('hidden');
            }
            setPhotoSearchStatus('error', "Aucune photo trouvée pour cette recherche. Essayez un nom de plat plus simple (ex : « gratin potiron », « tarte pommes ») ou collez une URL d'image.");
            return [];
        }

        renderCandidateCardsIntoGrid(gridEl, photos, { replaceExistingCover: false, showSource: true });
        setPhotoSearchStatus('success', `${photos.length} photo${photos.length > 1 ? 's' : ''} trouvée${photos.length > 1 ? 's' : ''} — cliquez sur celle que vous voulez utiliser !`);

        if (options.autoAttachFirstIfEmpty && currentRecipeImages.length === 0 && pendingImageBlobs.length === 0) {
            applyCoverPhotoFromUrl(photos[0].fullUrl, { replaceExistingCover: true, silent: true });
        }
        return photos;
    } catch (err) {
        if (myToken !== photoSearchRequestToken || mySession !== formSessionToken) return [];
        console.warn("Erreur recherche photo en ligne:", err);
        setPhotoSearchStatus('error', "Impossible de joindre Wikipédia/Wikimedia pour le moment. Réessayez dans un instant.");
        return [];
    } finally {
        if (myToken === photoSearchRequestToken) {
            if (autoBtn) autoBtn.disabled = false;
            if (runBtn) runBtn.disabled = false;
        }
    }
}

async function loadPhotosFromRecipeUrlInForm() {
    const urlInput = document.getElementById('recipeUrl');
    const gridEl = document.getElementById('photoCandidatesGrid');
    const pickBtn = document.getElementById('pickFromUrlPhotosBtn');
    const cleanUrl = normalizeRecipeUrl(urlInput ? urlInput.value : '');

    if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) {
        setPhotoSearchStatus('error', "Aucun lien web valide n'est associé à cette recette.");
        return;
    }

    // Réutiliser le cache si déjà extrait pour exactement cette URL
    if (urlCandidateImages.length > 0 && urlCandidateSourceUrl === cleanUrl) {
        renderCandidateCardsIntoGrid(gridEl, urlCandidateImages, { replaceExistingCover: false, showSource: false });
        setPhotoSearchStatus('success', `${urlCandidateImages.length} photo${urlCandidateImages.length > 1 ? 's' : ''} du lien web — cliquez pour choisir !`);
        return;
    }

    const myToken = ++photoSearchRequestToken;
    const mySession = formSessionToken;

    if (pickBtn) pickBtn.disabled = true;
    setPhotoSearchStatus('loading', "Récupération des photos depuis le lien de la recette...");

    try {
        const html = await fetchHtmlWithCorsFallback(cleanUrl);
        if (myToken !== photoSearchRequestToken || mySession !== formSessionToken) return;

        const candidates = extractCandidateImagesFromHtml(html, cleanUrl);
        urlCandidateImages = candidates;
        urlCandidateSourceUrl = cleanUrl;

        if (candidates.length === 0) {
            if (gridEl) {
                gridEl.innerHTML = '';
                gridEl.classList.add('hidden');
            }
            setPhotoSearchStatus('error', "Aucune photo exploitable trouvée sur cette page. Essayez « Trouver une photo automatiquement » !");
            return;
        }

        renderCandidateCardsIntoGrid(gridEl, candidates, { replaceExistingCover: false, showSource: false });
        setPhotoSearchStatus('success', `${candidates.length} photo${candidates.length > 1 ? 's' : ''} trouvée${candidates.length > 1 ? 's' : ''} sur la page — cliquez pour choisir !`);
    } catch (err) {
        if (myToken !== photoSearchRequestToken || mySession !== formSessionToken) return;
        const classified = classifyAppError(err, 'url-import');
        setPhotoSearchStatus('error', `${classified.title} — utilisez « Trouver une photo automatiquement » à la place.`);
    } finally {
        if (myToken === photoSearchRequestToken && pickBtn) {
            pickBtn.disabled = false;
        }
    }
}

/**
 * Résout dès que la première promesse réussit (compatible navigateurs sans Promise.any)
 */
function raceFirstSuccess(promises) {
    return new Promise((resolve, reject) => {
        let pending = promises.length;
        if (pending === 0) {
            reject(new Error("Aucune source disponible."));
            return;
        }
        let lastErr = null;
        promises.forEach(p => {
            Promise.resolve(p).then(
                val => resolve(val),
                err => {
                    lastErr = err;
                    pending--;
                    if (pending === 0) reject(lastErr || new Error("Toutes les tentatives ont échoué."));
                }
            );
        });
    });
}

/**
 * Récupère le HTML d'une URL via l'Edge Function Supabase (prioritaire) ou en parallèle sur les proxys CORS
 */
async function fetchHtmlWithCorsFallback(targetUrl) {
    // 1. Priorité au proxy serveur Supabase Edge Function (rapide, sans limite CORS)
    if (edgeProxyState.available || !edgeProxyState.checked) {
        try {
            const edgeRes = await callEdgeProxy({ action: 'fetch-url', url: targetUrl }, 10000);
            if (edgeRes && edgeRes.html && edgeRes.html.length > 400) {
                edgeProxyState.checked = true;
                edgeProxyState.available = true;
                return edgeRes.html;
            }
        } catch (e) {
            console.warn("Proxy Edge indisponible pour cette URL, bascule sur proxys CORS parallèles :", e.message);
        }
    }

    // 2. Repli : lancer les 3 proxys publics en parallèle (3.5s max, annulation des perdants)
    const proxies = [
        `https://api.allorigins.win/raw?url=${encodeURIComponent(targetUrl)}`,
        `https://corsproxy.io/?url=${encodeURIComponent(targetUrl)}`,
        `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(targetUrl)}`
    ];
    const controllers = proxies.map(() => new AbortController());

    try {
        const html = await raceFirstSuccess(proxies.map(async (proxyUrl, idx) => {
            const controller = controllers[idx];
            let timer = null;
            try {
                timer = setTimeout(() => controller.abort(), 3500);
                const response = await fetch(proxyUrl, { signal: controller.signal });
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const text = await response.text();
                if (!text || text.length <= 500) throw new Error("Contenu insuffisant");
                // Annuler les autres proxys dès qu'un gagne
                controllers.forEach((c, i) => { if (i !== idx) c.abort(); });
                return text;
            } finally {
                if (timer) clearTimeout(timer);
            }
        }));
        return html;
    } catch {
        const err = new Error("Accès direct au site restreint (protection anti-bot ou CORS).");
        err.code = 'SITE_BLOCKED';
        throw err;
    }
}

/**
 * Appel Gemini textuel pour analyser une recette depuis son URL ou son texte extrait
 */
async function callGeminiWebRecipeExtraction(apiKey, webUrl, htmlSnippet = "", targetPortions = 0) {
    // Nettoyer le HTML (hors scripts/styles/nav) et tronquer à 12 Ko avant envoi
    const cleanSnippet = extractReadableTextFromHtml(htmlSnippet, 12000);

    // Refuser catégoriquement d'appeler Gemini sans contenu réel de la page (anti-hallucination)
    if (!cleanSnippet || cleanSnippet.length < 180) {
        const blockedErr = new Error("Contenu de la page insuffisant ou bloqué : impossible d'extraire la recette fidèlement.");
        blockedErr.code = 'SITE_BLOCKED';
        throw blockedErr;
    }

    if (edgeProxyState.hasServerKey) {
        try {
            const data = await callEdgeProxy({
                action: 'gemini-web',
                webUrl,
                htmlSnippet: cleanSnippet,
                targetPortions
            }, 32000);
            if (data && data.recipe) {
                if (data.recipe.found === false) {
                    const err = new Error(data.recipe.reason || "Recette absente ou bloquée dans le contenu reçu.");
                    err.code = 'NO_RECIPE_FOUND';
                    throw err;
                }
                return data.recipe;
            }
        } catch (err) {
            if (!shouldFallbackFromEdgeError(err, apiKey)) throw err;
            console.warn("Edge gemini-web timeout/indisponible, repli clé locale:", err.message);
        }
    }

    if (!apiKey) {
        const err = new Error("Clé Gemini requise.");
        err.status = 401;
        err.code = 'INVALID_KEY';
        throw err;
    }

    const portionsInstruction = targetPortions > 0
        ? `Adapte proportionnellement les quantités des ingrédients pour exactement ${targetPortions} personne(s), et indique "servings": ${targetPortions}.`
        : `Conserve STRICTEMENT les quantités et le nombre de personnes d'origine tels qu'écrits dans le texte ("servings": null si non précisé).`;

    const promptText = `Tu es un extracteur LITTÉRAL strict de recettes de cuisine en français.
Source : ${webUrl}

Texte réel extrait de la page :
"""
${cleanSnippet}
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
  "servings": ${targetPortions > 0 ? targetPortions : 'null'},
  "keywords": ["mot-clé tiré du texte"],
  "ingredients": [
    "Ingrédient exact tel qu'écrit"
  ],
  "instructions": [
    "Étape exacte telle qu'écrite"
  ],
  "imageUrl": "URL de l'image si repérée dans l'extrait, sinon null"
}`;

    const attemptWeb = async (models) => {
        let lastError = null;
        let sawNotFound = false;

        for (const model of models) {
            let timer = null;
            try {
                const controller = new AbortController();
                timer = setTimeout(() => controller.abort(), 14000);

                const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
                const response = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    signal: controller.signal,
                    body: JSON.stringify({
                        contents: [{ parts: [{ text: promptText }] }],
                        generationConfig: buildGeminiGenConfig(model, {
                            temperature: 0,
                            response_mime_type: "application/json"
                        })
                    })
                });
                clearTimeout(timer);

                if (!response.ok) {
                    const errJson = await response.json().catch(() => ({}));
                    const err = new Error(errJson?.error?.message || `HTTP ${response.status}`);
                    err.status = response.status;
                    if (response.status === 401 || response.status === 403 || response.status === 429) {
                        throw err;
                    }
                    if (response.status === 404) sawNotFound = true;
                    throw err;
                }

                const data = await response.json();
                const textResponse = data.candidates?.[0]?.content?.parts?.[0]?.text;
                if (!textResponse) throw new Error("Réponse vide de Gemini");

                let cleanJsonStr = textResponse.trim();
                if (cleanJsonStr.startsWith('```')) {
                    cleanJsonStr = cleanJsonStr.replace(/^```(json)?\n?/, '').replace(/\n?```$/, '').trim();
                }

                const parsed = JSON.parse(cleanJsonStr);
                promoteWorkingGeminiModel(model);
                if (parsed && parsed.found === false) {
                    const notFoundErr = new Error(parsed.reason || "Recette absente ou bloquée dans le contenu reçu.");
                    notFoundErr.code = 'NO_RECIPE_FOUND';
                    throw notFoundErr;
                }
                return { ok: true, parsed };
            } catch (err) {
                console.warn(`Gemini web extraction échoué sur ${model}:`, err);
                if (err && (err.code === 'NO_RECIPE_FOUND' || err.status === 401 || err.status === 403 || err.status === 429)) {
                    throw err;
                }
                lastError = err;
            } finally {
                if (timer) clearTimeout(timer);
            }
        }
        return { ok: false, sawNotFound, lastError };
    };

    const models = await getGeminiCandidateModels(apiKey);
    const firstTry = await attemptWeb(models);
    if (firstTry.ok) return firstTry.parsed;

    if (firstTry.sawNotFound && !cachedGeminiModels) {
        const refreshed = await fetchAvailableGeminiModels(apiKey);
        const retry = await attemptWeb(refreshed);
        if (retry.ok) return retry.parsed;
        if (retry.lastError) throw retry.lastError;
    }

    throw firstTry.lastError || new Error("Échec d'analyse par l'IA");
}

/**
 * Importer automatiquement une recette complète depuis une URL
 */
async function importRecipeFromWebUrl(rawUrl) {
    const cleanUrl = normalizeRecipeUrl(rawUrl);
    if (!cleanUrl || !cleanUrl.startsWith('http')) {
        setUrlImportStatus('error', {
            code: 'INVALID_URL',
            title: 'Lien de recette invalide',
            message: 'Collez une adresse complète commençant par http:// ou https://.',
            retryable: false
        });
        showToast("Veuillez entrer une adresse de recette valide.", "error");
        return;
    }

    const importBtn = document.getElementById('importFromUrlBtn');

    setUrlImportStatus('loading', "Connexion au site de recette...");
    if (importBtn) {
        importBtn.disabled = true;
        importBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> <span>Importation...</span>';
    }

    let recipeResult = null;
    let fetchedHtml = null;

    try {
        // 1. Récupérer le HTML (Edge Function prioritaire ou proxys parallèles)
        setUrlImportStatus('loading', "Téléchargement de la page de recette...");
        try {
            fetchedHtml = await fetchHtmlWithCorsFallback(cleanUrl);
        } catch (proxyErr) {
            console.warn("Échec récupération HTML direct:", proxyErr);
        }

        // 2. Extraire les métadonnées Schema.org Recipe si on a le HTML
        const rawTargetPortions = parseInt(document.getElementById('importPortionsInput')?.value || '0', 10);
        const targetPortions = Number.isFinite(rawTargetPortions) && rawTargetPortions > 0 ? rawTargetPortions : 0;
        if (fetchedHtml) {
            setUrlImportStatus('loading', "Extraction des ingrédients et étapes...");
            const schemaData = extractSchemaRecipeFromHtml(fetchedHtml, cleanUrl);
            if (schemaData && schemaData.ingredients.length > 0 && schemaData.instructions.length > 0) {
                // Adapter les quantités Schema.org uniquement si l'utilisateur a choisi un nombre de personnes différent
                if (targetPortions > 0 && schemaData.servings && schemaData.servings > 0 && schemaData.servings !== targetPortions) {
                    schemaData.ingredients = schemaData.ingredients.map(ing =>
                        scaleIngredientAmount(ing, targetPortions, schemaData.servings)
                    );
                    schemaData.servings = targetPortions;
                }
                recipeResult = schemaData;
            }
        }

        // 3. Repli intelligent via l'IA Gemini UNIQUEMENT si la page a été réellement récupérée (zéro invention)
        if (!recipeResult) {
            const readableText = fetchedHtml ? extractReadableTextFromHtml(fetchedHtml, 12000) : '';
            if (!fetchedHtml || readableText.length < 180) {
                const blockedErr = new Error("Accès direct au site restreint (protection anti-bot ou contenu bloqué).");
                blockedErr.code = 'SITE_BLOCKED';
                throw blockedErr;
            }

            let apiKey = getGeminiApiKey();
            if (!edgeProxyState.hasServerKey && !apiKey) {
                setUrlImportStatus('loading', "Vérification de la configuration IA...");
                await checkEdgeProxyHealth();
                if (!edgeProxyState.hasServerKey) {
                    await syncCloudApiKey();
                    apiKey = getGeminiApiKey();
                }
            }

            if (edgeProxyState.hasServerKey || apiKey) {
                const loadingLabel = targetPortions > 0
                    ? `Analyse fidèle de la page par l'IA (ajustée pour ${targetPortions} pers.)...`
                    : "Analyse fidèle de la page par l'IA...";
                setUrlImportStatus('loading', loadingLabel);
                recipeResult = await callGeminiWebRecipeExtraction(apiKey, cleanUrl, fetchedHtml, targetPortions);
            } else {
                const notFoundErr = new Error("Impossible de trouver une recette structurée sur cette page.");
                notFoundErr.code = 'NO_RECIPE_FOUND';
                throw notFoundErr;
            }
        }

        if (!recipeResult || (!recipeResult.title && (!recipeResult.ingredients || recipeResult.ingredients.length === 0))) {
            const notFoundErr = new Error("Impossible de trouver une recette sur cette page.");
            notFoundErr.code = 'NO_RECIPE_FOUND';
            throw notFoundErr;
        }

        // 4. Extraire toutes les photos candidates de la page web (ou rechercher en ligne si aucune trouvée)
        const htmlCandidates = fetchedHtml
            ? extractCandidateImagesFromHtml(fetchedHtml, cleanUrl, recipeResult._rawSchemaItem || null)
            : [];
        const combinedCandidates = [];
        const seenCandidateKeys = new Set();
        const pushUniqueCandidate = (rawImgUrl) => {
            if (!rawImgUrl || combinedCandidates.length >= 8) return;
            const abs = makeAbsoluteUrl(String(rawImgUrl).trim(), cleanUrl);
            const safe = isSafeHttpImageUrl(abs);
            if (!safe || isExcludedPageImageUrl(safe)) return;
            const key = getCanonicalImageKey(safe);
            if (!key || seenCandidateKeys.has(key)) return;
            seenCandidateKeys.add(key);
            combinedCandidates.push(safe);
        };

        if (recipeResult.imageUrl) {
            pushUniqueCandidate(recipeResult.imageUrl);
        }
        htmlCandidates.forEach(pushUniqueCandidate);

        urlCandidateImages = combinedCandidates;
        urlCandidateSourceUrl = cleanUrl;
        selectedUrlCoverImage = null;

        if (combinedCandidates.length >= 1) {
            setUrlImportStatus('loading', combinedCandidates.length > 1
                ? `${combinedCandidates.length} photos trouvées — préparation de la couverture...`
                : "Récupération de la photo du plat...");
            await applyCoverPhotoFromUrl(combinedCandidates[0], { replaceExistingCover: true, silent: true });
            if (combinedCandidates.length >= 2) {
                renderUrlPhotoPicker(combinedCandidates);
            } else {
                hideUrlPhotoPickerBanner();
            }
        } else {
            hideUrlPhotoPickerBanner();
            // Aucune photo trouvée sur la page : tentative rapide non bloquante via Wikipédia / Wikimedia (3.5s)
            const importSession = formSessionToken;
            const autoTitle = recipeResult.title || '';
            const autoType = recipeResult.type || '';
            const autoKeywords = Array.isArray(recipeResult.keywords) ? recipeResult.keywords : [];
            if (autoTitle) {
                searchRecipePhotosOnline(autoTitle, autoType, autoKeywords, 3500)
                    .then(onlinePhotos => {
                        const recipeModal = document.getElementById('recipeModal');
                        if (
                            importSession !== formSessionToken ||
                            !recipeModal ||
                            recipeModal.classList.contains('hidden') ||
                            !Array.isArray(onlinePhotos) ||
                            onlinePhotos.length === 0
                        ) {
                            return;
                        }
                        if (currentRecipeImages.length === 0 && pendingImageBlobs.length === 0) {
                            applyCoverPhotoFromUrl(onlinePhotos[0].fullUrl, { replaceExistingCover: true, silent: true });
                        }
                        const gridEl = document.getElementById('photoCandidatesGrid');
                        if (gridEl) {
                            renderCandidateCardsIntoGrid(gridEl, onlinePhotos, { replaceExistingCover: false, showSource: true });
                            setPhotoSearchStatus('success', `${onlinePhotos.length} photo${onlinePhotos.length > 1 ? 's' : ''} suggérée${onlinePhotos.length > 1 ? 's' : ''} automatiquement — cliquez pour changer.`);
                        }
                        if (onlinePhotos.length >= 2) {
                            renderUrlPhotoPicker(onlinePhotos, `📸 ${onlinePhotos.length} photos suggérées — choisissez celle que vous voulez :`);
                        }
                    })
                    .catch(() => { });
            }
        }

        // 5. Remplir les champs du formulaire
        setUrlImportStatus('loading', "Application dans la recette...");
        document.getElementById('recipeTitle').value = recipeResult.title || document.getElementById('recipeTitle').value || "Recette Web";
        if (recipeResult.type && ['entree', 'plat', 'dessert', 'boisson'].includes(recipeResult.type)) {
            document.getElementById('recipeType').value = recipeResult.type;
        }

        // Mots-clés
        const existingKw = document.getElementById('recipeKeywords').value.split(',').map(k => k.trim()).filter(Boolean);
        const importedKw = Array.isArray(recipeResult.keywords) ? recipeResult.keywords : [];
        const domainName = cleanUrl.replace(/^https?:\/\/(?:www\.)?([^\/]+).*$/, '$1').split('.')[0];
        if (domainName && !importedKw.includes(domainName)) importedKw.push(domainName);
        const allKw = [...new Set([...existingKw, ...importedKw])];
        document.getElementById('recipeKeywords').value = allKw.join(', ');

        // Contenu (Ingrédients + Instructions) : conserver les portions exactes d'origine (ne jamais inventer)
        const finalPortions = (typeof recipeResult.servings === 'number' && recipeResult.servings > 0)
            ? recipeResult.servings
            : (targetPortions > 0 && recipeResult.source !== 'dom' ? targetPortions : null);
        let formattedContent = "";
        if (Array.isArray(recipeResult.ingredients) && recipeResult.ingredients.length > 0) {
            const ingHeader = finalPortions ? `INGRÉDIENTS (pour ${finalPortions} personnes) :\n` : `INGRÉDIENTS :\n`;
            formattedContent += ingHeader + recipeResult.ingredients.map(ing => {
                const s = String(ing || '').trim();
                return s.startsWith('-') || s.startsWith('•') ? s : `- ${s}`;
            }).join('\n') + "\n\n";
        }
        if (Array.isArray(recipeResult.instructions) && recipeResult.instructions.length > 0) {
            formattedContent += "PRÉPARATION :\n" + recipeResult.instructions.map((step, idx) => {
                const s = String(step || '').trim();
                return /^\d+[\.\)]/.test(s) ? s : `${idx + 1}. ${s}`;
            }).join('\n');
        }
        if (!formattedContent && recipeResult.content) {
            formattedContent = recipeResult.content;
        }

        document.getElementById('recipeContent').value = formattedContent;
        document.getElementById('recipeUrl').value = cleanUrl;
        syncPickFromUrlPhotosBtn();

        renderFormImagePreviews();

        // Basculer sur l'onglet texte pour voir les ingrédients et étapes
        switchFormTab('text-tab');

        const photoNote = combinedCandidates.length >= 2
            ? ` (${combinedCandidates.length} photos disponibles au choix !)`
            : '';
        setUrlImportStatus('success', `Recette importée avec succès !${photoNote}`);
        showToast(
            combinedCandidates.length >= 2
                ? `Recette importée ! ${combinedCandidates.length} photos trouvées — choisissez votre préférée en haut du formulaire.`
                : "Recette importée avec succès ! Titre, ingrédients, étapes et photo pré-remplis.",
            "success"
        );

        setTimeout(() => {
            const box = document.getElementById('urlImportStatus');
            if (box && box.classList.contains('success')) {
                setUrlImportStatus('hidden');
            }
        }, 4000);

    } catch (err) {
        console.error("Erreur import web:", err);
        const classified = classifyAppError(err, 'url-import');
        setUrlImportStatus('error', classified, () => importRecipeFromWebUrl(cleanUrl));
        showToast(`${classified.title} : ${classified.message}`, "error");
    } finally {
        if (importBtn) {
            importBtn.disabled = false;
            importBtn.innerHTML = '<i class="fa-solid fa-cloud-arrow-down"></i> <span>Importer la recette</span>';
        }
    }
}

async function fetchImageAsBlob(imageUrl) {
    const safeUrl = isSafeHttpImageUrl(imageUrl);
    if (!safeUrl) return null;

    // 1. Priorité à l'Edge Function Supabase si disponible
    if (edgeProxyState.available) {
        try {
            const data = await callEdgeProxy({ action: 'fetch-image', url: safeUrl }, 8000);
            if (data && data.dataUrl) {
                const res = await fetch(data.dataUrl);
                const blob = await res.blob();
                if (blob && blob.type.startsWith('image/')) return blob;
            }
        } catch { }
    }

    // 2. Tentative directe (rapide sur Wikipédia / Wikimedia Commons / CDN CORS-compatibles, timeout 3.5s)
    let directTimer = null;
    try {
        const directController = new AbortController();
        directTimer = setTimeout(() => directController.abort(), 3500);
        const res = await fetch(safeUrl, { signal: directController.signal });
        if (res.ok) {
            const blob = await res.blob();
            clearTimeout(directTimer);
            if (blob && blob.type.startsWith('image/')) return blob;
        }
    } catch { } finally {
        if (directTimer) clearTimeout(directTimer);
    }

    // 3. Repli proxy public avec timeout strict 3.5s
    let timer = null;
    try {
        const controller = new AbortController();
        timer = setTimeout(() => controller.abort(), 3500);
        const proxied = `https://api.allorigins.win/raw?url=${encodeURIComponent(safeUrl)}`;
        const res = await fetch(proxied, { signal: controller.signal });
        if (res.ok) {
            const blob = await res.blob();
            clearTimeout(timer);
            if (blob && blob.type.startsWith('image/')) return blob;
        }
    } catch { } finally {
        if (timer) clearTimeout(timer);
    }
    return null;
}

/**
 * Vérifie que l'IA Gemini (Edge Function serveur ou clé locale) est prête avant un appel Vision
 */
async function ensureGeminiVisionReady() {
    let apiKey = getGeminiApiKey();

    // Relance le diagnostic si jamais effectué ou si un échec transitoire au démarrage a laissé l'état « indisponible »
    if (!edgeProxyState.checked || (!edgeProxyState.available && !apiKey)) {
        await checkEdgeProxyHealth();
    }

    if (!edgeProxyState.hasServerKey && !apiKey) {
        await syncCloudApiKey();
        apiKey = getGeminiApiKey();
    }

    if (!edgeProxyState.hasServerKey && !apiKey) {
        return { ready: false, apiKey: '' };
    }
    return { ready: true, apiKey };
}

/**
 * Formate proprement une recette structurée (ingrédients + étapes) en texte carnet
 */
function formatStructuredRecipeText(parsed) {
    const servings = (typeof parsed?.servings === 'number' && parsed.servings > 0) ? parsed.servings : null;
    let formattedContent = "";
    if (Array.isArray(parsed?.ingredients) && parsed.ingredients.length > 0) {
        const ingHeader = servings ? `INGRÉDIENTS (pour ${servings} personnes) :\n` : `INGRÉDIENTS :\n`;
        formattedContent += ingHeader + parsed.ingredients.map(ing => {
            const s = String(ing || '').trim();
            return s.startsWith('-') || s.startsWith('•') ? s : `- ${s}`;
        }).join('\n') + "\n\n";
    }
    if (Array.isArray(parsed?.instructions) && parsed.instructions.length > 0) {
        formattedContent += "PRÉPARATION :\n" + parsed.instructions.map((step, idx) => {
            const s = String(step || '').trim();
            return /^\d+[\.\)]/.test(s) ? s : `${idx + 1}. ${s}`;
        }).join('\n');
    }
    if (!formattedContent) {
        formattedContent = parsed?.content || "";
    }
    return formattedContent.trim();
}

/**
 * Formate et injecte dans le formulaire la recette structurée retournée par Gemini Vision ou Suggestions IA
 */
function applyAiParsedRecipeToForm(parsed, newPageBlobs = [], pageCount = 1, options = {}) {
    const formattedContent = formatStructuredRecipeText(parsed);
    const defaultKeywords = Array.isArray(options.defaultKeywords) ? options.defaultKeywords : ['manuscrit', 'scan'];

    if (Array.isArray(newPageBlobs) && newPageBlobs.length > 0) {
        const validBlobs = newPageBlobs.filter(Boolean);
        pendingImageBlobs.push(...validBlobs);
    }

    const totalPages = Math.max(0, pageCount || (currentRecipeImages.length + pendingImageBlobs.length));
    const pageLabel = totalPages > 1 ? ` (${totalPages} pages)` : '';
    const modalTitle = document.getElementById('modalTitle');
    if (modalTitle) {
        modalTitle.textContent = editingRecipeId ? `Modifier la recette${pageLabel}` : `Recette Déchiffrée via IA${pageLabel}`;
    }

    const titleInput = document.getElementById('recipeTitle');
    if (titleInput && (!titleInput.value.trim() || titleInput.value === "Nouvelle Recette")) {
        titleInput.value = parsed.title || "Nouvelle Recette";
    }

    if (['entree', 'plat', 'dessert', 'boisson'].includes(parsed.type)) {
        const typeSelect = document.getElementById('recipeType');
        if (typeSelect) typeSelect.value = parsed.type;
    }

    const keywordsInput = document.getElementById('recipeKeywords');
    if (keywordsInput) {
        const existingKeywords = keywordsInput.value
            .split(',').map(k => k.trim()).filter(Boolean);
        const aiKeywords = Array.isArray(parsed.keywords) && parsed.keywords.length > 0 ? parsed.keywords : defaultKeywords;
        const mergedKeywords = [...new Set([...existingKeywords, ...aiKeywords])];
        keywordsInput.value = mergedKeywords.join(', ');
    }

    const contentArea = document.getElementById('recipeContent');
    if (contentArea) {
        const existingContent = contentArea.value.trim();
        contentArea.value = existingContent
            ? `${existingContent}\n\n${formattedContent}`
            : formattedContent;
    }

    renderFormImagePreviews();
    switchFormTab('text-tab');

    const banner = document.getElementById('aiSuccessBanner');
    const bannerText = document.getElementById('aiSuccessBannerText');
    if (banner && bannerText) {
        bannerText.textContent = `Recette retranscrite par l'IA${pageLabel} ! Vérifiez le texte ci-dessous puis appuyez sur « Enregistrer la recette ».`;
        banner.classList.remove('hidden');
    }
}

/**
 * Redimensionne un Blob ou une URL d'image à maxDim (1600px) et retourne le Base64 JPEG (sans préfixe data:)
 */
async function blobToOcrBase64(blobOrUrl, maxDim = 1600) {
    let blob = null;
    if (blobOrUrl instanceof Blob) {
        blob = blobOrUrl;
    } else if (typeof blobOrUrl === 'string' && blobOrUrl.trim()) {
        if (blobOrUrl.startsWith('data:')) {
            const res = await fetch(blobOrUrl);
            blob = await res.blob();
        } else {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 5000);
            try {
                const res = await fetch(blobOrUrl, { signal: controller.signal });
                if (res.ok) blob = await res.blob();
            } catch { } finally {
                clearTimeout(timer);
            }
            if (!blob) {
                blob = await fetchImageAsBlob(blobOrUrl);
            }
        }
    }

    if (!blob) {
        throw new Error("Impossible de charger l'image pour l'analyse IA.");
    }

    const objectUrl = URL.createObjectURL(blob);
    try {
        const img = await new Promise((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error("Format d'image illisible sur cet appareil."));
            el.src = objectUrl;
        });

        let w = img.width;
        let h = img.height;
        if (w > maxDim || h > maxDim) {
            if (w > h) {
                h = Math.round((h * maxDim) / w);
                w = maxDim;
            } else {
                w = Math.round((w * maxDim) / h);
                h = maxDim;
            }
        }

        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        const b64 = c.toDataURL('image/jpeg', 0.85).split(',')[1];
        releaseCanvasMemory(c);
        return b64;
    } finally {
        URL.revokeObjectURL(objectUrl);
    }
}

/**
 * Rédiger automatiquement via l'IA Google Gemini Vision (Recommandé pour le manuscrit, livres et captures d'écran)
 */
async function runGeminiVisionOcr(options = {}) {
    if (isOcrRunning) return;
    isOcrRunning = true;
    const myRequestToken = ++ocrRequestToken;

    const quickOcrBtn = document.getElementById('quickOcrBtn');
    const chooseOcrBtn = document.getElementById('chooseOcrBtn');
    // Seuls les boutons IA sont verrouillés : le mode manuscrit reste toujours disponible pendant l'analyse
    if (quickOcrBtn) quickOcrBtn.disabled = true;
    if (chooseOcrBtn) chooseOcrBtn.style.pointerEvents = 'none';

    const progressContainer = document.getElementById('ocrProgressContainer');
    const progressBar = document.getElementById('ocrProgressBar');
    const statusMsg = document.getElementById('ocrStatusMsg');
    const noteElem = document.getElementById('ocrEngineNote');
    const scannerErrBox = document.getElementById('scannerErrorBox');

    // Progression immédiate (avant tout appel réseau) pour que l'utilisateur voie que l'IA démarre
    if (scannerErrBox) {
        scannerErrBox.classList.add('hidden');
        scannerErrBox.innerHTML = '';
    }
    if (progressContainer) {
        progressContainer.classList.remove('hidden');
        if (progressBar) progressBar.style.width = '10%';
        if (statusMsg) statusMsg.textContent = "Connexion à l'IA Gemini...";
        try {
            progressContainer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } catch { }
    }

    try {
        const { ready, apiKey } = await ensureGeminiVisionReady();
        if (myRequestToken !== ocrRequestToken) return;
        if (!ready) {
            if (options.autoTriggered && scannerErrBox) {
                renderInlineError(scannerErrBox, {
                    code: 'INVALID_KEY',
                    title: 'Clé IA Google Gemini requise pour la transcription automatique',
                    message: 'Configurez votre clé gratuite (1 fois) pour que l’IA déchiffre vos photos automatiquement, ou cliquez sur « Garder le scan seul ».',
                    retryable: true,
                    actionType: 'open-ai-settings',
                    actionLabel: 'Configurer la clé IA'
                }, {
                    onRetry: () => runGeminiVisionOcr(),
                    onDismiss: () => scannerErrBox.classList.add('hidden')
                });
            } else {
                showToast("Veuillez renseigner votre clé gratuite Google Gemini pour transcrire la recette.", "info");
                openAiSettingsModal();
            }
            return;
        }

        if (scannedPages.length === 0) {
            showToast("Aucune page à numériser.", "error");
            return;
        }

        if (scannedPages.length > 6) {
            const tooManyErr = new Error("Maximum 6 pages par analyse IA.");
            tooManyErr.code = 'TOO_MANY_PAGES';
            throw tooManyErr;
        }

        if (progressBar) progressBar.style.width = '20%';
        if (statusMsg) statusMsg.textContent = "Préparation des scans pour l'IA Gemini...";
        if (noteElem) {
            noteElem.textContent = edgeProxyState.hasServerKey
                ? "Lecture et déchiffrement via Google Gemini (mode sécurisé serveur)..."
                : "Lecture et déchiffrement culinaire via l'IA Google Gemini Vision...";
        }

        let base64Images = [];
        let newPageBlobs = [];
        const snapshotPages = [...scannedPages];

        for (let i = 0; i < snapshotPages.length; i++) {
            const page = snapshotPages[i];
            // Canvas brut optimisé (max 1600px, sans blanchiment destructif) pour l'API Gemini
            const ocrCanvas = createOcrCanvasForPage(page, 1600, false);
            const dataUrl = ocrCanvas.toDataURL('image/jpeg', 0.85);
            releaseCanvasMemory(ocrCanvas);
            base64Images.push(dataUrl.split(',')[1]);

            // Conserver le blob HD avec filtre de scan pour l'enregistrement final Supabase
            const hdCanvas = createProcessedCanvasForPage(page);
            const pageBlob = await canvasToBlobPromise(hdCanvas, 'image/jpeg', 0.90);
            releaseCanvasMemory(hdCanvas);
            if (pageBlob) {
                newPageBlobs.push(pageBlob);
            }
        }

        if (myRequestToken !== ocrRequestToken) return;

        // Pré-contrôle de la taille cumulée : ré-encodage plus léger si nécessaire
        const totalB64Size = (list) => list.reduce((sum, b64) => sum + (b64 ? b64.length : 0), 0);
        if (totalB64Size(base64Images) > 3.8 * 1024 * 1024) {
            if (statusMsg) statusMsg.textContent = "Optimisation des images pour l'envoi...";
            const lighterImages = [];
            for (const page of snapshotPages) {
                const lightCanvas = createOcrCanvasForPage(page, 1280, false);
                const lightUrl = lightCanvas.toDataURL('image/jpeg', 0.78);
                releaseCanvasMemory(lightCanvas);
                lighterImages.push(lightUrl.split(',')[1]);
            }
            base64Images = lighterImages;
            if (totalB64Size(base64Images) > 4 * 1024 * 1024) {
                const bigErr = new Error("Images trop volumineuses pour l'analyse IA.");
                bigErr.code = 'PAYLOAD_TOO_LARGE';
                throw bigErr;
            }
        }

        if (myRequestToken !== ocrRequestToken) return;

        if (progressBar) progressBar.style.width = '55%';
        if (statusMsg) statusMsg.textContent = `Déchiffrement IA de ${snapshotPages.length} page(s) en cours...`;

        const parsed = await callGeminiVision(apiKey, base64Images);

        // Ignorer la réponse si le scanner a été fermé ou réinitialisé entre-temps
        const scannerModal = document.getElementById('scannerModal');
        if (myRequestToken !== ocrRequestToken || !scannerModal || scannerModal.classList.contains('hidden')) {
            return;
        }

        if (progressBar) progressBar.style.width = '100%';
        if (statusMsg) statusMsg.textContent = "Recette déchiffrée avec succès !";

        // Fermer le scanner et pré-remplir le formulaire (sans écraser une édition en cours)
        scannerModal.classList.add('hidden');
        if (!scannerLaunchedFromForm && !editingRecipeId) {
            resetRecipeForm();
        }
        scannerLaunchedFromForm = false;

        applyAiParsedRecipeToForm(parsed, newPageBlobs, snapshotPages.length);

        const recipeModal = document.getElementById('recipeModal');
        recipeModal.classList.remove('hidden');
        syncBodyModalLock();
        const modalScroll = recipeModal.querySelector('.modal-content');
        if (modalScroll) modalScroll.scrollTop = 0;
        showToast(`Recette déchiffrée avec succès par l'IA Gemini !`, "success");

    } catch (err) {
        if (myRequestToken !== ocrRequestToken) return;
        console.error("Erreur Gemini Vision:", err);
        const classified = classifyAppError(err, 'scanner-ocr');
        if (scannerErrBox) {
            const withManuscriptHint = {
                ...classified,
                message: `${classified.message || ''} Vous pouvez aussi cliquer sur « Importer en manuscrit » juste en dessous pour enregistrer la photo sans attendre l’IA.`.trim()
            };
            renderInlineError(scannerErrBox, withManuscriptHint, {
                onRetry: () => runGeminiVisionOcr(),
                onDismiss: () => scannerErrBox.classList.add('hidden')
            });
            try {
                scannerErrBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            } catch { }
        }
        showToast(`${classified.title} : ${classified.message}`, "error");
    } finally {
        // Ne jamais toucher à l'état d'une tentative plus récente (ou d'un reset du scanner)
        if (myRequestToken === ocrRequestToken) {
            isOcrRunning = false;
            if (quickOcrBtn) quickOcrBtn.disabled = false;
            if (chooseOcrBtn) chooseOcrBtn.style.pointerEvents = '';
            setTimeout(() => {
                if (myRequestToken === ocrRequestToken && progressContainer) {
                    progressContainer.classList.add('hidden');
                }
            }, 500);
        }
    }
}

/**
 * Analyse directement les photos déjà présentes dans le formulaire (#recipeModal) via Gemini Vision
 */
async function analyzeFormImagesWithAi() {
    if (isOcrRunning) {
        showToast("Une analyse IA est déjà en cours, patientez un instant.", "info");
        return;
    }
    const allSources = [...currentRecipeImages, ...pendingImageBlobs];
    if (allSources.length === 0) {
        showToast("Ajoutez d'abord une photo ou collez une image.", "info");
        return;
    }

    isOcrRunning = true;
    const myOcrToken = ++ocrRequestToken;
    const myFormAiSession = formAiSessionToken;
    const isFormAiStale = () =>
        myOcrToken !== ocrRequestToken ||
        myFormAiSession !== formAiSessionToken ||
        document.getElementById('recipeModal')?.classList.contains('hidden');
    const progressEl = document.getElementById('formAiProgress');
    const progressText = document.getElementById('formAiProgressText');
    const errBox = document.getElementById('formAiErrorBox');
    const analyzeBtn = document.getElementById('formAnalyzeImagesBtn');

    if (analyzeBtn) analyzeBtn.disabled = true;
    if (errBox) {
        errBox.classList.add('hidden');
        errBox.innerHTML = '';
    }

    try {
        const { ready, apiKey } = await ensureGeminiVisionReady();
        if (isFormAiStale()) return;
        if (!ready) {
            if (errBox) {
                renderInlineError(errBox, {
                    code: 'INVALID_KEY',
                    title: 'Clé IA Google Gemini requise',
                    message: 'Configurez votre clé gratuite pour retranscrire cette photo automatiquement.',
                    retryable: true,
                    actionType: 'open-ai-settings',
                    actionLabel: 'Configurer la clé IA'
                }, {
                    onRetry: () => analyzeFormImagesWithAi(),
                    onDismiss: () => errBox.classList.add('hidden')
                });
                try { errBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch { }
            }
            showToast("Veuillez renseigner votre clé gratuite Google Gemini pour transcrire la photo.", "info");
            return;
        }

        if (progressEl) progressEl.classList.remove('hidden');
        if (progressText) progressText.textContent = "Préparation des images (max 1600px) pour l'IA...";

        const base64Images = [];
        for (const src of allSources) {
            base64Images.push(await blobToOcrBase64(src, 1600));
            if (isFormAiStale()) return;
        }

        if (progressText) {
            progressText.textContent = `Analyse IA de ${base64Images.length} image(s) en cours...`;
        }

        const parsed = await callGeminiVision(apiKey, base64Images);
        // Ignorer le résultat si le formulaire a été fermé, réinitialisé ou si le scanner a repris la main
        if (isFormAiStale()) return;
        applyAiParsedRecipeToForm(parsed, [], base64Images.length);

        const recipeModal = document.getElementById('recipeModal');
        const modalScroll = recipeModal?.querySelector('.modal-content');
        if (modalScroll) modalScroll.scrollTop = 0;
        showToast("Photo retranscrite avec succès par l'IA Gemini !", "success");
    } catch (err) {
        if (isFormAiStale()) return;
        console.error("Erreur analyse image formulaire:", err);
        const classified = classifyAppError(err, 'scanner-ocr');
        if (errBox) {
            renderInlineError(errBox, classified, {
                onRetry: () => analyzeFormImagesWithAi(),
                onDismiss: () => errBox.classList.add('hidden')
            });
            try { errBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch { }
        }
        showToast(`${classified.title} : ${classified.message}`, "error");
    } finally {
        if (myOcrToken === ocrRequestToken) isOcrRunning = false;
        if (analyzeBtn) analyzeBtn.disabled = false;
        if (progressEl) progressEl.classList.add('hidden');
    }
}

/**
 * Fallback : Reconnaissance locale via Tesseract.js (chargé paresseusement uniquement à la demande)
 */
async function runLocalTesseractOcr() {
    if (isOcrRunning) return;
    if (scannedPages.length === 0) {
        showToast("Aucune page à numériser.", "error");
        return;
    }

    isOcrRunning = true;
    const myRequestToken = ++ocrRequestToken;
    const progressContainer = document.getElementById('ocrProgressContainer');
    const progressBar = document.getElementById('ocrProgressBar');
    const statusMsg = document.getElementById('ocrStatusMsg');
    const noteElem = document.getElementById('ocrEngineNote');
    const scannerErrBox = document.getElementById('scannerErrorBox');

    if (scannerErrBox) {
        scannerErrBox.classList.add('hidden');
        scannerErrBox.innerHTML = '';
    }

    progressContainer.classList.remove('hidden');
    progressBar.style.width = '10%';
    statusMsg.textContent = "Chargement du moteur OCR local...";
    if (noteElem) noteElem.textContent = "Attention : Tesseract fonctionne uniquement sur du texte dactylographié/imprimé.";

    try {
        const TesseractLib = await loadTesseractLazy();
        if (myRequestToken !== ocrRequestToken) return;

        let extractedTexts = [];
        let newPageBlobs = [];
        const snapshotPages = [...scannedPages];

        for (let i = 0; i < snapshotPages.length; i++) {
            const page = snapshotPages[i];
            const pageNum = i + 1;
            const totalPages = snapshotPages.length;

            statusMsg.textContent = `Lecture locale page ${pageNum}/${totalPages}...`;
            progressBar.style.width = `${Math.round((i / totalPages) * 80) + 10}%`;

            // Un seul rendu HD par page : extraire d'abord le blob, puis appliquer le filtre N&B pour l'OCR
            const workCanvas = createProcessedCanvasForPage(page);
            const pageBlob = await canvasToBlobPromise(workCanvas, 'image/jpeg', 0.90);
            if (pageBlob) newPageBlobs.push(pageBlob);

            applyScanFilter(workCanvas.getContext('2d'), workCanvas.width, workCanvas.height, 'scan-bw', 25);

            const result = await TesseractLib.recognize(
                workCanvas,
                'fra',
                {
                    langPath: 'https://cdn.jsdelivr.net/gh/naptha/tessdata@gh-pages/4.0.0',
                    logger: m => {
                        if (m.status === 'recognizing text') {
                            const pct = Math.round(m.progress * 100);
                            statusMsg.textContent = `Page ${pageNum}/${totalPages} : lecture (${pct}%)...`;
                        }
                    }
                }
            );
            releaseCanvasMemory(workCanvas);

            if (myRequestToken !== ocrRequestToken) return;
            extractedTexts.push(result.data.text);
        }

        const scannerModal = document.getElementById('scannerModal');
        if (myRequestToken !== ocrRequestToken || !scannerModal || scannerModal.classList.contains('hidden')) {
            return;
        }

        progressBar.style.width = '100%';
        statusMsg.textContent = "Transcription locale terminée !";

        const parsed = parseMultiPageRecipeTexts(extractedTexts);

        scannerModal.classList.add('hidden');
        if (!scannerLaunchedFromForm && !editingRecipeId) {
            resetRecipeForm();
        }
        scannerLaunchedFromForm = false;
        pendingImageBlobs.push(...newPageBlobs);

        const pageLabel = snapshotPages.length > 1 ? ` (${snapshotPages.length} pages)` : '';
        document.getElementById('modalTitle').textContent = editingRecipeId ? `Modifier la recette${pageLabel}` : `Recette Rédigée via OCR local${pageLabel}`;

        const titleInput = document.getElementById('recipeTitle');
        if (!titleInput.value.trim() || titleInput.value === "Nouvelle Recette") {
            titleInput.value = parsed.title || "Nouvelle Recette";
        }
        document.getElementById('recipeType').value = parsed.type;

        const existingKeywords = document.getElementById('recipeKeywords').value
            .split(',').map(k => k.trim()).filter(Boolean);
        const mergedKeywords = [...new Set([...existingKeywords, ...parsed.keywords])];
        document.getElementById('recipeKeywords').value = mergedKeywords.join(', ');

        const existingContent = document.getElementById('recipeContent').value.trim();
        document.getElementById('recipeContent').value = existingContent
            ? `${existingContent}\n\n${parsed.content}`
            : parsed.content;

        renderFormImagePreviews();
        switchFormTab('text-tab');

        document.getElementById('recipeModal').classList.remove('hidden');
        syncBodyModalLock();
        showToast("Recette transcrite via OCR local. Relisez et ajustez si besoin.", "info");

    } catch (err) {
        if (myRequestToken !== ocrRequestToken) return;
        console.error("Erreur OCR local:", err);
        const classified = classifyAppError(err, 'scanner-ocr');
        if (scannerErrBox) {
            renderInlineError(scannerErrBox, classified, {
                onRetry: () => runLocalTesseractOcr(),
                onDismiss: () => scannerErrBox.classList.add('hidden')
            });
        }
        showToast(`${classified.title} : ${classified.message}`, "error");
    } finally {
        isOcrRunning = false;
        progressContainer.classList.add('hidden');
    }
}

/**
 * Fusionne et structure les textes de plusieurs pages scannées
 */
function parseMultiPageRecipeTexts(pageTexts) {
    if (!pageTexts || pageTexts.length === 0) {
        return { title: "Recette Scannée", type: "plat", keywords: ["scan"], content: "" };
    }

    // Analyser la première page pour le titre, type et début des ingrédients
    const firstPageParsed = parseRecipeFromText(pageTexts[0]);

    if (pageTexts.length === 1) {
        return firstPageParsed;
    }

    // S'il y a plusieurs pages, concaténer les suites logiquement
    let fullContent = firstPageParsed.content;

    for (let i = 1; i < pageTexts.length; i++) {
        const pageText = pageTexts[i].trim();
        if (pageText) {
            fullContent += `\n\n--- [ SUITE PAGE ${i + 1} ] ---\n` + pageText;
        }
    }

    const keywords = [...new Set([...firstPageParsed.keywords, `${pageTexts.length} pages`])];

    return {
        title: firstPageParsed.title,
        type: firstPageParsed.type,
        keywords: keywords,
        content: fullContent
    };
}

/**
 * Analyse et structure le texte brut extrait d'une page
 */
function parseRecipeFromText(text) {
    if (!text || !text.trim()) {
        return {
            title: "Recette Scannée",
            type: "plat",
            keywords: ["manuscrit", "scan"],
            content: ""
        };
    }

    const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 0);

    // Détection du Titre (première ligne significative)
    let title = "Recette";
    let startIndex = 0;
    for (let i = 0; i < Math.min(5, lines.length); i++) {
        const line = lines[i];
        if (line.length > 3 && !line.match(/^(ingr[ée]dients|pr[ée]paration|recette|fiche)/i)) {
            title = line;
            startIndex = i + 1;
            break;
        }
    }
    title = title.replace(/^[\*\-\#\.\:\s]+/, '').slice(0, 70);

    const fullLower = text.toLowerCase();
    let type = 'plat';
    if (fullLower.match(/(g[aâ]teau|tarte|mousse|cr[èe]me|chocolat|sucre|dessert|biscuit|flan|cake|fondant|moelleux|pomme|fraise|confiture)/)) {
        type = 'dessert';
    } else if (fullLower.match(/(salade|soupe|velout[ée]|potage|quiche|toast|tartine|entr[ée]e|avocat|verrine)/)) {
        type = 'entree';
    } else if (fullLower.match(/(cocktail|jus|smoothie|th[ée]|tisane|sirop|boisson|punch|mojito)/)) {
        type = 'boisson';
    }

    const keywords = ['scan manuscrit'];
    if (fullLower.includes('chocolat')) keywords.push('chocolat');
    if (fullLower.includes('four')) keywords.push('au four');
    if (fullLower.includes('rapide') || fullLower.includes('facile')) keywords.push('rapide');
    if (fullLower.includes('pomme')) keywords.push('pommes');
    if (fullLower.includes('fromage')) keywords.push('fromage');

    let ingredients = [];
    let instructions = [];
    let isInstructionsMode = false;

    for (let i = startIndex; i < lines.length; i++) {
        const line = lines[i];
        if (line.match(/^(pr[ée]paration|instructions?|[ée]tapes?|m[ée]langer|faire cuire|recette)/i)) {
            isInstructionsMode = true;
            continue;
        }
        if (line.match(/^ingr[ée]dients/i)) {
            isInstructionsMode = false;
            continue;
        }

        if (isInstructionsMode) {
            instructions.push(line);
        } else {
            ingredients.push(line.startsWith('-') || line.startsWith('•') ? line : `- ${line}`);
        }
    }

    let formattedContent = "";
    if (ingredients.length > 0) {
        formattedContent += "INGRÉDIENTS :\n" + ingredients.join('\n') + "\n\n";
    }
    if (instructions.length > 0) {
        formattedContent += "PRÉPARATION :\n" + instructions.join('\n');
    }
    if (!formattedContent) {
        formattedContent = text;
    }

    return { title, type, keywords, content: formattedContent };
}

/* ============================================================ */
/* 5. OPTION 2 : CONSERVER LE SCAN MANUSCRIT (MULTI-PAGES)      */
/* ============================================================ */
async function keepAsHandwrittenScan() {
    if (scannedPages.length === 0) {
        showToast("Aucune page scannée.", "error");
        return;
    }

    // Annule toute analyse IA en cours pour que l'import manuscrit soit instantané
    ocrRequestToken++;
    isOcrRunning = false;
    const quickOcrBtnEl = document.getElementById('quickOcrBtn');
    const chooseOcrBtnEl = document.getElementById('chooseOcrBtn');
    if (quickOcrBtnEl) quickOcrBtnEl.disabled = false;
    if (chooseOcrBtnEl) chooseOcrBtnEl.style.pointerEvents = '';
    document.getElementById('ocrProgressContainer')?.classList.add('hidden');

    if (isSavingScan) return;
    isSavingScan = true;
    const quickScanOnlyBtn = document.getElementById('quickScanOnlyBtn');
    const chooseScanDocBtn = document.getElementById('chooseScanDocBtn');
    if (quickScanOnlyBtn) quickScanOnlyBtn.disabled = true;
    if (chooseScanDocBtn) chooseScanDocBtn.style.pointerEvents = 'none';

    try {
        let newPageBlobs = [];
        for (let page of scannedPages) {
            const processedCanvas = createProcessedCanvasForPage(page);
            const blob = await canvasToBlobPromise(processedCanvas, 'image/jpeg', 0.90);
            releaseCanvasMemory(processedCanvas);
            if (blob) {
                newPageBlobs.push(blob);
            }
        }

        if (newPageBlobs.length === 0) {
            showToast("Impossible de préparer les images du scan (mémoire saturée).", "error");
            return;
        }

        document.getElementById('scannerModal').classList.add('hidden');
        if (!scannerLaunchedFromForm && !editingRecipeId) {
            resetRecipeForm();
        }
        scannerLaunchedFromForm = false;
        pendingImageBlobs.push(...newPageBlobs);

        const totalCount = currentRecipeImages.length + pendingImageBlobs.length;
        const countText = totalCount > 1 ? ` (${totalCount} pages)` : '';

        document.getElementById('modalTitle').textContent = editingRecipeId ? `Modifier la recette${countText}` : `Enregistrer la Recette Manuscrite${countText}`;

        const existingKeywords = document.getElementById('recipeKeywords').value
            .split(',').map(k => k.trim()).filter(Boolean);
        const defaultScanKeywords = ['manuscrit', 'scan'];
        if (totalCount > 1) defaultScanKeywords.push(`${totalCount} pages`);
        const mergedKeywords = [...new Set([...existingKeywords, ...defaultScanKeywords])];
        document.getElementById('recipeKeywords').value = mergedKeywords.join(', ');

        renderFormImagePreviews();
        switchFormTab('image-tab');

        document.getElementById('recipeModal').classList.remove('hidden');
        syncBodyModalLock();
        const titleInput = document.getElementById('recipeTitle');
        if (titleInput && !titleInput.value.trim()) {
            setTimeout(() => titleInput.focus(), 100);
        }
        showToast(`Scan de ${newPageBlobs.length} page(s) prêt ! Entrez un titre puis cliquez sur Enregistrer.`, "success");
    } catch (err) {
        console.error("Erreur préparation scan manuscrit:", err);
        showToast(`Impossible de préparer le scan manuscrit : ${(err && err.message) || 'erreur inconnue'}`, "error");
    } finally {
        isSavingScan = false;
        if (quickScanOnlyBtn) quickScanOnlyBtn.disabled = false;
        if (chooseScanDocBtn) chooseScanDocBtn.style.pointerEvents = '';
    }
}

function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
    });
}

function setFormImageAsCover(globalIdx) {
    const allSlots = [
        ...currentRecipeImages,
        ...pendingImageBlobs.filter(b => b instanceof Blob)
    ];
    if (globalIdx <= 0 || globalIdx >= allSlots.length) return;
    const [chosen] = allSlots.splice(globalIdx, 1);
    allSlots.unshift(chosen);
    currentRecipeImages = allSlots;
    pendingImageBlobs = [];
    selectedUrlCoverImage = typeof chosen === 'string'
        ? chosen
        : (chosen && typeof chosen._sourceUrl === 'string' ? chosen._sourceUrl : null);
    renderFormImagePreviews();
    updateCandidateSelectionUI();
    showToast("Photo définie comme couverture ⭐", "success");
}

function triggerSinglePhotoReplace(source, index) {
    const replaceInput = document.getElementById('replaceSinglePhotoInput');
    if (!replaceInput) return;
    photoReplaceTarget = { source, index };
    replaceInput.value = '';
    replaceInput.click();
}

function syncSelectedCoverAfterImageMutation() {
    const allSlots = [
        ...currentRecipeImages,
        ...pendingImageBlobs.filter(b => b instanceof Blob)
    ];
    if (allSlots.length === 0) {
        selectedUrlCoverImage = null;
    } else {
        const first = allSlots[0];
        selectedUrlCoverImage = typeof first === 'string'
            ? first
            : (first && typeof first._sourceUrl === 'string' ? first._sourceUrl : null);
    }
    updateCandidateSelectionUI();
}

function renderFormImagePreviews() {
    const previewContainer = document.getElementById('imagePreview');
    const tabLabel = document.getElementById('imageTabBtnLabel');
    const analyzeBtn = document.getElementById('formAnalyzeImagesBtn');
    const validPendingCount = pendingImageBlobs.filter(b => b instanceof Blob).length;
    const totalCount = currentRecipeImages.length + validPendingCount;

    if (tabLabel) {
        tabLabel.textContent = totalCount > 0 ? `Photo / Scan (${totalCount})` : 'Photo / Scan';
    }

    if (analyzeBtn) {
        analyzeBtn.classList.toggle('hidden', totalCount === 0);
    }

    if (!previewContainer) return;

    // Libérer les anciens ObjectURLs temporaires
    formPreviewObjectUrls.forEach(u => URL.revokeObjectURL(u));
    formPreviewObjectUrls = [];

    previewContainer.innerHTML = '';

    if (totalCount > 0) {
        const statusBanner = document.createElement('div');
        statusBanner.style.cssText = 'width: 100%; background: rgba(16, 185, 129, 0.14); border: 1px solid rgba(16, 185, 129, 0.35); color: #6ee7b7; padding: 0.6rem 0.9rem; border-radius: 8px; font-size: 0.88rem; font-weight: 500; display: flex; align-items: center; gap: 0.5rem;';
        statusBanner.innerHTML = `<i class="fa-solid fa-circle-check"></i> <span>${totalCount} photo${totalCount > 1 ? 's' : ''} / scan${totalCount > 1 ? 's' : ''} prête${totalCount > 1 ? 's' : ''} à être enregistrée${totalCount > 1 ? 's' : ''}</span>`;
        previewContainer.appendChild(statusBanner);
    }

    const slots = [];
    currentRecipeImages.forEach((item, idx) => {
        slots.push({ source: 'existing', index: idx, value: item });
    });
    pendingImageBlobs.forEach((blob, idx) => {
        if (blob instanceof Blob) {
            slots.push({ source: 'pending', index: idx, value: blob });
        }
    });

    slots.forEach((slot, globalIdx) => {
        let previewUrl = '';
        let isBlobItem = false;

        if (slot.value instanceof Blob) {
            isBlobItem = true;
            const objUrl = URL.createObjectURL(slot.value);
            formPreviewObjectUrls.push(objUrl);
            previewUrl = sanitizeImageUrl(objUrl);
        } else if (typeof slot.value === 'string') {
            previewUrl = sanitizeImageUrl(slot.value);
        }
        if (!previewUrl) return;

        const isCover = globalIdx === 0;
        const pageNum = globalIdx + 1;
        const wrapper = document.createElement('div');
        wrapper.className = `preview-thumb-card${isBlobItem ? ' new-page' : ''}${isCover ? ' is-cover' : ''}`;

        const captionText = isCover
            ? (isBlobItem ? 'Couverture (Prête)' : 'Photo de couverture')
            : (isBlobItem ? `Page ${pageNum} (Prête)` : `Page ${pageNum}`);
        const captionColor = isBlobItem ? '#fda4af' : 'var(--text-muted)';

        wrapper.innerHTML = `
            ${isCover ? '<span class="cover-badge-mini"><i class="fa-solid fa-star"></i> Couverture</span>' : ''}
            <button type="button" class="remove-preview-btn" title="Supprimer cette photo" aria-label="Supprimer cette photo">&times;</button>
            <img src="${previewUrl}" alt="${escapeHtml(captionText)}">
            <small style="color: ${captionColor};">${escapeHtml(captionText)}</small>
            <div class="preview-thumb-actions">
                ${!isCover ? '<button type="button" class="set-cover-btn" title="Définir comme photo de couverture" aria-label="Définir comme photo de couverture">⭐</button>' : ''}
                <button type="button" class="replace-preview-btn" title="Remplacer cette photo par un fichier" aria-label="Remplacer cette photo">🔄</button>
            </div>
        `;

        const setCoverBtn = wrapper.querySelector('.set-cover-btn');
        if (setCoverBtn) {
            setCoverBtn.addEventListener('click', () => {
                setFormImageAsCover(globalIdx);
            });
        }

        const replaceBtn = wrapper.querySelector('.replace-preview-btn');
        if (replaceBtn) {
            replaceBtn.addEventListener('click', () => {
                triggerSinglePhotoReplace(slot.source, slot.index);
            });
        }

        const removeBtn = wrapper.querySelector('.remove-preview-btn');
        if (removeBtn) {
            removeBtn.addEventListener('click', () => {
                if (slot.source === 'existing') {
                    currentRecipeImages.splice(slot.index, 1);
                } else {
                    pendingImageBlobs.splice(slot.index, 1);
                }
                syncSelectedCoverAfterImageMutation();
                renderFormImagePreviews();
            });
        }

        previewContainer.appendChild(wrapper);
    });
}

function setupImportPortionsSelector() {
    const minusBtn = document.getElementById('importPortionMinusBtn');
    const plusBtn = document.getElementById('importPortionPlusBtn');
    const display = document.getElementById('importPortionsDisplay');
    const input = document.getElementById('importPortionsInput');

    if (minusBtn && plusBtn && display && input) {
        const render = (val) => {
            input.value = String(val);
            display.textContent = val > 0 ? `${val} pers.` : "D'origine";
        };

        minusBtn.addEventListener('click', () => {
            const val = parseInt(input.value || '0', 10) || 0;
            if (val > 0) render(val - 1);
        });

        plusBtn.addEventListener('click', () => {
            const val = parseInt(input.value || '0', 10) || 0;
            if (val < 24) render(val + 1);
        });
    }
}

/* ============================================================ */
/* 6. GESTION DU FORMULAIRE ET ENREGISTREMENT                   */
/* ============================================================ */
function setupRecipeForm() {
    const form = document.getElementById('recipeForm');
    const tabBtns = document.querySelectorAll('.form-tabs .tab-btn');
    const recipeImageInput = document.getElementById('recipeImage');
    const recipeUrlInput = document.getElementById('recipeUrl');
    const launchScannerFromFormBtn = document.getElementById('launchScannerFromFormBtn');
    const formScanToTextBtn = document.getElementById('formScanToTextBtn');
    const formAnalyzeImagesBtn = document.getElementById('formAnalyzeImagesBtn');
    const formPasteClipboardBtn = document.getElementById('formPasteClipboardBtn');
    const addNextPageScanBtn = document.getElementById('addNextPageScanBtn');

    tabBtns.forEach(btn => {
        btn.addEventListener('click', () => switchFormTab(btn.dataset.tab));
    });

    if (recipeUrlInput) {
        const cleanUrlField = () => {
            if (recipeUrlInput.value.trim()) {
                recipeUrlInput.value = normalizeRecipeUrl(recipeUrlInput.value);
            }
            syncPickFromUrlPhotosBtn();
        };
        recipeUrlInput.addEventListener('input', () => {
            syncPickFromUrlPhotosBtn();
        });
        recipeUrlInput.addEventListener('blur', cleanUrlField);
        recipeUrlInput.addEventListener('paste', () => {
            setTimeout(cleanUrlField, 50);
        });

        // Entrée dans le champ URL lance l'import
        recipeUrlInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                importRecipeFromWebUrl(recipeUrlInput.value);
            }
        });
    }

    // Contrôles de sélection / recherche / remplacement de photo
    const closeUrlPhotoPickerBtn = document.getElementById('closeUrlPhotoPickerBtn');
    const autoFindPhotoBtn = document.getElementById('autoFindPhotoBtn');
    const runPhotoSearchBtn = document.getElementById('runPhotoSearchBtn');
    const photoSearchQueryInput = document.getElementById('photoSearchQueryInput');
    const pickFromUrlPhotosBtn = document.getElementById('pickFromUrlPhotosBtn');
    const addDirectPhotoUrlBtn = document.getElementById('addDirectPhotoUrlBtn');
    const directPhotoUrlInput = document.getElementById('directPhotoUrlInput');
    const replaceSinglePhotoInput = document.getElementById('replaceSinglePhotoInput');

    if (closeUrlPhotoPickerBtn) {
        closeUrlPhotoPickerBtn.addEventListener('click', () => {
            hideUrlPhotoPickerBanner();
        });
    }

    if (autoFindPhotoBtn) {
        autoFindPhotoBtn.addEventListener('click', () => {
            const titleVal = document.getElementById('recipeTitle')?.value.trim() || '';
            const customVal = photoSearchQueryInput?.value.trim() || '';
            const query = titleVal || customVal;
            const typeVal = document.getElementById('recipeType')?.value || '';
            const keywordsArr = (document.getElementById('recipeKeywords')?.value || '')
                .split(',').map(k => k.trim()).filter(Boolean);
            runOnlinePhotoSearchInForm(query, typeVal, keywordsArr, { autoAttachFirstIfEmpty: true });
        });
    }

    const triggerManualPhotoSearch = () => {
        const customVal = photoSearchQueryInput?.value.trim() || '';
        const titleVal = document.getElementById('recipeTitle')?.value.trim() || '';
        const query = customVal || titleVal;
        const typeVal = document.getElementById('recipeType')?.value || '';
        const keywordsArr = (document.getElementById('recipeKeywords')?.value || '')
            .split(',').map(k => k.trim()).filter(Boolean);
        runOnlinePhotoSearchInForm(query, typeVal, keywordsArr);
    };

    if (runPhotoSearchBtn) {
        runPhotoSearchBtn.addEventListener('click', triggerManualPhotoSearch);
    }

    if (photoSearchQueryInput) {
        photoSearchQueryInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                triggerManualPhotoSearch();
            }
        });
    }

    if (pickFromUrlPhotosBtn) {
        pickFromUrlPhotosBtn.addEventListener('click', () => {
            loadPhotosFromRecipeUrlInForm();
        });
    }

    const handleAddDirectPhotoUrl = async () => {
        if (!directPhotoUrlInput) return;
        const rawVal = directPhotoUrlInput.value.trim();
        if (!rawVal) {
            showToast("Collez d'abord l'adresse directe d'une image (https://...).", "error");
            directPhotoUrlInput.focus();
            return;
        }
        const normalized = /^data:image\//i.test(rawVal) ? rawVal : normalizeRecipeUrl(rawVal);
        const safeUrl = isSafeHttpImageUrl(normalized);
        if (!safeUrl) {
            showToast("Adresse d'image invalide. Utilisez un lien commençant par https://.", "error");
            directPhotoUrlInput.focus();
            return;
        }

        if (addDirectPhotoUrlBtn) addDirectPhotoUrlBtn.disabled = true;
        try {
            await applyCoverPhotoFromUrl(safeUrl, { replaceExistingCover: false, fetchBlob: true, silent: false });
            directPhotoUrlInput.value = '';
        } finally {
            if (addDirectPhotoUrlBtn) addDirectPhotoUrlBtn.disabled = false;
        }
    };

    if (addDirectPhotoUrlBtn) {
        addDirectPhotoUrlBtn.addEventListener('click', handleAddDirectPhotoUrl);
    }

    if (directPhotoUrlInput) {
        directPhotoUrlInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                handleAddDirectPhotoUrl();
            }
        });
    }

    if (replaceSinglePhotoInput) {
        replaceSinglePhotoInput.addEventListener('change', async (e) => {
            const file = e.target.files && e.target.files[0];
            const target = photoReplaceTarget;
            photoReplaceTarget = null;
            replaceSinglePhotoInput.value = '';
            if (!file || !target) return;
            if (file.type && !file.type.startsWith('image/')) {
                showToast("Veuillez sélectionner un fichier image valide.", "error");
                return;
            }
            const compressed = await compressImageBlob(file, 1600, 0.85);
            if (!compressed) {
                showToast("Impossible de préparer cette image.", "error");
                return;
            }
            if (target.source === 'existing' && target.index >= 0 && target.index < currentRecipeImages.length) {
                currentRecipeImages[target.index] = compressed;
            } else if (target.source === 'pending' && target.index >= 0 && target.index < pendingImageBlobs.length) {
                pendingImageBlobs[target.index] = compressed;
            } else {
                pendingImageBlobs.push(compressed);
            }
            syncSelectedCoverAfterImageMutation();
            renderFormImagePreviews();
            showToast("Photo remplacée avec succès !", "success");
        });
    }

    const importFromUrlBtn = document.getElementById('importFromUrlBtn');
    if (importFromUrlBtn && recipeUrlInput) {
        importFromUrlBtn.addEventListener('click', () => {
            importRecipeFromWebUrl(recipeUrlInput.value);
        });
    }

    if (recipeImageInput) {
        recipeImageInput.addEventListener('change', async (e) => {
            const files = e.target.files ? Array.from(e.target.files) : [];
            if (files.length === 0) return;
            const validFiles = files.filter(f => !f.type || f.type.startsWith('image/'));
            if (validFiles.length === 0) {
                showToast("Veuillez sélectionner un fichier image valide.", "error");
                recipeImageInput.value = '';
                return;
            }
            for (const f of validFiles) {
                const compressed = await compressImageBlob(f, 1600, 0.85);
                if (compressed) pendingImageBlobs.push(compressed);
            }
            renderFormImagePreviews();
            recipeImageInput.value = '';

            const titleVal = document.getElementById('recipeTitle')?.value.trim();
            const contentVal = document.getElementById('recipeContent')?.value.trim();
            if (isAutoAiScanEnabled() && !titleVal && !contentVal) {
                await analyzeFormImagesWithAi();
            } else {
                showToast("Photo ajoutée ! Cliquez sur « Analyser les photos avec l'IA » si vous souhaitez retranscrire le texte.", "info");
            }
        });
    }

    if (formAnalyzeImagesBtn) {
        formAnalyzeImagesBtn.addEventListener('click', () => {
            analyzeFormImagesWithAi();
        });
    }

    if (formPasteClipboardBtn) {
        formPasteClipboardBtn.addEventListener('click', async () => {
            const blob = await readImageFromClipboard();
            if (!blob) return;
            const compressed = await compressImageBlob(blob, 1600, 0.85);
            if (!compressed) return;
            pendingImageBlobs.push(compressed);
            renderFormImagePreviews();
            const titleVal = document.getElementById('recipeTitle')?.value.trim();
            const contentVal = document.getElementById('recipeContent')?.value.trim();
            if (isAutoAiScanEnabled() && !titleVal && !contentVal) {
                await analyzeFormImagesWithAi();
            } else {
                showToast("Photo ajoutée ! Cliquez sur « Analyser les photos avec l'IA » si vous souhaitez retranscrire le texte.", "info");
            }
        });
    }

    const openScannerFromForm = () => {
        scannerLaunchedFromForm = true;
        document.getElementById('recipeModal').classList.add('hidden');
        resetScannerStudio();
        updateAiKeyStatusUI();
        document.getElementById('scannerModal').classList.remove('hidden');
        syncBodyModalLock();
    };

    if (launchScannerFromFormBtn) {
        launchScannerFromFormBtn.addEventListener('click', openScannerFromForm);
    }

    if (formScanToTextBtn) {
        formScanToTextBtn.addEventListener('click', openScannerFromForm);
    }

    if (addNextPageScanBtn) {
        addNextPageScanBtn.addEventListener('click', openScannerFromForm);
    }

    form.addEventListener('submit', async (e) => {
        e.preventDefault();

        const titleInput = document.getElementById('recipeTitle');
        const cleanTitle = (titleInput ? titleInput.value : '').trim();
        if (!cleanTitle) {
            showToast("Veuillez saisir un titre pour la recette.", "error");
            if (titleInput) titleInput.focus();
            return;
        }
        if (cleanTitle === '__APP_CONFIG__' || cleanTitle === CARNET_META_ROW_TITLE) {
            showToast("Ce titre est réservé au système. Veuillez choisir un autre titre.", "error");
            if (titleInput) titleInput.focus();
            return;
        }

        if (!supabaseClient) {
            showToast("Sauvegarde impossible, base de données non connectée.", "error");
            return;
        }

        const submitBtn = form.querySelector('.submit-btn');
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Enregistrement en cours...';
        }

        try {
            let finalImages = [];
            const orderedSources = [...currentRecipeImages, ...pendingImageBlobs];

            // Conserver l'ordre exact (couverture en index 0) et téléverser chaque Blob vers Supabase Storage (avec repli Base64 compressé)
            for (let i = 0; i < orderedSources.length; i++) {
                const entry = orderedSources[i];
                if (typeof entry === 'string') {
                    const safeExisting = normalizeSafeImageUrl(entry);
                    if (safeExisting) finalImages.push(safeExisting);
                    continue;
                }
                if (!(entry instanceof Blob)) continue;

                const uploadBlob = await compressImageBlob(entry, 1600, 0.85) || entry;
                const fileName = `recipe_${Date.now()}_p${i + 1}_${Math.random().toString(36).substring(2, 7)}.jpg`;
                let storedUrl = null;

                try {
                    const { error: uploadError } = await supabaseClient.storage
                        .from('recipe-images')
                        .upload(fileName, uploadBlob, {
                            contentType: 'image/jpeg',
                            upsert: true
                        });

                    if (!uploadError) {
                        const { data: publicUrlData } = supabaseClient.storage
                            .from('recipe-images')
                            .getPublicUrl(fileName);
                        if (publicUrlData && publicUrlData.publicUrl) {
                            const headController = new AbortController();
                            const headTimer = setTimeout(() => headController.abort(), 4000);
                            let checkRes = null;
                            try {
                                checkRes = await fetch(publicUrlData.publicUrl, {
                                    method: 'HEAD',
                                    signal: headController.signal
                                });
                            } catch { } finally {
                                clearTimeout(headTimer);
                            }
                            if (checkRes && checkRes.ok) {
                                storedUrl = publicUrlData.publicUrl;
                            } else {
                                console.warn("L'URL publique du bucket n'est pas accessible en lecture, repli Base64 compressé.");
                            }
                        }
                    } else {
                        console.warn("Bucket storage non disponible, utilisation du stockage direct Base64 compressé:", uploadError.message);
                    }
                } catch (storageErr) {
                    console.warn("Repli sur stockage direct Base64 compressé:", storageErr);
                }

                if (!storedUrl) {
                    const compactBlob = await compressImageBlob(uploadBlob, 1200, 0.72) || uploadBlob;
                    storedUrl = await blobToDataUrl(compactBlob);
                }

                finalImages.push(storedUrl);
            }

            // Format de stockage : URL unique string si 1 seule page, ou JSON array si plusieurs pages
            let finalImageUrl = null;
            if (finalImages.length === 1) {
                finalImageUrl = finalImages[0];
            } else if (finalImages.length > 1) {
                finalImageUrl = JSON.stringify(finalImages);
            }

            const keywordsStr = document.getElementById('recipeKeywords').value;
            const keywordsArray = keywordsStr ? keywordsStr.split(',').map(k => k.trim()).filter(k => k) : [];
            const normalizedUrl = normalizeRecipeUrl(document.getElementById('recipeUrl').value);

            const recipeData = {
                title: cleanTitle,
                type: document.getElementById('recipeType').value,
                keywords: keywordsArray,
                content: document.getElementById('recipeContent').value.trim(),
                url: normalizedUrl || null,
                image_url: finalImageUrl
            };

            let saveError = null;
            if (editingRecipeId) {
                const { error } = await supabaseClient
                    .from('recipes')
                    .update(recipeData)
                    .eq('id', editingRecipeId);
                saveError = error;
                if (!error) {
                    showToast("Recette modifiée avec succès !", "success");
                }
            } else {
                const { error } = await supabaseClient
                    .from('recipes')
                    .insert([recipeData]);
                saveError = error;
                if (!error) {
                    showToast("Recette enregistrée avec succès !", "success");
                }
            }

            if (saveError) {
                console.error('Erreur enregistrement Supabase:', saveError);
                const classified = classifyAppError(saveError, 'db');
                showToast(`${classified.title} : ${classified.message}`, "error");
                return;
            }

            closeRecipeModal();
            await loadRecipes();
        } catch (err) {
            console.error('Exception enregistrement:', err);
            const classified = classifyAppError(err, 'db');
            showToast(`${classified.title} : ${classified.message}`, "error");
        } finally {
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.innerHTML = '<i class="fa-solid fa-save"></i> <span>Enregistrer la recette</span>';
            }
        }
    });
}

function switchFormTab(tabId) {
    const tabBtns = document.querySelectorAll('.form-tabs .tab-btn');
    const tabContents = document.querySelectorAll('.tab-content');

    tabBtns.forEach(b => b.classList.toggle('active', b.dataset.tab === tabId));
    tabContents.forEach(c => c.classList.toggle('active', c.id === tabId));
    syncCreateModeChooser(tabId);
}

function resetRecipeForm() {
    editingRecipeId = null;
    currentRecipeImages = [];
    pendingImageBlobs = [];
    formSessionToken++;
    formAiSessionToken++;
    photoSearchRequestToken++;
    coverPhotoApplyToken++;
    urlCandidateImages = [];
    urlCandidateSourceUrl = '';
    selectedUrlCoverImage = null;
    photoReplaceTarget = null;

    document.getElementById('recipeForm').reset();
    document.getElementById('modalTitle').textContent = "Créer une recette";
    const modeChooser = document.getElementById('createModeChooser');
    if (modeChooser) modeChooser.classList.remove('hidden');
    const banner = document.getElementById('aiSuccessBanner');
    if (banner) banner.classList.add('hidden');
    const formProg = document.getElementById('formAiProgress');
    if (formProg) formProg.classList.add('hidden');
    const formErr = document.getElementById('formAiErrorBox');
    if (formErr) {
        formErr.classList.add('hidden');
        formErr.innerHTML = '';
    }
    hideUrlPhotoPickerBanner();
    clearPhotoSearchPanel();
    syncPickFromUrlPhotosBtn();
    setUrlImportStatus('hidden');
    const importPortionsInput = document.getElementById('importPortionsInput');
    const importPortionsDisplay = document.getElementById('importPortionsDisplay');
    if (importPortionsInput) importPortionsInput.value = '0';
    if (importPortionsDisplay) importPortionsDisplay.textContent = "D'origine";
    renderFormImagePreviews();
    switchFormTab('text-tab');
}

/* ============================================================ */
/* 7. CHARGEMENT ET AFFICHAGE DES RECETTES                      */
/* ============================================================ */
function renderRecipeSkeletons(count = 6) {
    return Array.from({ length: count }).map(() => `
        <div class="recipe-card recipe-card-skeleton" aria-hidden="true">
            <div class="skeleton-cover"></div>
            <div class="recipe-card-body">
                <div class="skeleton-line short"></div>
                <div class="skeleton-line title"></div>
                <div class="skeleton-line"></div>
                <div class="skeleton-line medium"></div>
            </div>
        </div>
    `).join('');
}

function extractStoragePathsFromRecipe(recipe) {
    const images = getRecipeImages(recipe);
    const paths = [];
    const marker = '/storage/v1/object/public/recipe-images/';
    for (const url of images) {
        if (typeof url !== 'string') continue;
        const idx = url.indexOf(marker);
        if (idx !== -1) {
            const rel = decodeURIComponent(url.slice(idx + marker.length).split('?')[0]);
            if (rel) paths.push(rel);
        }
    }
    return paths;
}

function pruneStaleFavorites(recipes) {
    if (!Array.isArray(recipes)) return;
    const validIds = new Set(recipes.map(r => String(r.id)));
    let changed = false;
    for (const id of Array.from(favoriteRecipeIds)) {
        if (!validIds.has(id)) {
            favoriteRecipeIds.delete(id);
            changed = true;
        }
    }
    if (changed) {
        saveFavoritesToStorage();
    } else {
        updateFavoritesCountUI();
    }
}

async function loadRecipes() {
    const recipesGrid = document.getElementById('recipesGrid');

    if (!supabaseClient) {
        const cached = loadRecipesFromLocalCache();
        if (cached && cached.length > 0) {
            currentRecipes = cached;
            pruneStaleFavorites(currentRecipes);
            updateCategoryCountsUI();
            renderRecipes();
            showToast("Mode hors-ligne : affichage de votre carnet en cache.", "info");
            return;
        }
        recipesGrid.innerHTML = `<div id="recipesLoadErrorBox" style="grid-column: 1/-1;"></div>`;
        renderInlineError(document.getElementById('recipesLoadErrorBox'), classifyAppError(new Error('supabase missing'), 'db'), {
            onRetry: () => loadRecipes()
        });
        return;
    }

    recipesGrid.innerHTML = renderRecipeSkeletons(6);

    try {
        const { data, error } = await supabaseClient
            .from('recipes')
            .select('*')
            .order('created_at', { ascending: false });

        if (error) throw error;

        hasLegacyCloudKey = (data || []).some(r => r.title === '__APP_CONFIG__');
        updateAiKeyStatusUI();

        const carnetMetaRow = (data || []).find(r => r.title === CARNET_META_ROW_TITLE);
        await syncCarnetMetaFromCloudRow(carnetMetaRow);

        currentRecipes = (data || [])
            .filter(r => r.type !== 'system_config' && r.title !== '__APP_CONFIG__' && r.title !== CARNET_META_ROW_TITLE)
            .map(r => {
                if (r.url) {
                    const cleanUrl = normalizeRecipeUrl(r.url);
                    if (cleanUrl !== r.url) {
                        r.url = cleanUrl;
                        // Réparer automatiquement en arrière-plan le lien malformé dans Supabase
                        supabaseClient.from('recipes').update({ url: cleanUrl }).eq('id', r.id).then(() => { }).catch(() => { });
                    }
                }
                return r;
            });
        saveRecipesToLocalCache(currentRecipes);
        pruneStaleFavorites(currentRecipes);
        pruneStaleCarnetMeta(currentRecipes);
        updateGroceryCountBadge();
        updatePlannerCountBadge();
        updateCategoryCountsUI();
        renderRecipes();
    } catch (error) {
        console.error("Erreur chargement Supabase:", error);
        const cached = loadRecipesFromLocalCache();
        if (cached && cached.length > 0) {
            currentRecipes = cached;
            pruneStaleFavorites(currentRecipes);
            updateCategoryCountsUI();
            renderRecipes();
            showToast("Connexion cloud indisponible : affichage du carnet en cache local.", "info");
            return;
        }
        recipesGrid.innerHTML = `<div id="recipesLoadErrorBox" style="grid-column: 1/-1;"></div>`;
        renderInlineError(document.getElementById('recipesLoadErrorBox'), classifyAppError(error, 'db'), {
            onRetry: () => loadRecipes()
        });
    }
}

function getFilteredRecipesList() {
    const searchInput = document.getElementById('searchInput');
    const typeFilter = document.getElementById('typeFilter');
    const searchTerm = normalizeSuggestionToken(searchInput ? searchInput.value : '');
    const filterType = typeFilter ? typeFilter.value : 'all';

    return currentRecipes.filter(recipe => {
        const normTitle = normalizeSuggestionToken(recipe.title || '');
        const normContent = recipe.content ? normalizeSuggestionToken(recipe.content) : '';
        const matchesSearch = !searchTerm ||
            normTitle.includes(searchTerm) ||
            (Array.isArray(recipe.keywords) && recipe.keywords.some(k => normalizeSuggestionToken(k).includes(searchTerm))) ||
            normContent.includes(searchTerm);

        const matchesType = filterType === 'all' || recipe.type === filterType;

        const isScan = (Array.isArray(recipe.keywords) && recipe.keywords.some(k => {
            const lk = String(k || '').toLowerCase();
            return lk.includes('scan') || lk.includes('manuscrit');
        })) || (!recipe.content && recipe.image_url);

        const matchesScanFilter = !scanFilterOnly || isScan;
        const matchesFavFilter = !favFilterOnly || favoriteRecipeIds.has(String(recipe.id));
        let matchesCollection = true;
        if (activeCollectionId) {
            const allowedIds = getCollectionRecipeIdsSet(activeCollectionId);
            matchesCollection = allowedIds.has(String(recipe.id));
        }

        return matchesSearch && matchesType && matchesScanFilter && matchesFavFilter && matchesCollection;
    });
}

function formatDurationMinutes(totalMinutes) {
    const mins = Math.round(Number(totalMinutes));
    if (!Number.isFinite(mins) || mins <= 0) return '';
    if (mins < 60) return `${mins} min`;
    const h = Math.floor(mins / 60);
    const rem = mins % 60;
    return rem > 0 ? `${h} h ${String(rem).padStart(2, '0')}` : `${h} h`;
}

function matchDurationMinutesInText(text, maxMinutes = 600) {
    if (!text || typeof text !== 'string') return null;
    const durationRe = /(?:(\d{1,2})\s*(?:heures?|heure|h)\s*(\d{1,2})\s*(?:min(?:utes?)?|mn)?(?![a-zà-ÿ0-9]))|(?:(\d{1,3})\s*(?:min(?:utes?)?|mn|heures?|heure|h)?\s*(?:à|-|–)\s*(\d{1,3})\s*(min(?:utes?)?|mn|heures?|heure|h)(?![a-zà-ÿ0-9]))|(?:(\d{1,2})\s*(?:heures?|heure|h)(?![a-zà-ÿ0-9]))|(?:(\d{1,3})\s*(?:min(?:utes?)?|mn)(?![a-zà-ÿ0-9]))/gi;
    let match;
    while ((match = durationRe.exec(text)) !== null) {
        const idx = match.index;
        if (idx > 0 && /[a-zà-ÿ0-9]/i.test(text[idx - 1])) continue;
        let minutes = null;
        if (match[1] !== undefined && match[2] !== undefined) {
            const h = parseInt(match[1], 10);
            const m = parseInt(match[2], 10);
            if (m < 60) minutes = h * 60 + m;
        } else if (match[3] !== undefined && match[4] !== undefined && match[5] !== undefined) {
            const upper = parseInt(match[4], 10);
            const unit = match[5].toLowerCase();
            minutes = unit.startsWith('h') ? upper * 60 : upper;
        } else if (match[6] !== undefined) {
            minutes = parseInt(match[6], 10) * 60;
        } else if (match[7] !== undefined) {
            minutes = parseInt(match[7], 10);
        }
        if (minutes !== null && minutes >= 1 && minutes <= maxMinutes) {
            return minutes;
        }
    }
    return null;
}

function detectStepDurationMinutes(stepText) {
    return matchDurationMinutesInText(stepText, 480);
}

/**
 * Extrait uniquement les méta-infos réellement présentes dans la recette (ZÉRO invention)
 */
function extractRecipeCardMeta(recipe) {
    if (!recipe) {
        return { duration: null, durationMinutes: null, servings: null, ingredientCount: null, domain: null, temperature: null, noOven: false };
    }

    const rawContent = typeof recipe.content === 'string' ? recipe.content : '';
    const isPlaceholderScanText = /^Recette conservée au format scan manuscrit/i.test(rawContent.trim());
    const effectiveContent = isPlaceholderScanText ? '' : rawContent;

    // 1. Durée explicite (priorité près de total / préparation / cuisson / temps, sinon 1re durée <= 600 min)
    let durationMins = null;
    if (effectiveContent) {
        const lines = effectiveContent.split('\n');
        const totalLine = lines.find(l => /\b(?:temps\s+total|total)\b/i.test(l));
        if (totalLine) {
            durationMins = matchDurationMinutesInText(totalLine, 600);
        }
        if (durationMins === null) {
            const labeledLine = lines.find(l => /\b(?:pr[ée]paration|cuisson|temps)\b/i.test(l) && matchDurationMinutesInText(l, 600) !== null);
            if (labeledLine) {
                durationMins = matchDurationMinutesInText(labeledLine, 600);
            }
        }
        if (durationMins === null) {
            durationMins = matchDurationMinutesInText(effectiveContent, 600);
        }
    }
    const duration = durationMins !== null ? formatDurationMinutes(durationMins) : null;

    // 2. Portions explicites d'origine (en-tête / zone ingrédients uniquement, ne jamais inventer 4)
    const explicitServings = detectExplicitServings(effectiveContent);
    const servings = explicitServings !== null ? `${explicitServings} pers.` : null;

    // 3. Nombre d'ingrédients non vides
    const parsed = parseRecipeContent(effectiveContent);
    const ingredientCount = parsed.ingredients.length > 0 ? parsed.ingredients.length : null;

    // 4. Domaine source si URL http/https valide
    let domain = null;
    if (recipe.url && typeof recipe.url === 'string') {
        const cleanUrl = normalizeRecipeUrl(recipe.url);
        if (/^https?:\/\//i.test(cleanUrl)) {
            try {
                const parsedUrl = new URL(cleanUrl);
                if (parsedUrl.hostname && parsedUrl.hostname.includes('.')) {
                    domain = parsedUrl.hostname.replace(/^www\./i, '').toLowerCase();
                }
            } catch { }
        }
    }

    // 5. Température de four explicite ou mention « sans four / sans cuisson »
    let temperature = null;
    let noOven = false;
    if (effectiveContent) {
        const tempMatch = effectiveContent.match(/(\d{2,3})\s*°\s*C\b/i);
        if (tempMatch) {
            const tVal = parseInt(tempMatch[1], 10);
            if (tVal >= 60 && tVal <= 280) {
                temperature = `${tVal}°C`;
            }
        }
        if (!temperature) {
            const thMatch = effectiveContent.match(/\bth\.?\s*([1-9])\b/i);
            if (thMatch) {
                temperature = `Th.${thMatch[1]}`;
            }
        }
        if (!temperature && /\b(sans\s+cuisson|sans\s+four)\b/i.test(effectiveContent)) {
            noOven = true;
        }
    }

    return { duration, durationMinutes: durationMins, servings, ingredientCount, domain, temperature, noOven };
}

function closeAllCardActionMenus() {
    document.querySelectorAll('.card-action-menu:not(.hidden)').forEach(menu => {
        menu.classList.add('hidden');
    });
    document.querySelectorAll('.recipe-card.menu-open').forEach(card => {
        card.classList.remove('menu-open');
    });
    document.querySelectorAll('.card-menu-btn[aria-expanded="true"]').forEach(btn => {
        btn.setAttribute('aria-expanded', 'false');
    });
}

function applyViewMode(mode, persist = true) {
    const safeMode = ['magazine', 'gallery', 'index'].includes(mode) ? mode : 'magazine';
    currentViewMode = safeMode;
    if (persist) {
        try {
            localStorage.setItem(VIEW_MODE_KEY, safeMode);
        } catch { }
    }

    const recipesGrid = document.getElementById('recipesGrid');
    if (recipesGrid) {
        recipesGrid.classList.remove('view-magazine', 'view-gallery', 'view-index');
        recipesGrid.classList.add(`view-${safeMode}`);
    }

    const modeButtons = [
        { id: 'viewModeMagazineBtn', mode: 'magazine' },
        { id: 'viewModeGalleryBtn', mode: 'gallery' },
        { id: 'viewModeIndexBtn', mode: 'index' }
    ];
    modeButtons.forEach(({ id, mode: btnMode }) => {
        const btn = document.getElementById(id);
        if (!btn) return;
        const isActive = btnMode === safeMode;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });
}

function setupViewAndSortControls() {
    let savedView = 'magazine';
    let savedSort = 'recent';
    const validSorts = ['recent', 'alpha', 'fav', 'rating', 'cooked'];
    try {
        const storedView = localStorage.getItem(VIEW_MODE_KEY);
        if (['magazine', 'gallery', 'index'].includes(storedView)) savedView = storedView;
        const storedSort = localStorage.getItem(SORT_MODE_KEY);
        if (validSorts.includes(storedSort)) savedSort = storedSort;
    } catch { }

    currentSortMode = savedSort;
    applyViewMode(savedView, false);

    const viewBindings = [
        { id: 'viewModeMagazineBtn', mode: 'magazine' },
        { id: 'viewModeGalleryBtn', mode: 'gallery' },
        { id: 'viewModeIndexBtn', mode: 'index' }
    ];
    viewBindings.forEach(({ id, mode }) => {
        const btn = document.getElementById(id);
        if (btn && !btn.dataset.bound) {
            btn.dataset.bound = '1';
            btn.addEventListener('click', () => {
                closeAllCardActionMenus();
                applyViewMode(mode, true);
            });
        }
    });

    const sortSelect = document.getElementById('recipeSortSelect');
    if (sortSelect) {
        sortSelect.value = currentSortMode;
        if (!sortSelect.dataset.bound) {
            sortSelect.dataset.bound = '1';
            sortSelect.addEventListener('change', () => {
                const val = sortSelect.value;
                currentSortMode = validSorts.includes(val) ? val : 'recent';
                try {
                    localStorage.setItem(SORT_MODE_KEY, currentSortMode);
                } catch { }
                renderRecipes();
            });
        }
    }

    if (!cardMenuGlobalListenersBound) {
        cardMenuGlobalListenersBound = true;
        document.addEventListener('click', (e) => {
            if (!e.target.closest('.card-menu-wrap')) {
                closeAllCardActionMenus();
            }
        });
    }
}

function renderRecipes() {
    const recipesGrid = document.getElementById('recipesGrid');
    const searchInput = document.getElementById('searchInput');
    const countBadge = document.getElementById('recipesCount');
    const clearSearchBtn = document.getElementById('clearSearchBtn');

    updateCategoryCountsUI();
    renderCollectionsShelf();
    renderFeaturedSpotlight();
    applyViewMode(currentViewMode, false);

    const searchTerm = (searchInput ? searchInput.value : '').toLowerCase().trim();
    const compactSearchInput = document.getElementById('compactSearchInput');
    if (compactSearchInput && searchInput && compactSearchInput.value !== searchInput.value) {
        compactSearchInput.value = searchInput.value;
    }

    if (searchTerm) {
        clearSearchBtn.classList.remove('hidden');
    } else {
        clearSearchBtn.classList.add('hidden');
    }

    const filtered = getFilteredRecipesList();

    // Tri des recettes selon le mode sélectionné
    const sorted = [...filtered];
    if (currentSortMode === 'alpha') {
        sorted.sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'fr', { sensitivity: 'base' }));
    } else if (currentSortMode === 'fav') {
        sorted.sort((a, b) => {
            const favA = favoriteRecipeIds.has(String(a.id)) ? 1 : 0;
            const favB = favoriteRecipeIds.has(String(b.id)) ? 1 : 0;
            if (favB !== favA) return favB - favA;
            return (Date.parse(b.created_at || '') || 0) - (Date.parse(a.created_at || '') || 0);
        });
    } else if (currentSortMode === 'rating') {
        sorted.sort((a, b) => {
            const rateA = getRecipeNoteEntry(a.id).rating || 0;
            const rateB = getRecipeNoteEntry(b.id).rating || 0;
            if (rateB !== rateA) return rateB - rateA;
            return (Date.parse(b.created_at || '') || 0) - (Date.parse(a.created_at || '') || 0);
        });
    } else if (currentSortMode === 'cooked') {
        sorted.sort((a, b) => {
            const cA = getRecipeNoteEntry(a.id).cookedCount || 0;
            const cB = getRecipeNoteEntry(b.id).cookedCount || 0;
            if (cB !== cA) return cB - cA;
            return (Date.parse(b.created_at || '') || 0) - (Date.parse(a.created_at || '') || 0);
        });
    } else {
        sorted.sort((a, b) => (Date.parse(b.created_at || '') || 0) - (Date.parse(a.created_at || '') || 0));
    }

    countBadge.innerHTML = `<i class="fa-solid fa-book"></i> <strong>${sorted.length}</strong> recette${sorted.length > 1 ? 's' : ''}`;

    recipesGrid.innerHTML = '';

    if (sorted.length === 0) {
        const hasAnyFilter = Boolean(searchTerm || favFilterOnly || scanFilterOnly || activeCollectionId || (document.getElementById('typeFilter')?.value || 'all') !== 'all');
        recipesGrid.innerHTML = `
            <div class="empty-recipes-state">
                <i class="fa-solid fa-book-open"></i>
                <p>Aucune recette ne correspond à votre recherche.</p>
                <small>Essayez un autre mot-clé ou ajoutez une nouvelle recette !</small>
                ${hasAnyFilter ? `<button type="button" id="resetAllFiltersEmptyBtn" class="btn ghost-btn mini-btn" style="margin-top: 0.9rem;"><i class="fa-solid fa-rotate-left"></i> Réinitialiser les filtres</button>` : ''}
            </div>`;
        const resetBtn = document.getElementById('resetAllFiltersEmptyBtn');
        if (resetBtn) {
            resetBtn.addEventListener('click', () => {
                if (searchInput) searchInput.value = '';
                if (compactSearchInput) compactSearchInput.value = '';
                favFilterOnly = false;
                scanFilterOnly = false;
                activeCollectionId = null;
                document.getElementById('filterFavOnlyBtn')?.classList.remove('active');
                document.getElementById('filterScanOnlyBtn')?.classList.remove('active');
                setActiveMobileNav('mobHomeBtn');
                setActiveCategoryFilter('all');
            });
        }
        return;
    }

    const typeLabels = {
        'entree': '🥗 Entrée',
        'plat': '🍲 Plat',
        'dessert': '🍰 Dessert',
        'boisson': '🍹 Boisson'
    };

    const typeIcons = {
        'entree': 'fa-leaf',
        'plat': 'fa-utensils',
        'dessert': 'fa-cake-candles',
        'boisson': 'fa-martini-glass-citrus'
    };

    const poppedId = lastPoppedFavId;
    lastPoppedFavId = null;

    sorted.forEach(recipe => {
        const card = document.createElement('div');
        const safeType = ['entree', 'plat', 'dessert', 'boisson'].includes(recipe.type) ? recipe.type : 'plat';
        const safeTitle = escapeHtml(recipe.title);
        const highlightedTitle = highlightSearchTerm(recipe.title, searchTerm);
        const images = getRecipeImages(recipe);
        const pageCount = images.length;
        const isScan = (recipe.keywords && recipe.keywords.some(k => k.toLowerCase().includes('scan') || k.toLowerCase().includes('manuscrit'))) ||
            (!recipe.content && pageCount > 0);

        card.className = isScan ? 'recipe-card is-manuscript' : 'recipe-card';

        // Bandeau méta-infos fiables (uniquement si au moins 1 info détectée)
        const meta = extractRecipeCardMeta(recipe);
        const noteEntry = getRecipeNoteEntry(recipe.id);
        const recipeCols = getRecipeCollections(recipe.id);

        // Pastilles auto sur la couverture (max 2 : durée & temp°C / Sans four)
        const coverBadges = [];
        if (meta.duration) {
            coverBadges.push(`<span class="cover-auto-pill">${escapeHtml(meta.durationMinutes && meta.durationMinutes <= 25 ? '⚡ ' : '⏱ ')}${escapeHtml(meta.duration)}</span>`);
        }
        if (meta.temperature) {
            coverBadges.push(`<span class="cover-auto-pill cover-auto-temp">🔥 ${escapeHtml(meta.temperature)}</span>`);
        } else if (meta.noOven) {
            coverBadges.push(`<span class="cover-auto-pill cover-auto-no-oven">Sans four</span>`);
        }
        const hasCornerStamp = isScan || pageCount > 1;
        const coverAutoBadgesHTML = coverBadges.length > 0
            ? `<div class="cover-auto-badges ${hasCornerStamp ? 'has-corner-stamp' : ''}">${coverBadges.slice(0, 2).join('')}</div>`
            : '';

        let coverHTML = '';
        const safeCoverUrl = pageCount > 0 ? sanitizeImageUrl(images[0]) : '';
        if (safeCoverUrl) {
            coverHTML = `
                <div class="recipe-card-cover recipe-cover-wrap recipe-media-preview" title="Cliquer pour voir la recette">
                    <img src="${safeCoverUrl}" class="recipe-image-thumb" alt="${safeTitle}" loading="lazy">
                    <div class="cover-bottom-fade"></div>
                    ${coverAutoBadgesHTML}
                    ${isScan ? '<span class="manuscript-corner-stamp"><i class="fa-solid fa-feather-pointed"></i> Carnet</span>' : ''}
                    ${pageCount > 1 ? `<span class="pages-count-badge"><i class="fa-solid fa-copy"></i> ${pageCount} pages</span>` : ''}
                    <div class="media-hover-overlay">
                        <i class="fa-solid fa-magnifying-glass-plus"></i>
                    </div>
                </div>`;
        } else {
            const catIcon = isScan ? 'fa-signature' : (typeIcons[safeType] || 'fa-utensils');
            coverHTML = `
                <div class="recipe-card-cover recipe-cover-wrap recipe-cover-placeholder cat-${safeType} recipe-media-preview" title="Cliquer pour voir la recette">
                    <i class="fa-solid ${catIcon}"></i>
                    ${coverAutoBadgesHTML}
                    ${isScan ? '<span class="manuscript-corner-stamp"><i class="fa-solid fa-feather-pointed"></i> Carnet</span>' : ''}
                </div>`;
        }

        const metaChips = [];
        if (noteEntry.rating > 0) {
            metaChips.push(`<span class="meta-chip meta-chip-rating" title="Note familiale">★ ${noteEntry.rating}/5</span>`);
        }
        if (noteEntry.cookedCount > 0) {
            metaChips.push(`<span class="meta-chip meta-chip-cooked" title="Nombre de fois cuisinée">🍳 Fait ${noteEntry.cookedCount}×</span>`);
        }
        if (meta.duration) {
            metaChips.push(`<span class="meta-chip" title="Durée"><i class="fa-regular fa-clock"></i> ${escapeHtml(meta.duration)}</span>`);
        }
        if (meta.servings) {
            metaChips.push(`<span class="meta-chip" title="Portions d'origine"><i class="fa-solid fa-users"></i> ${escapeHtml(meta.servings)}</span>`);
        }
        if (meta.ingredientCount) {
            metaChips.push(`<span class="meta-chip" title="Nombre d'ingrédients"><i class="fa-solid fa-basket-shopping"></i> ${escapeHtml(String(meta.ingredientCount))} ingr.</span>`);
        }
        if (noteEntry.note && noteEntry.note.trim()) {
            metaChips.push(`<span class="meta-chip meta-chip-note" title="Contient une astuce personnelle">📝 Astuce</span>`);
        }
        if (recipeCols.length > 0) {
            metaChips.push(`<span class="meta-chip meta-chip-collection" title="Carnet : ${escapeHtml(recipeCols[0].name)}">${escapeHtml(recipeCols[0].emoji)} ${escapeHtml(recipeCols[0].name)}</span>`);
        }
        if (meta.domain) {
            metaChips.push(`<span class="meta-chip meta-chip-domain" title="Source web"><i class="fa-solid fa-globe"></i> ${escapeHtml(meta.domain)}</span>`);
        }
        const metaStripHTML = metaChips.length > 0 ? `<div class="recipe-meta-strip">${metaChips.join('')}</div>` : '';

        let keywordsHTML = '';
        if (recipe.keywords && recipe.keywords.length > 0) {
            keywordsHTML = recipe.keywords.slice(0, 4).map(k => `<span class="keyword-tag">${escapeHtml(k)}</span>`).join('');
        }

        const scanBadgeLabel = pageCount > 1 ? `Manuscrit (${pageCount} p.)` : 'Manuscrit / Scan';
        const isFav = favoriteRecipeIds.has(String(recipe.id));
        const shouldPop = poppedId && poppedId === String(recipe.id) && isFav;
        const previewRaw = recipe.content
            ? recipe.content.replace(/INGR[ÉE]DIENTS[^:\n]*:\s*/i, '')
            : (recipe.url ? '🔗 Recette importée depuis le web' : `📜 Recette manuscrite (${pageCount} page${pageCount > 1 ? 's' : ''})`);

        const normalizedUrl = recipe.url ? normalizeRecipeUrl(recipe.url) : '';
        const safeExternalUrl = /^https?:\/\/[^/\s]+/i.test(normalizedUrl) ? normalizedUrl : '';
        const safeIdAttr = escapeHtml(recipe.id);

        card.innerHTML = `
            <button type="button" class="fav-btn-card card-fav-btn ${isFav ? 'active' : ''} ${shouldPop ? 'heart-pop' : ''}" title="${isFav ? 'Retirer des favoris' : 'Ajouter aux favoris'}" aria-label="${isFav ? 'Retirer des favoris' : 'Ajouter aux favoris'}">
                <i class="${isFav ? 'fa-solid' : 'fa-regular'} fa-heart"></i>
            </button>

            ${coverHTML}

            <div class="recipe-card-body">
                <div class="card-badges">
                    <span class="recipe-type type-${safeType}">${typeLabels[safeType] || safeType}</span>
                    ${isScan ? `<span class="recipe-scan-tag"><i class="fa-solid fa-signature"></i> ${scanBadgeLabel}</span>` : ''}
                </div>

                <h3 class="recipe-title" title="Voir la recette">${highlightedTitle}</h3>

                ${metaStripHTML}

                ${keywordsHTML ? `<div class="recipe-keywords">${keywordsHTML}</div>` : ''}

                <p class="recipe-preview" title="Voir la recette">${escapeHtml(previewRaw)}</p>

                <div class="recipe-card-footer-clean">
                    <span class="card-open-hint"><i class="fa-solid fa-book-open"></i> Ouvrir</span>
                    <div class="card-menu-wrap">
                        <button type="button" class="card-menu-btn" data-menu-id="${safeIdAttr}" aria-haspopup="menu" aria-expanded="false" title="Plus d'actions" aria-label="Plus d'actions pour ${safeTitle}">
                            <i class="fa-solid fa-ellipsis"></i>
                        </button>
                        <div class="card-action-menu hidden" role="menu">
                            <button type="button" class="card-action-item" data-action="view" role="menuitem">
                                <i class="fa-solid fa-eye"></i> Voir la recette
                            </button>
                            <button type="button" class="card-action-item" data-action="cook" role="menuitem">
                                <i class="fa-solid fa-fire-burner"></i> Mode cuisine
                            </button>
                            <button type="button" class="card-action-item" data-action="planner" role="menuitem">
                                <i class="fa-solid fa-calendar-plus"></i> Ajouter au semainier
                            </button>
                            <button type="button" class="card-action-item" data-action="collections" role="menuitem">
                                <i class="fa-solid fa-folder-plus"></i> Ranger dans un carnet
                            </button>
                            <button type="button" class="card-action-item" data-action="edit" role="menuitem">
                                <i class="fa-solid fa-pen"></i> Modifier
                            </button>
                            ${safeExternalUrl ? `<a href="${escapeHtml(safeExternalUrl)}" target="_blank" rel="noopener noreferrer" class="card-action-item" role="menuitem"><i class="fa-solid fa-arrow-up-right-from-square"></i> Lien d'origine</a>` : ''}
                            <button type="button" class="card-action-item danger" data-action="delete" role="menuitem">
                                <i class="fa-solid fa-trash"></i> Supprimer
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        `;

        // Clic sur toute la carte ouvre la fiche (en ignorant favoris, menu, boutons et liens)
        card.addEventListener('click', (e) => {
            if (e.target.closest('.fav-btn-card, .card-fav-btn, .card-menu-wrap, .card-action-menu, button, a')) {
                return;
            }
            openViewModal(recipe);
        });

        const favBtnCard = card.querySelector('.fav-btn-card');
        if (favBtnCard) {
            favBtnCard.addEventListener('click', (e) => {
                e.stopPropagation();
                toggleFavoriteRecipe(recipe.id);
            });
        }

        const menuBtn = card.querySelector('.card-menu-btn');
        const actionMenu = card.querySelector('.card-action-menu');
        if (menuBtn && actionMenu) {
            menuBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                const wasOpen = !actionMenu.classList.contains('hidden');
                closeAllCardActionMenus();
                if (!wasOpen) {
                    actionMenu.classList.remove('hidden');
                    card.classList.add('menu-open');
                    menuBtn.setAttribute('aria-expanded', 'true');
                }
            });

            actionMenu.addEventListener('click', async (e) => {
                const actionEl = e.target.closest('.card-action-item');
                if (!actionEl) return;
                if (actionEl.tagName === 'A') {
                    closeAllCardActionMenus();
                    return;
                }
                e.stopPropagation();
                const action = actionEl.dataset.action;
                closeAllCardActionMenus();

                if (action === 'view') {
                    openViewModal(recipe);
                } else if (action === 'cook') {
                    startCookMode(recipe);
                } else if (action === 'planner') {
                    openPlannerForRecipe(recipe);
                } else if (action === 'collections') {
                    openAssignCollectionModal(recipe);
                } else if (action === 'edit') {
                    openEditModal(recipe);
                } else if (action === 'delete') {
                    await deleteRecipeWithConfirm(recipe, menuBtn);
                }
            });
        }

        recipesGrid.appendChild(card);
    });
}

async function deleteRecipeWithConfirm(recipe, triggerBtn = null) {
    if (!supabaseClient) {
        showToast("Suppression impossible, base de données non connectée.", "error");
        return;
    }
    if (!confirm(`Supprimer définitivement la recette « ${recipe.title || 'Sans titre'} » ?`)) {
        return;
    }

    const originalHtml = triggerBtn ? triggerBtn.innerHTML : '';
    if (triggerBtn) {
        triggerBtn.disabled = true;
        triggerBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
    }

    try {
        const { error } = await supabaseClient
            .from('recipes')
            .delete()
            .eq('id', recipe.id);

        if (error) throw error;

        // Nettoyage best-effort des fichiers dans Supabase Storage
        const storagePaths = extractStoragePathsFromRecipe(recipe);
        if (storagePaths.length > 0) {
            supabaseClient.storage.from('recipe-images').remove(storagePaths).catch(() => { });
        }

        // Retirer des favoris locaux
        if (favoriteRecipeIds.delete(String(recipe.id))) {
            saveFavoritesToStorage();
        }

        // Retirer des carnets et notes familiales
        removeRecipeFromCarnetMeta(recipe.id);

        showToast("Recette supprimée avec succès.", "info");
        await loadRecipes();
    } catch (err) {
        console.error("Erreur suppression:", err);
        const classified = classifyAppError(err, 'db');
        showToast(`${classified.title} : ${classified.message}`, "error");
        if (triggerBtn) {
            triggerBtn.disabled = false;
            triggerBtn.innerHTML = originalHtml;
        }
    }
}

/* ============================================================ */
/* 8. VISUALISATION COMPLÈTE, PARTAGE & LIGHTBOX PHOTO HD       */
/* ============================================================ */
function copyTextWithFallback(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        return navigator.clipboard.writeText(text).catch(() => copyTextExecCommand(text));
    }
    return copyTextExecCommand(text);
}

function copyTextExecCommand(text) {
    return new Promise((resolve, reject) => {
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            ta.style.pointerEvents = 'none';
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            document.body.removeChild(ta);
            if (ok) resolve();
            else reject(new Error('execCommand copy failed'));
        } catch (err) {
            reject(err);
        }
    });
}

async function shareRecipe(recipe) {
    if (!recipe) return;

    const isPlaceholderScanText = recipe.content && /^Recette conservée au format scan manuscrit/i.test(recipe.content.trim());
    const effectiveContent = isPlaceholderScanText ? '' : (recipe.content || '');
    const parsed = parseRecipeContentIntoStructured(effectiveContent);

    const isCurrentViewing = Boolean(currentViewingRecipe && String(currentViewingRecipe.id) === String(recipe.id));
    const basePortions = isCurrentViewing ? (activeRecipeBasePortions || parsed.basePortions || 4) : (parsed.basePortions || 4);
    const displayPortions = isCurrentViewing ? (currentRecipePortions || basePortions) : basePortions;
    const hasPortionMention = parsed.ingredients.length > 0 && (
        parsed.explicitServings !== null ||
        (isCurrentViewing && (currentViewingHasExplicitServings || displayPortions !== basePortions))
    );

    const lines = [`📖 ${recipe.title || 'Recette'}`];

    if (parsed.ingredients.length > 0) {
        const portionHeader = hasPortionMention
            ? `INGRÉDIENTS (pour ${displayPortions} personne${displayPortions > 1 ? 's' : ''}) :`
            : 'INGRÉDIENTS :';
        lines.push('', portionHeader);
        parsed.ingredients.forEach(ing => {
            const scaled = scaleIngredientAmount(ing, displayPortions, basePortions);
            lines.push(`- ${scaled}`);
        });
    }

    if (parsed.instructions.length > 0) {
        lines.push('', 'PRÉPARATION :');
        parsed.instructions.forEach((step, idx) => {
            lines.push(`${idx + 1}. ${step}`);
        });
    } else if (effectiveContent.trim() && parsed.ingredients.length === 0) {
        lines.push('', effectiveContent.trim());
    }

    if (recipe.url) {
        const normalizedUrl = normalizeRecipeUrl(recipe.url);
        if (/^https?:\/\/[^/\s]+/i.test(normalizedUrl)) {
            lines.push('', `🔗 Lien d'origine : ${normalizedUrl}`);
        }
    }

    const shareText = lines.join('\n').trim();

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        try {
            await navigator.share({
                title: recipe.title || "Recette d'Anne",
                text: shareText
            });
            return;
        } catch (err) {
            if (err && err.name === 'AbortError') return;
        }
    }

    try {
        await copyTextWithFallback(shareText);
        showToast('Recette copiée dans le presse-papiers !', 'success');
    } catch {
        showToast('Impossible de copier la recette automatiquement.', 'error');
    }
}

function renderPhotoLightbox() {
    const imgEl = document.getElementById('lightboxImg');
    const captionEl = document.getElementById('lightboxCaption');
    const prevBtn = document.getElementById('lightboxPrevBtn');
    const nextBtn = document.getElementById('lightboxNextBtn');
    if (!imgEl || lightboxImages.length === 0) return;

    const total = lightboxImages.length;
    lightboxIndex = ((lightboxIndex % total) + total) % total;
    const currentUrl = lightboxImages[lightboxIndex];

    imgEl.src = currentUrl;
    imgEl.alt = lightboxCaption || `Photo ${lightboxIndex + 1}`;

    if (captionEl) {
        const pageSuffix = total > 1 ? `(${lightboxIndex + 1} / ${total})` : '';
        const text = [lightboxCaption, pageSuffix].filter(Boolean).join(' ');
        captionEl.textContent = text;
        captionEl.classList.toggle('hidden', !text);
    }

    const hasMultiple = total > 1;
    if (prevBtn) prevBtn.classList.toggle('hidden', !hasMultiple);
    if (nextBtn) nextBtn.classList.toggle('hidden', !hasMultiple);
}

function openPhotoLightbox(images, startIndex = 0, caption = '') {
    const modal = document.getElementById('photoLightboxModal');
    if (!modal) return;

    const list = (Array.isArray(images) ? images : [images])
        .map(u => normalizeSafeImageUrl(u))
        .filter(Boolean);
    if (list.length === 0) return;

    lightboxImages = list;
    lightboxIndex = Number.isFinite(startIndex) ? Math.max(0, Math.min(list.length - 1, startIndex)) : 0;
    lightboxCaption = String(caption || '').trim();

    renderPhotoLightbox();
    modal.classList.remove('hidden');
    syncBodyModalLock();
}

function closePhotoLightbox() {
    const modal = document.getElementById('photoLightboxModal');
    if (!modal) return;
    modal.classList.add('hidden');
    syncBodyModalLock();
}

function setupPhotoLightbox() {
    const modal = document.getElementById('photoLightboxModal');
    const closeBtn = document.getElementById('lightboxCloseBtn');
    const prevBtn = document.getElementById('lightboxPrevBtn');
    const nextBtn = document.getElementById('lightboxNextBtn');

    if (closeBtn) {
        closeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            closePhotoLightbox();
        });
    }

    if (prevBtn) {
        prevBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (lightboxImages.length > 1) {
                lightboxIndex--;
                renderPhotoLightbox();
            }
        });
    }

    if (nextBtn) {
        nextBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (lightboxImages.length > 1) {
                lightboxIndex++;
                renderPhotoLightbox();
            }
        });
    }

    if (modal) {
        modal.addEventListener('click', (e) => {
            if (e.target === modal) {
                closePhotoLightbox();
            }
        });
    }

    window.addEventListener('keydown', (e) => {
        if (!modal || modal.classList.contains('hidden')) return;
        if (e.key === 'ArrowLeft') {
            e.preventDefault();
            if (lightboxImages.length > 1) {
                lightboxIndex--;
                renderPhotoLightbox();
            }
        } else if (e.key === 'ArrowRight') {
            e.preventDefault();
            if (lightboxImages.length > 1) {
                lightboxIndex++;
                renderPhotoLightbox();
            }
        }
    });
}

function openViewModal(recipe) {
    currentViewingRecipe = recipe;
    currentViewingHasExplicitServings = false;
    closeAllCardActionMenus();

    const viewModal = document.getElementById('viewRecipeModal');
    const titleElem = document.getElementById('viewModalTitle');
    const typeElem = document.getElementById('viewModalType');
    const scanBadge = document.getElementById('viewModalScanBadge');
    const keywordsElem = document.getElementById('viewModalKeywords');
    const contentArea = document.getElementById('viewModalContentArea');
    const printBtn = document.getElementById('viewPrintBtn');
    const editBtn = document.getElementById('viewEditBtn');

    const pagesNav = document.getElementById('viewPagesNav');
    const pageIndicator = document.getElementById('viewPageIndicator');
    const prevPageBtn = document.getElementById('viewPrevPageBtn');
    const nextPageBtn = document.getElementById('viewNextPageBtn');

    const isFav = favoriteRecipeIds.has(String(recipe.id));
    const viewFavBtn = document.getElementById('viewFavBtn');
    if (viewFavBtn) {
        viewFavBtn.classList.toggle('active', isFav);
        viewFavBtn.innerHTML = isFav ? '<i class="fa-solid fa-heart"></i>' : '<i class="fa-regular fa-heart"></i>';
        viewFavBtn.onclick = () => {
            toggleFavoriteRecipe(recipe.id);
            const nowFav = favoriteRecipeIds.has(String(recipe.id));
            viewFavBtn.classList.toggle('active', nowFav);
            viewFavBtn.innerHTML = nowFav ? '<i class="fa-solid fa-heart"></i>' : '<i class="fa-regular fa-heart"></i>';
            if (nowFav) {
                viewFavBtn.classList.remove('heart-pop');
                void viewFavBtn.offsetWidth;
                viewFavBtn.classList.add('heart-pop');
            }
        };
    }

    // Réinitialiser les portions globales avant lecture du contenu de la fiche
    activeRecipeBasePortions = 4;
    currentRecipePortions = 4;
    activeRecipeIngredientsParsed = [];

    const handleOpenCook = () => {
        startCookMode(recipe, currentRecipePortions);
    };
    const handleAddGrocery = () => {
        addRecipeIngredientsToGrocery(recipe, currentRecipePortions, activeRecipeBasePortions);
    };
    const handleShare = () => {
        shareRecipe(recipe);
    };

    const viewCookModeBtn = document.getElementById('viewCookModeBtn');
    if (viewCookModeBtn) viewCookModeBtn.onclick = handleOpenCook;

    const viewAddGroceryBtn = document.getElementById('viewAddGroceryBtn');
    if (viewAddGroceryBtn) viewAddGroceryBtn.onclick = handleAddGrocery;

    const viewShareBtn = document.getElementById('viewShareBtn');
    if (viewShareBtn) viewShareBtn.onclick = handleShare;

    const viewMobCookBtn = document.getElementById('viewMobCookBtn');
    if (viewMobCookBtn) viewMobCookBtn.onclick = handleOpenCook;

    const viewMobGroceryBtn = document.getElementById('viewMobGroceryBtn');
    if (viewMobGroceryBtn) viewMobGroceryBtn.onclick = handleAddGrocery;

    const viewMobShareBtn = document.getElementById('viewMobShareBtn');
    if (viewMobShareBtn) viewMobShareBtn.onclick = handleShare;

    titleElem.textContent = recipe.title;

    const typeLabels = {
        'entree': '🥗 Entrée',
        'plat': '🍲 Plat principal',
        'dessert': '🍰 Dessert',
        'boisson': '🍹 Boisson'
    };
    typeElem.textContent = typeLabels[recipe.type] || recipe.type;

    viewRecipeActiveImages = getRecipeImages(recipe).map(u => normalizeSafeImageUrl(u)).filter(Boolean);
    currentViewPageIndex = 0;

    const isScan = (recipe.keywords && recipe.keywords.some(k => k.toLowerCase().includes('scan') || k.toLowerCase().includes('manuscrit'))) ||
        (!recipe.content && viewRecipeActiveImages.length > 0);

    if (isScan) {
        scanBadge.classList.remove('hidden');
        scanBadge.innerHTML = viewRecipeActiveImages.length > 1 ?
            `<i class="fa-solid fa-signature"></i> Scan (${viewRecipeActiveImages.length} pages)` :
            `<i class="fa-solid fa-signature"></i> Scan Manuscrit`;
    } else {
        scanBadge.classList.add('hidden');
    }

    if (recipe.keywords && recipe.keywords.length > 0) {
        keywordsElem.innerHTML = recipe.keywords.map(k => `<span class="keyword-tag">${escapeHtml(k)}</span>`).join('');
        keywordsElem.style.display = 'flex';
    } else {
        keywordsElem.innerHTML = '';
        keywordsElem.style.display = 'none';
    }

    // Gestion de la barre multi-pages
    if (viewRecipeActiveImages.length > 1) {
        pagesNav.classList.remove('hidden');
    } else {
        pagesNav.classList.add('hidden');
    }

    // Bannière photo panoramique pour les recettes non manuscrites avec 1 photo culinaire
    const heroBanner = document.getElementById('viewHeroBanner');
    const modalDialog = viewModal ? viewModal.querySelector('.view-recipe-modal-content') : null;
    const useHeroBanner = viewRecipeActiveImages.length === 1 && !isScan;

    const openPhotoEditorForRecipe = () => {
        viewModal.classList.add('hidden');
        openEditModal(recipe);
        switchFormTab('image-tab');
        syncPickFromUrlPhotosBtn();
        const modalScroll = document.querySelector('#recipeModal .modal-content');
        if (modalScroll) modalScroll.scrollTop = 0;
    };

    const viewChangePhotoBtn = document.getElementById('viewChangePhotoBtn');
    if (viewChangePhotoBtn) {
        viewChangePhotoBtn.onclick = openPhotoEditorForRecipe;
    }

    if (heroBanner) {
        if (useHeroBanner) {
            heroBanner.innerHTML = `
                <img src="${escapeHtml(viewRecipeActiveImages[0])}" alt="${escapeHtml(recipe.title)}">
                <div class="view-hero-gradient"></div>
                <button type="button" id="heroChangePhotoBtn" class="btn mini-btn hero-photo-edit-btn" title="Modifier ou changer la photo de couverture">
                    <i class="fa-solid fa-camera"></i> Changer la photo
                </button>
                <button type="button" id="openHeroZoomBtn" class="btn ghost-btn mini-btn hero-zoom-btn" title="Ouvrir le visualiseur HD et zoomer">
                    <i class="fa-solid fa-magnifying-glass-plus"></i> Zoom HD
                </button>
            `;
            heroBanner.classList.remove('hidden');
            if (modalDialog) modalDialog.classList.add('has-hero');
            const heroChangePhotoBtn = document.getElementById('heroChangePhotoBtn');
            if (heroChangePhotoBtn) {
                heroChangePhotoBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    openPhotoEditorForRecipe();
                });
            }
            const heroImgEl = heroBanner.querySelector('img');
            if (heroImgEl) {
                heroImgEl.addEventListener('click', () => {
                    openPhotoLightbox(viewRecipeActiveImages, 0, recipe.title);
                });
            }
        } else {
            heroBanner.innerHTML = '';
            heroBanner.classList.add('hidden');
            if (modalDialog) modalDialog.classList.remove('has-hero');
        }
    }

    let contentHTML = renderCarnetFamilySectionHtml(recipe);

    const isPlaceholderScanText = recipe.content && /^Recette conservée au format scan manuscrit/i.test(recipe.content.trim());

    if (viewRecipeActiveImages.length > 0) {
        const printAllImagesHTML = viewRecipeActiveImages
            .map((imgUrl, idx) => `<img src="${escapeHtml(imgUrl)}" class="print-page-image" alt="${escapeHtml(recipe.title)} - Page ${idx + 1}">`)
            .join('');

        const thumbsStripHTML = viewRecipeActiveImages.length > 1
            ? `<div id="viewThumbnailsStrip" class="view-thumbnails-strip">${viewRecipeActiveImages.map((imgUrl, idx) => `
                <button type="button" class="view-thumb-btn ${idx === 0 ? 'active' : ''}" data-page-idx="${idx}" title="Page ${idx + 1}">
                    <img src="${escapeHtml(imgUrl)}" alt="Page ${idx + 1}">
                    <span>P.${idx + 1}</span>
                </button>`).join('')}</div>`
            : '';

        contentHTML += `
            <div id="viewHdViewerContainer" class="scan-hd-viewer-container ${isScan ? 'manuscript-viewer' : ''} ${useHeroBanner ? 'hidden' : ''}">
                <div class="scan-toolbar">
                    <span id="viewerPageTitle"><i class="fa-solid fa-magnifying-glass"></i> ${isScan ? 'Carnet manuscrit HD' : 'Visualiseur HD'}</span>
                    <div style="display: flex; gap: 0.5rem; align-items: center;">
                        <button type="button" class="icon-control-btn" id="zoomOutBtn" title="Dézoomer"><i class="fa-solid fa-minus"></i></button>
                        <span id="zoomLevelDisplay" style="font-size: 0.8rem; min-width: 45px; text-align: center;">100%</span>
                        <button type="button" class="icon-control-btn" id="zoomInBtn" title="Zoomer"><i class="fa-solid fa-plus"></i></button>
                        <button type="button" class="icon-control-btn" id="zoomResetBtn" title="Réinitialiser le zoom"><i class="fa-solid fa-rotate-left"></i></button>
                    </div>
                </div>
                <div class="zoom-viewport" id="zoomViewport">
                    <img src="${escapeHtml(viewRecipeActiveImages[0])}" id="hdZoomImage" class="zoom-image" alt="${escapeHtml(recipe.title)}">
                    <div id="hdZoomPageError" class="hidden" style="background: rgba(245, 158, 11, 0.1); border: 1px dashed rgba(245, 158, 11, 0.4); border-radius: var(--radius-md); padding: 1.5rem; text-align: center; width: 100%;">
                        <i class="fa-solid fa-camera-retro" style="font-size: 2rem; margin-bottom: 0.5rem;"></i>
                        <h3 style="color: var(--text-heading); font-size: 1.05rem; margin-bottom: 0.4rem;">Image de cette page introuvable ou inaccessible</h3>
                        <p style="color: var(--text-muted); font-size: 0.88rem; margin-bottom: 1rem;">Vous pouvez consulter les autres pages ou remplacer la photo :</p>
                        <button type="button" id="rescanBrokenImgBtn" class="btn scan-btn">
                            <i class="fa-solid fa-camera"></i> Scanner / Remplacer la photo
                        </button>
                    </div>
                </div>
                ${thumbsStripHTML}
            </div>
            <div class="print-only-pages">${printAllImagesHTML}</div>`;
    } else if (isScan || isPlaceholderScanText) {
        contentHTML += `
            <div style="background: rgba(245, 158, 11, 0.1); border: 1px dashed rgba(245, 158, 11, 0.4); border-radius: var(--radius-md); padding: 2rem 1.5rem; text-align: center; margin-bottom: 1.5rem;">
                <i class="fa-solid fa-camera-retro" style="font-size: 2.5rem; color: #fde68a; margin-bottom: 0.75rem;"></i>
                <h3 style="color: var(--text-heading); font-size: 1.1rem; margin-bottom: 0.4rem;">Aucune image de scan enregistrée sur cette fiche</h3>
                <p style="color: var(--text-muted); font-size: 0.9rem; margin-bottom: 1.25rem;">Cette recette a été créée sans son image (suite à l'ancien bug d'enregistrement). Vous pouvez lui associer sa photo dès maintenant :</p>
                <button type="button" id="attachMissingScanBtn" class="btn scan-btn">
                    <i class="fa-solid fa-camera"></i> Scanner / Ajouter la photo de cette recette
                </button>
            </div>`;
    }

    if (recipe.content && !isPlaceholderScanText) {
        // Préparer les données pour le calculateur de portions et la mise en page Magazine
        const { basePortions, explicitServings, ingredients, instructions } = parseRecipeContentIntoStructured(recipe.content);
        activeRecipeBasePortions = basePortions || 4;
        currentRecipePortions = activeRecipeBasePortions;
        currentViewingHasExplicitServings = explicitServings !== null;
        activeRecipeIngredientsParsed = ingredients;

        const portionsHtml = `
            <div class="portions-selector-box">
                <i class="fa-solid fa-users"></i>
                <span>Portions :</span>
                <button type="button" class="portions-btn" id="decreasePortionsBtn" title="Diminuer">-</button>
                <span class="portions-val" id="currentPortionsDisplay">${currentRecipePortions} pers.</span>
                <button type="button" class="portions-btn" id="increasePortionsBtn" title="Augmenter">+</button>
            </div>
        `;

        const ingredientsHtml = renderStructuredIngredientsHtml(ingredients, currentRecipePortions, activeRecipeBasePortions);
        const hasTwoCols = ingredients.length > 0 && instructions && instructions.length > 0;

        const instructionsHtml = instructions && instructions.length > 0
            ? `<div class="recipe-instructions-section recipe-steps-card"><h4 class="recipe-section-title"><i class="fa-solid fa-list-ol"></i> Préparation :</h4><ol class="recipe-steps-list">${instructions.map(inst => `<li class="recipe-step-item" role="checkbox" aria-checked="false" tabindex="0"><span>${escapeHtml(inst)}</span></li>`).join('')}</ol></div>`
            : '';

        if (hasTwoCols) {
            contentHTML += `
                <div class="recipe-magazine-layout two-cols">
                    <aside class="recipe-ingredients-card">
                        ${portionsHtml}
                        <div id="recipeIngredientsContainer">
                            ${ingredientsHtml}
                        </div>
                        <div id="ingredientsProgressMini" class="ingredients-progress-mini"></div>
                    </aside>
                    ${instructionsHtml}
                </div>
            `;
        } else {
            contentHTML += `
                <div class="recipe-text-body recipe-magazine-layout">
                    ${portionsHtml}
                    <div id="recipeIngredientsContainer">
                        ${ingredientsHtml}
                    </div>
                    <div id="ingredientsProgressMini" class="ingredients-progress-mini"></div>
                    ${instructionsHtml}
                </div>
            `;
        }
    }

    if (recipe.url) {
        contentHTML += `<a href="${escapeHtml(normalizeRecipeUrl(recipe.url))}" target="_blank" rel="noopener noreferrer" class="btn primary-btn" style="width: 100%; text-decoration: none; justify-content: center; margin-top: 0.75rem;"><i class="fa-solid fa-external-link-alt"></i> Ouvrir la recette sur le site d'origine</a>`;
    }

    const relatedRecipes = findRelatedLocalRecipes(recipe, 3);
    const shortTypeBadge = {
        entree: '🥗 Entrée',
        plat: '🍲 Plat',
        dessert: '🍰 Dessert',
        boisson: '🍹 Boisson'
    };
    const relatedChipsHtml = relatedRecipes.map((rel, idx) => `
        <button type="button" class="related-recipe-chip" data-related-index="${idx}" title="Ouvrir cette recette">
            <span>${escapeHtml(shortTypeBadge[rel.type] || '🍽️')}</span>
            <strong>${escapeHtml(rel.title)}</strong>
        </button>
    `).join('');

    contentHTML += `
        <section class="related-recipes-section">
            <h4><i class="fa-solid fa-wand-magic-sparkles"></i> Dans le même esprit</h4>
            ${relatedRecipes.length > 0 ? `<div class="related-recipes-row">${relatedChipsHtml}</div>` : `<p style="font-size: 0.85rem; color: var(--text-muted); margin: 0;">Aucune autre recette proche dans le carnet pour le moment.</p>`}
            <button type="button" id="viewSuggestSimilarBtn" class="btn ghost-btn mini-btn" style="align-self: flex-start;">
                <i class="fa-solid fa-wand-magic-sparkles"></i> Proposer de nouvelles recettes dans le même esprit
            </button>
        </section>
    `;

    contentArea.innerHTML = contentHTML;

    bindCarnetFamilySection(recipe, contentArea);

    contentArea.querySelectorAll('.related-recipe-chip').forEach((chip) => {
        const idx = parseInt(chip.dataset.relatedIndex, 10);
        const relRecipe = relatedRecipes[idx];
        if (relRecipe) {
            chip.addEventListener('click', () => openViewModal(relRecipe));
        }
    });

    const viewSuggestSimilarBtn = document.getElementById('viewSuggestSimilarBtn');
    if (viewSuggestSimilarBtn) {
        viewSuggestSimilarBtn.addEventListener('click', () => {
            viewModal.classList.add('hidden');
            openSuggestionsModal({
                anchorRecipe: recipe,
                preselectType: recipe.type,
                autoRun: true
            });
        });
    }

    const openHeroZoomBtn = document.getElementById('openHeroZoomBtn');
    const hdViewerContainer = document.getElementById('viewHdViewerContainer');
    if (openHeroZoomBtn && hdViewerContainer) {
        openHeroZoomBtn.addEventListener('click', () => {
            hdViewerContainer.classList.toggle('hidden');
            if (!hdViewerContainer.classList.contains('hidden')) {
                hdViewerContainer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
        });
    }

    // Attacher les écouteurs du sélecteur de portions (en préservant les cases déjà cochées)
    const decBtn = document.getElementById('decreasePortionsBtn');
    const incBtn = document.getElementById('increasePortionsBtn');
    const portionsDisplay = document.getElementById('currentPortionsDisplay');
    const ingredientsContainer = document.getElementById('recipeIngredientsContainer');

    const updatePortionsUI = () => {
        if (portionsDisplay) portionsDisplay.textContent = `${currentRecipePortions} pers.`;
        if (ingredientsContainer && activeRecipeIngredientsParsed.length > 0) {
            const checkedIndices = new Set();
            ingredientsContainer.querySelectorAll('.recipe-ingredient-item').forEach(item => {
                const chk = item.querySelector('input[type="checkbox"]');
                if (chk && chk.checked) {
                    checkedIndices.add(item.dataset.idx);
                }
            });
            ingredientsContainer.innerHTML = renderStructuredIngredientsHtml(activeRecipeIngredientsParsed, currentRecipePortions, activeRecipeBasePortions);
            ingredientsContainer.querySelectorAll('.recipe-ingredient-item').forEach(item => {
                if (checkedIndices.has(item.dataset.idx)) {
                    const chk = item.querySelector('input[type="checkbox"]');
                    if (chk) chk.checked = true;
                    item.classList.add('checked');
                }
            });
            attachIngredientCheckboxListeners();
        }
    };

    if (decBtn) {
        decBtn.addEventListener('click', () => {
            if (currentRecipePortions > 1) {
                currentRecipePortions--;
                updatePortionsUI();
            }
        });
    }

    if (incBtn) {
        incBtn.addEventListener('click', () => {
            if (currentRecipePortions < 24) {
                currentRecipePortions++;
                updatePortionsUI();
            }
        });
    }

    attachIngredientCheckboxListeners();

    // Étapes cochables (clic & clavier Entrée/Espace)
    contentArea.querySelectorAll('.recipe-steps-list .recipe-step-item').forEach((stepEl) => {
        const toggleStepDone = () => {
            const isDone = stepEl.classList.toggle('step-done');
            stepEl.setAttribute('aria-checked', isDone ? 'true' : 'false');
        };
        stepEl.addEventListener('click', toggleStepDone);
        stepEl.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                toggleStepDone();
            }
        });
    });

    const openRescanForRecipe = () => {
        viewModal.classList.add('hidden');
        openEditModal(recipe);
        // Les photos existantes sont conservées : si l'utilisateur annule le scanner, rien n'est perdu
        renderFormImagePreviews();
        if (isPlaceholderScanText) {
            document.getElementById('recipeContent').value = '';
        }
        scannerLaunchedFromForm = true;
        document.getElementById('recipeModal').classList.add('hidden');
        resetScannerStudio();
        updateAiKeyStatusUI();
        document.getElementById('scannerModal').classList.remove('hidden');
        syncBodyModalLock();
    };

    const attachMissingScanBtn = document.getElementById('attachMissingScanBtn');
    if (attachMissingScanBtn) {
        attachMissingScanBtn.addEventListener('click', openRescanForRecipe);
    }

    const rescanBrokenImgBtn = document.getElementById('rescanBrokenImgBtn');
    if (rescanBrokenImgBtn) {
        rescanBrokenImgBtn.addEventListener('click', openRescanForRecipe);
    }

    const hdZoomImgElem = document.getElementById('hdZoomImage');
    const hdZoomPageError = document.getElementById('hdZoomPageError');
    if (hdZoomImgElem && hdZoomPageError) {
        hdZoomImgElem.onerror = () => {
            hdZoomImgElem.classList.add('hidden');
            hdZoomPageError.classList.remove('hidden');
        };
        hdZoomImgElem.onload = () => {
            hdZoomImgElem.classList.remove('hidden');
            hdZoomPageError.classList.add('hidden');
        };
        hdZoomImgElem.addEventListener('click', () => {
            openPhotoLightbox(viewRecipeActiveImages, currentViewPageIndex, recipe.title);
        });
    }

    const applyHdZoomLevel = (z) => {
        currentZoom = Math.min(3.5, Math.max(0.7, z));
        const zoomImg = document.getElementById('hdZoomImage');
        const zoomDisplay = document.getElementById('zoomLevelDisplay');
        if (zoomImg) {
            zoomImg.style.transform = '';
            zoomImg.style.width = `${Math.round(currentZoom * 100)}%`;
            zoomImg.style.maxWidth = 'none';
        }
        if (zoomDisplay) zoomDisplay.textContent = `${Math.round(currentZoom * 100)}%`;
    };

    // Mise à jour de la navigation de page + synchronisation des miniatures
    const thumbBtns = Array.from(document.querySelectorAll('#viewThumbnailsStrip .view-thumb-btn'));
    const updateViewPage = (idx) => {
        if (viewRecipeActiveImages.length === 0) return;
        currentViewPageIndex = (idx + viewRecipeActiveImages.length) % viewRecipeActiveImages.length;
        if (pageIndicator) {
            pageIndicator.textContent = `Page ${currentViewPageIndex + 1} sur ${viewRecipeActiveImages.length}`;
        }
        const zoomImg = document.getElementById('hdZoomImage');
        const pageErr = document.getElementById('hdZoomPageError');
        if (pageErr) pageErr.classList.add('hidden');
        if (zoomImg) {
            zoomImg.classList.remove('hidden');
            zoomImg.src = viewRecipeActiveImages[currentViewPageIndex];
            applyHdZoomLevel(1);
        }
        thumbBtns.forEach((btn, i) => {
            const isAct = i === currentViewPageIndex;
            btn.classList.toggle('active', isAct);
            if (isAct) {
                btn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
            }
        });
    };

    if (prevPageBtn) prevPageBtn.onclick = () => updateViewPage(currentViewPageIndex - 1);
    if (nextPageBtn) nextPageBtn.onclick = () => updateViewPage(currentViewPageIndex + 1);
    thumbBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            const targetIdx = parseInt(btn.dataset.pageIdx || '0', 10);
            updateViewPage(targetIdx);
        });
    });

    if (viewRecipeActiveImages.length > 1) {
        updateViewPage(0);
    }

    // Configuration des boutons de zoom (largeur dynamique sans rognage) + swipe tactile
    if (viewRecipeActiveImages.length > 0) {
        applyHdZoomLevel(1);
        const zoomIn = document.getElementById('zoomInBtn');
        const zoomOut = document.getElementById('zoomOutBtn');
        const zoomReset = document.getElementById('zoomResetBtn');
        const viewport = document.getElementById('zoomViewport');

        if (zoomIn) zoomIn.addEventListener('click', () => applyHdZoomLevel(currentZoom + 0.3));
        if (zoomOut) zoomOut.addEventListener('click', () => applyHdZoomLevel(currentZoom - 0.3));
        if (zoomReset) zoomReset.addEventListener('click', () => applyHdZoomLevel(1));

        if (viewport) {
            viewport.addEventListener('wheel', (e) => {
                e.preventDefault();
                applyHdZoomLevel(currentZoom + (e.deltaY < 0 ? 0.2 : -0.2));
            }, { passive: false });

            if (viewRecipeActiveImages.length > 1) {
                let touchStartX = 0;
                let touchStartY = 0;
                viewport.addEventListener('touchstart', (e) => {
                    if (e.touches && e.touches.length === 1) {
                        touchStartX = e.touches[0].clientX;
                        touchStartY = e.touches[0].clientY;
                    }
                }, { passive: true });
                viewport.addEventListener('touchend', (e) => {
                    if (currentZoom > 1.05 || !e.changedTouches || e.changedTouches.length !== 1) return;
                    const dx = e.changedTouches[0].clientX - touchStartX;
                    const dy = e.changedTouches[0].clientY - touchStartY;
                    if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
                        updateViewPage(currentViewPageIndex + (dx < 0 ? 1 : -1));
                    }
                }, { passive: true });
            }
        }
    }

    // Impression
    printBtn.onclick = () => window.print();

    // Modification
    editBtn.onclick = () => {
        viewModal.classList.add('hidden');
        openEditModal(recipe);
    };

    viewModal.classList.remove('hidden');
    syncBodyModalLock();
}

function openEditModal(recipe) {
    editingRecipeId = recipe.id;
    currentRecipeImages = getRecipeImages(recipe);
    pendingImageBlobs = [];
    formSessionToken++;
    photoSearchRequestToken++;
    coverPhotoApplyToken++;
    urlCandidateImages = [];
    urlCandidateSourceUrl = '';
    selectedUrlCoverImage = typeof currentRecipeImages[0] === 'string' ? currentRecipeImages[0] : null;
    photoReplaceTarget = null;

    document.getElementById('modalTitle').textContent = "Modifier la recette";
    const modeChooser = document.getElementById('createModeChooser');
    if (modeChooser) modeChooser.classList.add('hidden');
    document.getElementById('recipeTitle').value = recipe.title;
    document.getElementById('recipeType').value = recipe.type;
    document.getElementById('recipeKeywords').value = recipe.keywords ? recipe.keywords.join(', ') : '';
    document.getElementById('recipeContent').value = recipe.content || '';
    document.getElementById('recipeUrl').value = recipe.url ? normalizeRecipeUrl(recipe.url) : '';

    // Nettoyer les éventuels bandeaux / états IA résiduels
    const banner = document.getElementById('aiSuccessBanner');
    if (banner) banner.classList.add('hidden');
    const formProg = document.getElementById('formAiProgress');
    if (formProg) formProg.classList.add('hidden');
    const formErr = document.getElementById('formAiErrorBox');
    if (formErr) {
        formErr.classList.add('hidden');
        formErr.innerHTML = '';
    }
    hideUrlPhotoPickerBanner();
    clearPhotoSearchPanel();
    syncPickFromUrlPhotosBtn();
    setUrlImportStatus('hidden');

    renderFormImagePreviews();

    if (recipe.content) {
        switchFormTab('text-tab');
    } else if (currentRecipeImages.length > 0) {
        switchFormTab('image-tab');
    } else if (recipe.url) {
        switchFormTab('url-tab');
    } else {
        switchFormTab('text-tab');
    }

    document.getElementById('recipeModal').classList.remove('hidden');
    syncBodyModalLock();
}

/* ============================================================ */
/* 9. RECHERCHE ET FILTRES                                      */
/* ============================================================ */
function updateCategoryCountsUI() {
    const counts = { all: currentRecipes.length, entree: 0, plat: 0, dessert: 0, boisson: 0, scan: 0 };
    currentRecipes.forEach(r => {
        if (counts[r.type] !== undefined) counts[r.type]++;
        const isScan = (r.keywords && r.keywords.some(k => k.toLowerCase().includes('scan') || k.toLowerCase().includes('manuscrit'))) ||
            (!r.content && Boolean(r.image_url));
        if (isScan) counts.scan++;
    });

    const setEl = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = val;
    };
    setEl('catCountAll', counts.all);
    setEl('catCountEntree', counts.entree);
    setEl('catCountPlat', counts.plat);
    setEl('catCountDessert', counts.dessert);
    setEl('catCountBoisson', counts.boisson);
    setEl('scanFilterCount', counts.scan);
}

function setActiveCategoryFilter(cat) {
    const typeFilter = document.getElementById('typeFilter');
    if (typeFilter) typeFilter.value = cat || 'all';
    document.querySelectorAll('.cat-pill[data-cat]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.cat === (cat || 'all'));
    });
    renderRecipes();
}

function setupSearchAndFilters() {
    const searchInput = document.getElementById('searchInput');
    const clearSearchBtn = document.getElementById('clearSearchBtn');
    const filterScanOnlyBtn = document.getElementById('filterScanOnlyBtn');
    const filterFavOnlyBtn = document.getElementById('filterFavOnlyBtn');
    const randomRecipeBtn = document.getElementById('randomRecipeBtn');

    if (searchInput) {
        let searchDebounceTimer = null;
        searchInput.addEventListener('input', () => {
            clearTimeout(searchDebounceTimer);
            searchDebounceTimer = setTimeout(() => {
                renderRecipes();
            }, 150);
        });
    }

    document.querySelectorAll('.cat-pill[data-cat]').forEach(btn => {
        btn.addEventListener('click', () => {
            setActiveCategoryFilter(btn.dataset.cat);
        });
    });

    if (randomRecipeBtn) {
        randomRecipeBtn.addEventListener('click', () => {
            const pool = getFilteredRecipesList();
            const source = pool.length >= 2 ? pool : currentRecipes;
            if (!source || source.length === 0) {
                showToast("Aucune recette disponible pour l'idée du jour.", "info");
                return;
            }
            const picked = source[Math.floor(Math.random() * source.length)];
            showToast(`🎲 Idée du jour : « ${picked.title} »`, "info");
            openViewModal(picked);
        });
    }

    if (clearSearchBtn && searchInput) {
        clearSearchBtn.addEventListener('click', () => {
            searchInput.value = '';
            renderRecipes();
            searchInput.focus();
        });
    }

    if (filterScanOnlyBtn) {
        filterScanOnlyBtn.addEventListener('click', () => {
            scanFilterOnly = !scanFilterOnly;
            filterScanOnlyBtn.classList.toggle('active', scanFilterOnly);
            renderRecipes();
        });
    }

    if (filterFavOnlyBtn) {
        filterFavOnlyBtn.addEventListener('click', () => {
            favFilterOnly = !favFilterOnly;
            filterFavOnlyBtn.classList.toggle('active', favFilterOnly);
            setActiveMobileNav('mobHomeBtn');
            renderRecipes();
        });
    }
}

/* ============================================================ */
/* 11. FAVORIS, PORTIONS, LISTE DE COURSES & MODE CUISINE        */
/* ============================================================ */

/* --- 11.1 GESTION DES FAVORIS --- */
function loadFavoritesFromStorage() {
    try {
        const stored = localStorage.getItem('anne_fav_recipe_ids');
        if (stored) {
            favoriteRecipeIds = new Set(JSON.parse(stored));
        }
    } catch (e) {
        favoriteRecipeIds = new Set();
    }
    updateFavoritesCountUI();
}

function saveFavoritesToStorage() {
    try {
        localStorage.setItem('anne_fav_recipe_ids', JSON.stringify(Array.from(favoriteRecipeIds)));
    } catch (e) { }
    updateFavoritesCountUI();
}

function toggleFavoriteRecipe(recipeId) {
    const strId = String(recipeId);
    if (favoriteRecipeIds.has(strId)) {
        favoriteRecipeIds.delete(strId);
        lastPoppedFavId = null;
        showToast("Recette retirée des favoris", "info");
    } else {
        favoriteRecipeIds.add(strId);
        lastPoppedFavId = strId;
        showToast("Recette ajoutée à vos favoris ❤️", "success");
    }
    saveFavoritesToStorage();
    renderRecipes();
}

function updateFavoritesCountUI() {
    const badge = document.getElementById('favFilterCount');
    if (badge) {
        badge.textContent = favoriteRecipeIds.size;
    }
}

/* --- 11.2 CALCULATEUR DE PORTIONS & PARSING INGRÉDIENTS --- */
/**
 * Détecte un nombre de personnes explicitement indiqué dans l'en-tête ou la zone ingrédients.
 * Retourne null si rien n'est indiqué (ne jamais inventer 4).
 */
function detectExplicitServings(content) {
    if (!content || typeof content !== 'string') return null;
    const lines = content.split('\n');
    const headerAndIngLines = [];
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        if (/^(?:PR[ÉE]PARATION|INSTRUCTIONS?|[ÉE]TAPES?|D[ÉE]ROULEMENT|RECETTE)\b/i.test(line)) {
            break;
        }
        headerAndIngLines.push(line);
        if (headerAndIngLines.length >= 6) break;
    }
    const portionSearchZone = headerAndIngLines.join('\n');
    const portionsMatch = portionSearchZone.match(/(\d+)\s*(?:personnes?|pers\.?|parts?|convives?)\b/i);
    if (portionsMatch) {
        const parsed = parseInt(portionsMatch[1], 10);
        if (parsed >= 1 && parsed <= 50) {
            return parsed;
        }
    }
    return null;
}

function parseRecipeContent(content) {
    return parseRecipeContentIntoStructured(content);
}

function parseRecipeContentIntoStructured(content) {
    if (!content) return { basePortions: 4, explicitServings: null, ingredients: [], instructions: [] };

    const lines = content.split('\n');
    let ingredients = [];
    let instructions = [];
    let headerAndIngLines = [];
    let isInstructions = false;
    let sawExplicitSection = false;

    for (let rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;

        if (/^(?:PR[ÉE]PARATION|INSTRUCTIONS?|[ÉE]TAPES?|D[ÉE]ROULEMENT|RECETTE)\b/i.test(line)) {
            isInstructions = true;
            sawExplicitSection = true;
            continue;
        }
        if (/^(?:INGR[ÉE]DIENTS?)\b/i.test(line)) {
            isInstructions = false;
            sawExplicitSection = true;
            headerAndIngLines.push(line);
            continue;
        }

        if (isInstructions) {
            const cleanStep = line.replace(/^\d+[\.\)\-]\s*/, '').trim();
            if (cleanStep) instructions.push(cleanStep);
        } else {
            headerAndIngLines.push(line);
            const cleanIng = line.replace(/^[\-\*•]\s*/, '').trim();
            if (cleanIng) ingredients.push(cleanIng);
        }
    }

    // Si aucun séparateur explicite INGRÉDIENTS/PRÉPARATION, distinguer intelligemment puces/quantités vs étapes narratives
    if (!sawExplicitSection && ingredients.length > 0 && instructions.length === 0) {
        const nonEmpty = lines.map(l => l.trim()).filter(Boolean);
        const bulleted = [];
        const narrative = [];
        let switchedToSteps = false;

        for (const line of nonEmpty) {
            const looksNumberedStep = /^\d+[\.\)]\s+[A-ZÀ-ÿa-zà-ÿ]/.test(line) && !/^\d+\s*(?:g|kg|ml|cl|dl|l|c\.|cuill|sachet|tranche|pinc|œuf|oeuf)/i.test(line);
            const looksBullet = /^[\-\*•]\s*/.test(line);
            const looksLongSentence = line.length > 70 && !looksBullet;

            if (looksNumberedStep || looksLongSentence) {
                switchedToSteps = true;
            }

            if (switchedToSteps && !looksBullet) {
                narrative.push(line.replace(/^\d+[\.\)\-]\s*/, '').trim());
            } else if (looksBullet) {
                bulleted.push(line.replace(/^[\-\*•]\s*/, '').trim());
            } else {
                narrative.push(line);
            }
        }

        if (bulleted.length > 0 && narrative.length > 0) {
            ingredients = bulleted;
            instructions = narrative;
        } else if (bulleted.length === 0) {
            // Aucune puce ni en-tête : tout traiter comme instructions si ce sont des phrases
            const avgLen = nonEmpty.reduce((acc, s) => acc + s.length, 0) / nonEmpty.length;
            if (avgLen > 45) {
                ingredients = [];
                instructions = narrative;
            }
        }
    }

    // Limiter la détection de basePortions à l'en-tête / section ingrédients (jamais les étapes "couper en 12 parts")
    const explicitServings = detectExplicitServings(headerAndIngLines.slice(0, 6).join('\n'));
    const basePortions = explicitServings !== null ? explicitServings : 4;

    return { basePortions, explicitServings, ingredients, instructions };
}

function scaleIngredientAmount(text, currentPortions, basePortions) {
    if (!text || currentPortions === basePortions || basePortions <= 0) return text;
    const ratio = currentPortions / basePortions;

    // Matcher les fractions (\d+/\d+) AVANT les nombres décimaux/entiers (\d+(?:[.,]\d+)?)
    return text.replace(/(\d+\s*\/\s*\d+|\d+(?:[.,]\d+)?)/g, (match, _p1, offset, fullStr) => {
        const before = fullStr.slice(Math.max(0, offset - 3), offset);
        const after = fullStr.slice(offset + match.length, offset + match.length + 12);

        // Ignorer les types de farine (T45, T55, T65, T80, T110, T150)
        if (/[tT]$/.test(before) && !/[a-zA-ZÀ-ÿ][tT]$/.test(before)) {
            return match;
        }
        // Ignorer pourcentages (70%), températures (180°C, 350°F), dimensions (24 cm, 5 mm) et durées (20 min, 2 h)
        if (/^\s*(?:%|°\s*[cCfF]?|cm\b|mm\b|min(?:utes?)?\b|mn\b|h(?:eures?)?\b|sec(?:ondes?)?\b)/i.test(after)) {
            return match;
        }

        let val = 0;
        if (match.includes('/')) {
            const parts = match.split('/');
            const num = parseFloat(parts[0]);
            const den = parseFloat(parts[1]);
            if (!den || isNaN(num) || isNaN(den)) return match;
            val = num / den;
        } else {
            val = parseFloat(match.replace(',', '.'));
        }

        if (isNaN(val) || val <= 0) return match;

        const scaled = val * ratio;
        if (Number.isInteger(scaled)) {
            return String(scaled);
        } else if (scaled >= 10) {
            return String(Math.round(scaled));
        } else if (scaled < 1) {
            return String(Number(scaled.toFixed(2))).replace('.', ',');
        } else {
            return String(Number(scaled.toFixed(1))).replace('.', ',');
        }
    });
}

function renderStructuredIngredientsHtml(ingredients, currentPortions, basePortions) {
    if (!ingredients || ingredients.length === 0) return '';

    return `
        <h4 class="recipe-section-title"><i class="fa-solid fa-mortar-pestle"></i> Ingrédients (${currentPortions} pers.) :</h4>
        <ul class="recipe-ingredients-list">
            ${ingredients.map((ing, idx) => {
        const scaledText = escapeHtml(scaleIngredientAmount(ing, currentPortions, basePortions));
        return `
                    <li class="recipe-ingredient-item" data-idx="${idx}">
                        <input type="checkbox" id="ing_chk_${idx}">
                        <label for="ing_chk_${idx}" style="cursor:pointer; flex:1;">${scaledText}</label>
                    </li>
                `;
    }).join('')}
        </ul>
    `;
}

function updateIngredientsProgressUI() {
    const progressEl = document.getElementById('ingredientsProgressMini');
    if (!progressEl) return;
    const checkboxes = document.querySelectorAll('.recipe-ingredient-item input[type="checkbox"]');
    const total = checkboxes.length;
    if (total === 0) {
        progressEl.innerHTML = '';
        return;
    }
    let checkedCount = 0;
    checkboxes.forEach(c => { if (c.checked) checkedCount++; });
    const pct = Math.round((checkedCount / total) * 100);
    progressEl.innerHTML = `
        <div class="ing-progress-label">
            <span><i class="fa-solid fa-check-double"></i> ${checkedCount} / ${total} ingrédient${total > 1 ? 's' : ''} prêt${checkedCount > 1 ? 's' : ''}</span>
            <span>${pct}%</span>
        </div>
        <div class="ing-progress-track"><div class="ing-progress-fill" style="width: ${pct}%;"></div></div>
    `;
}

function attachIngredientCheckboxListeners() {
    const items = document.querySelectorAll('.recipe-ingredient-item');
    items.forEach(item => {
        const chk = item.querySelector('input[type="checkbox"]');
        if (chk) {
            chk.addEventListener('change', () => {
                item.classList.toggle('checked', chk.checked);
                updateIngredientsProgressUI();
            });
        }
    });
    updateIngredientsProgressUI();
}

/* --- 11.3 GESTION DE LA LISTE DE COURSES --- */
function loadGroceryFromStorage() {
    try {
        const stored = localStorage.getItem('anne_grocery_list');
        if (stored) {
            const parsed = JSON.parse(stored);
            groceryList = Array.isArray(parsed) ? parsed.filter(item => item && typeof item.text === 'string') : [];
        } else {
            groceryList = [];
        }
        const rawTs = localStorage.getItem(GROCERY_UPDATED_AT_KEY);
        localGroceryUpdatedAt = rawTs ? (parseInt(rawTs, 10) || 0) : 0;
    } catch (e) {
        groceryList = [];
        localGroceryUpdatedAt = 0;
    }
}

function saveGroceryToStorage(syncCloud = true) {
    try {
        localStorage.setItem('anne_grocery_list', JSON.stringify(groceryList));
    } catch (e) { }
    if (syncCloud) {
        localGroceryUpdatedAt = Date.now();
        try {
            localStorage.setItem(GROCERY_UPDATED_AT_KEY, String(localGroceryUpdatedAt));
        } catch (e) { }
        carnetMeta.grocery = {
            updatedAt: localGroceryUpdatedAt,
            items: groceryList.slice(0, 400).map(item => ({
                id: String(item.id || ''),
                text: String(item.text || ''),
                checked: Boolean(item.checked),
                recipeTitle: item.recipeTitle ? String(item.recipeTitle) : null,
                ...(item.mergedCount > 1 ? { mergedCount: Number(item.mergedCount) } : {})
            }))
        };
        saveCarnetMetaLocal(true);
        scheduleCarnetMetaCloudSync();
    }
    updateGroceryCountBadge();
    renderGroceryListItems();
}

function updateGroceryCountBadge() {
    const uncheckedCount = groceryList.filter(item => !item.checked).length;
    const badgeText = uncheckedCount > 99 ? '99+' : String(uncheckedCount);
    const badge = document.getElementById('groceryCountBadge');
    if (badge) {
        badge.textContent = badgeText;
        badge.classList.toggle('hidden', uncheckedCount === 0);
    }
    const mobBadge = document.getElementById('mobGroceryCountBadge');
    if (mobBadge) {
        mobBadge.textContent = badgeText;
        mobBadge.classList.toggle('hidden', uncheckedCount === 0);
    }
}

function setGroceryViewMode(mode, persist = true) {
    const safeMode = ['all', 'by-aisle', 'by-recipe'].includes(mode) ? mode : 'all';
    currentGroceryViewMode = safeMode;
    if (persist) {
        try {
            localStorage.setItem(GROCERY_VIEW_MODE_KEY, safeMode);
        } catch { }
    }
    const allBtn = document.getElementById('groceryViewAllBtn');
    const byAisleBtn = document.getElementById('groceryViewByAisleBtn');
    const byRecipeBtn = document.getElementById('groceryViewByRecipeBtn');
    if (allBtn) {
        const active = safeMode === 'all';
        allBtn.classList.toggle('active', active);
        allBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (byAisleBtn) {
        const active = safeMode === 'by-aisle';
        byAisleBtn.classList.toggle('active', active);
        byAisleBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (byRecipeBtn) {
        const active = safeMode === 'by-recipe';
        byRecipeBtn.classList.toggle('active', active);
        byRecipeBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
}

function setupGroceryModal() {
    const modal = document.getElementById('groceryModal');
    const closeBtn = document.querySelector('.grocery-close-btn');
    const form = document.getElementById('quickAddGroceryForm');
    const input = document.getElementById('quickGroceryInput');
    const shareBtn = document.getElementById('shareGroceryBtn');
    const clearCheckedBtn = document.getElementById('clearCheckedGroceryBtn');
    const clearAllBtn = document.getElementById('clearAllGroceryBtn');
    const viewAllBtn = document.getElementById('groceryViewAllBtn');
    const viewByAisleBtn = document.getElementById('groceryViewByAisleBtn');
    const viewByRecipeBtn = document.getElementById('groceryViewByRecipeBtn');
    const openPlannerBtn = document.getElementById('groceryOpenPlannerBtn');

    let savedGroceryView = 'all';
    try {
        const stored = localStorage.getItem(GROCERY_VIEW_MODE_KEY);
        if (['all', 'by-aisle', 'by-recipe'].includes(stored)) savedGroceryView = stored;
    } catch { }
    setGroceryViewMode(savedGroceryView, false);

    if (viewAllBtn) {
        viewAllBtn.addEventListener('click', () => {
            setGroceryViewMode('all', true);
            renderGroceryListItems();
        });
    }

    if (viewByAisleBtn) {
        viewByAisleBtn.addEventListener('click', () => {
            setGroceryViewMode('by-aisle', true);
            renderGroceryListItems();
        });
    }

    if (viewByRecipeBtn) {
        viewByRecipeBtn.addEventListener('click', () => {
            setGroceryViewMode('by-recipe', true);
            renderGroceryListItems();
        });
    }

    if (openPlannerBtn) {
        openPlannerBtn.addEventListener('click', () => {
            closeGroceryModal();
            openPlannerModal();
        });
    }

    if (closeBtn) closeBtn.addEventListener('click', closeGroceryModal);

    window.addEventListener('click', (e) => {
        if (e.target === modal) closeGroceryModal();
    });

    if (form && input) {
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            const text = input.value.trim();
            if (text) {
                groceryList.unshift({
                    id: 'g_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
                    text,
                    checked: false,
                    recipeTitle: null
                });
                input.value = '';
                saveGroceryToStorage();
                showToast("Article ajouté aux courses !", "success");
            }
        });
    }

    if (clearCheckedBtn) {
        clearCheckedBtn.addEventListener('click', () => {
            const before = groceryList.length;
            groceryList = groceryList.filter(item => !item.checked);
            saveGroceryToStorage();
            showToast(`${before - groceryList.length} article(s) supprimé(s)`, "info");
        });
    }

    if (clearAllBtn) {
        clearAllBtn.addEventListener('click', () => {
            if (groceryList.length === 0) return;
            if (confirm("Vider complètement votre liste de courses ?")) {
                groceryList = [];
                saveGroceryToStorage();
                showToast("Liste de courses vidée", "info");
            }
        });
    }

    if (shareBtn) {
        shareBtn.addEventListener('click', () => {
            if (groceryList.length === 0) {
                showToast("Votre liste de courses est vide.", "info");
                return;
            }

            const unChecked = groceryList.filter(i => !i.checked);
            const itemsToShare = unChecked.length > 0 ? unChecked : groceryList;
            let textToShare = "🛒 *Liste de courses (Livre de recettes d'Anne)* :\n\n";
            if (currentGroceryViewMode === 'by-aisle') {
                const grouped = groupGroceryItemsByAisle(itemsToShare);
                textToShare += grouped.map(({ aisle, items }) =>
                    `${aisle.emoji} *${aisle.label}*\n` + items.map(it => `▫️ ${it.text}`).join('\n')
                ).join('\n\n');
            } else {
                textToShare += itemsToShare.map(item => `▫️ ${item.text}`).join('\n');
            }

            if (navigator.share) {
                navigator.share({
                    title: "Ma Liste de Courses",
                    text: textToShare
                }).catch(() => { });
            } else {
                navigator.clipboard.writeText(textToShare).then(() => {
                    showToast("Liste copiée dans le presse-papier ! Vous pouvez la coller dans WhatsApp ou SMS.", "success");
                }).catch(() => {
                    showToast("Impossible de copier automatiquement.", "error");
                });
            }
        });
    }
}

function openGroceryModal() {
    const modal = document.getElementById('groceryModal');
    if (!modal) return;
    renderGroceryListItems();
    modal.classList.remove('hidden');
    syncBodyModalLock();
}

function closeGroceryModal() {
    const modal = document.getElementById('groceryModal');
    if (modal) modal.classList.add('hidden');
    syncBodyModalLock();
}

function createGroceryItemElement(item, showRecipeTag) {
    const li = document.createElement('li');
    li.className = `grocery-item ${item.checked ? 'checked' : ''}`;
    const safeId = escapeHtml(item.id);
    const safeText = escapeHtml(item.text);
    const mergedBadgeHtml = item.mergedCount > 1
        ? `<span class="grocery-merged-badge" title="Quantité additionnée depuis ${item.mergedCount} recettes">Fusionné ×${item.mergedCount}</span>`
        : '';
    const recipeTagHtml = (showRecipeTag && item.recipeTitle)
        ? `<span class="grocery-item-recipe">${escapeHtml(item.recipeTitle)}</span>`
        : '';

    li.innerHTML = `
        <label class="grocery-item-left" for="g_chk_${safeId}">
            <input type="checkbox" id="g_chk_${safeId}" ${item.checked ? 'checked' : ''}>
            <span class="grocery-item-text-wrap">
                <span class="grocery-text">${safeText} ${mergedBadgeHtml}</span>
                ${recipeTagHtml}
            </span>
        </label>
        <button type="button" class="grocery-delete-btn" title="Supprimer cet article" aria-label="Supprimer cet article">
            <i class="fa-solid fa-trash-can"></i>
        </button>
    `;

    const chk = li.querySelector('input[type="checkbox"]');
    chk.addEventListener('change', () => {
        item.checked = chk.checked;
        saveGroceryToStorage();
    });

    const delBtn = li.querySelector('.grocery-delete-btn');
    delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        groceryList = groceryList.filter(i => i.id !== item.id);
        saveGroceryToStorage();
    });

    return li;
}

function renderGroceryListItems() {
    const listElem = document.getElementById('groceryListItems');
    const checkedListElem = document.getElementById('groceryCheckedItems');
    const basketSection = document.getElementById('groceryBasketSection');
    const basketCount = document.getElementById('groceryBasketCount');
    const progressBox = document.getElementById('groceryProgressBox');
    const progressLabel = document.getElementById('groceryProgressLabel');
    const progressPct = document.getElementById('groceryProgressPct');
    const progressFill = document.getElementById('groceryProgressBarFill');
    const emptyState = document.getElementById('groceryEmptyState');
    if (!listElem) return;

    setGroceryViewMode(currentGroceryViewMode, false);

    listElem.innerHTML = '';
    if (checkedListElem) checkedListElem.innerHTML = '';

    if (groceryList.length === 0) {
        if (emptyState) emptyState.classList.remove('hidden');
        if (progressBox) progressBox.classList.add('hidden');
        if (basketSection) basketSection.classList.add('hidden');
        return;
    }

    if (emptyState) emptyState.classList.add('hidden');

    const uncheckedItems = groceryList.filter(item => !item.checked);
    const checkedItems = groceryList.filter(item => item.checked);

    // Barre de progression courses
    const total = groceryList.length;
    const done = checkedItems.length;
    const pct = Math.round((done / total) * 100);
    if (progressBox) progressBox.classList.remove('hidden');
    if (progressLabel) progressLabel.textContent = `${done} / ${total} dans le panier`;
    if (progressPct) progressPct.textContent = `${pct} %`;
    if (progressFill) progressFill.style.width = `${pct}%`;

    // Articles restants à acheter
    if (currentGroceryViewMode === 'by-aisle') {
        const groupedByAisle = groupGroceryItemsByAisle(uncheckedItems);
        groupedByAisle.forEach(({ aisle, items }) => {
            const headerLi = document.createElement('li');
            headerLi.className = 'grocery-group-header aisle-header';
            headerLi.innerHTML = `<span class="aisle-emoji" aria-hidden="true">${escapeHtml(aisle.emoji)}</span> <span>${escapeHtml(aisle.label)}</span> <span class="aisle-count-pill">${items.length}</span>`;
            listElem.appendChild(headerLi);

            items.forEach(item => {
                listElem.appendChild(createGroceryItemElement(item, true));
            });
        });
    } else if (currentGroceryViewMode === 'by-recipe') {
        const grouped = new Map();
        uncheckedItems.forEach(item => {
            const groupName = (item.recipeTitle && String(item.recipeTitle).trim()) || 'Ajouts manuels';
            if (!grouped.has(groupName)) grouped.set(groupName, []);
            grouped.get(groupName).push(item);
        });

        grouped.forEach((items, groupName) => {
            const headerLi = document.createElement('li');
            headerLi.className = 'grocery-group-header';
            const iconClass = groupName === 'Ajouts manuels' ? 'fa-pen-to-square' : 'fa-book-open';
            headerLi.innerHTML = `<i class="fa-solid ${iconClass}"></i> <span>${escapeHtml(groupName)}</span>`;
            listElem.appendChild(headerLi);

            items.forEach(item => {
                listElem.appendChild(createGroceryItemElement(item, false));
            });
        });
    } else {
        uncheckedItems.forEach(item => {
            listElem.appendChild(createGroceryItemElement(item, true));
        });
    }

    // Section « Dans le panier » (articles cochés)
    if (basketSection && checkedListElem) {
        if (checkedItems.length > 0) {
            basketSection.classList.remove('hidden');
            if (basketCount) basketCount.textContent = String(checkedItems.length);
            checkedItems.forEach(item => {
                checkedListElem.appendChild(createGroceryItemElement(item, true));
            });
        } else {
            basketSection.classList.add('hidden');
            if (basketCount) basketCount.textContent = '0';
        }
    }
}

function addRecipeIngredientsToGrocery(recipe, portions, basePortions) {
    if (!recipe || !recipe.content) {
        showToast("Aucun ingrédient textuel à ajouter pour cette recette.", "info");
        return;
    }

    const { ingredients } = parseRecipeContentIntoStructured(recipe.content);
    if (!ingredients || ingredients.length === 0) {
        showToast("Aucun ingrédient repéré dans le texte.", "info");
        return;
    }

    const existingUnchecked = new Set(
        groceryList
            .filter(i => !i.checked)
            .map(i => normalizeSuggestionToken(i.text))
    );

    let addedCount = 0;
    let skippedCount = 0;
    ingredients.forEach((ing, idx) => {
        const scaledText = scaleIngredientAmount(ing, portions, basePortions);
        const norm = normalizeSuggestionToken(scaledText);
        if (norm && existingUnchecked.has(norm)) {
            skippedCount++;
            return;
        }
        if (norm) existingUnchecked.add(norm);
        groceryList.push({
            id: 'g_' + Date.now() + '_' + idx + '_' + Math.random().toString(36).substring(2, 6),
            text: scaledText,
            checked: false,
            recipeTitle: recipe.title
        });
        addedCount++;
    });

    if (addedCount > 0) {
        saveGroceryToStorage();
        const extra = skippedCount > 0 ? ` (${skippedCount} déjà présent${skippedCount > 1 ? 's' : ''})` : '';
        showToast(`${addedCount} ingrédient(s) ajouté(s) à votre liste de courses${extra} !`, "success");
    } else {
        showToast("Tous les ingrédients de cette recette sont déjà dans votre liste de courses.", "info");
    }
}

/* --- 11.4 MODE CUISINE PLEIN ÉCRAN (COOK MODE & WAKE LOCK) --- */
function ensureCookAudioUnlocked() {
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        if (!cookAudioCtx || cookAudioCtx.state === 'closed') {
            cookAudioCtx = new AudioCtx();
        }
        if (cookAudioCtx.state === 'suspended') {
            cookAudioCtx.resume().catch(() => { });
        }
        return cookAudioCtx;
    } catch {
        return null;
    }
}

function closeCookAudioContext() {
    if (cookAudioCtx) {
        try {
            if (cookAudioCtx.state !== 'closed') {
                cookAudioCtx.close().catch(() => { });
            }
        } catch { }
        cookAudioCtx = null;
    }
}

function getStoredCookFontSize() {
    const defaultSize = (typeof window !== 'undefined' && window.innerWidth <= 860) ? 22 : 26;
    try {
        const raw = parseInt(localStorage.getItem(COOK_FONT_SIZE_KEY) || '', 10);
        if (Number.isFinite(raw) && raw >= 16 && raw <= 34) {
            return raw;
        }
    } catch { }
    return defaultSize;
}

function applyCookFontSize(size, persist = true) {
    const clamped = Math.max(16, Math.min(34, Math.round(Number(size) || 22)));
    const overlay = document.getElementById('cookModeOverlay');
    if (overlay) {
        overlay.style.setProperty('--cook-step-font-size', `${clamped}px`);
    }
    if (persist) {
        try {
            localStorage.setItem(COOK_FONT_SIZE_KEY, String(clamped));
        } catch { }
    }
    const decBtn = document.getElementById('cookFontDecBtn');
    const incBtn = document.getElementById('cookFontIncBtn');
    if (decBtn) decBtn.disabled = clamped <= 16;
    if (incBtn) incBtn.disabled = clamped >= 34;
    return clamped;
}

function setCookMobileTab(tab) {
    const safeTab = tab === 'ingredients' ? 'ingredients' : 'steps';
    currentCookMobileTab = safeTab;
    const overlay = document.getElementById('cookModeOverlay');
    const ingBtn = document.getElementById('cookTabIngBtn');
    const stepBtn = document.getElementById('cookTabStepBtn');

    if (overlay) {
        overlay.classList.toggle('mob-tab-step', safeTab === 'steps');
        overlay.classList.toggle('mob-tab-ing', safeTab === 'ingredients');
    }
    if (ingBtn) {
        const active = safeTab === 'ingredients';
        ingBtn.classList.toggle('active', active);
        ingBtn.setAttribute('aria-selected', active ? 'true' : 'false');
    }
    if (stepBtn) {
        const active = safeTab === 'steps';
        stepBtn.classList.toggle('active', active);
        stepBtn.setAttribute('aria-selected', active ? 'true' : 'false');
    }
}

function updateCookIngredientsTabLabel() {
    const labelEl = document.getElementById('cookTabIngLabel');
    const listEl = document.getElementById('cookIngredientsChecklist');
    if (!labelEl || !listEl) return;
    const checkboxes = listEl.querySelectorAll('input[type="checkbox"]');
    const total = checkboxes.length;
    if (total === 0) {
        labelEl.textContent = 'Ingrédients';
        return;
    }
    let checked = 0;
    checkboxes.forEach(c => { if (c.checked) checked++; });
    labelEl.textContent = `Ingrédients (${checked}/${total})`;
}

function updateCookTimerTogglePill() {
    const timerToggleBtn = document.getElementById('cookTimerToggleBtn');
    const timerWidget = document.getElementById('cookTimerWidget');
    if (!timerToggleBtn) return;

    const widgetHidden = Boolean(timerWidget && timerWidget.classList.contains('hidden'));
    const showLivePill = widgetHidden && (isCookTimerRunning || (cookTimerEngaged && cookTimerSecondsLeft > 0));

    if (showLivePill) {
        const mins = Math.floor(cookTimerSecondsLeft / 60);
        const secs = cookTimerSecondsLeft % 60;
        const formatted = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
        timerToggleBtn.classList.add('cook-timer-live-pill');
        timerToggleBtn.innerHTML = `<i class="fa-solid fa-stopwatch"></i> <span>${formatted}</span>`;
    } else {
        timerToggleBtn.classList.remove('cook-timer-live-pill');
        timerToggleBtn.innerHTML = '<i class="fa-solid fa-stopwatch"></i> <span class="hide-mobile">Minuteur</span>';
    }
}

function setupCookMode() {
    const exitBtn = document.getElementById('exitCookModeBtn');
    const prevBtn = document.getElementById('cookPrevStepBtn');
    const nextBtn = document.getElementById('cookNextStepBtn');
    const timerToggleBtn = document.getElementById('cookTimerToggleBtn');
    const timerStartBtn = document.getElementById('cookTimerStartBtn');
    const timerResetBtn = document.getElementById('cookTimerResetBtn');
    const timerWidget = document.getElementById('cookTimerWidget');
    const timerPresets = document.querySelectorAll('.timer-preset-btn');
    const fontDecBtn = document.getElementById('cookFontDecBtn');
    const fontIncBtn = document.getElementById('cookFontIncBtn');
    const tabIngBtn = document.getElementById('cookTabIngBtn');
    const tabStepBtn = document.getElementById('cookTabStepBtn');
    const detectedTimerBtn = document.getElementById('cookDetectedTimerBtn');
    const stepsPane = document.querySelector('#cookModeOverlay .cook-steps-pane');

    applyCookFontSize(getStoredCookFontSize(), false);

    if (fontDecBtn) {
        fontDecBtn.addEventListener('click', () => {
            applyCookFontSize(getStoredCookFontSize() - 2, true);
        });
    }

    if (fontIncBtn) {
        fontIncBtn.addEventListener('click', () => {
            applyCookFontSize(getStoredCookFontSize() + 2, true);
        });
    }

    if (tabIngBtn) {
        tabIngBtn.addEventListener('click', () => setCookMobileTab('ingredients'));
    }

    if (tabStepBtn) {
        tabStepBtn.addEventListener('click', () => setCookMobileTab('steps'));
    }

    if (detectedTimerBtn) {
        detectedTimerBtn.addEventListener('click', () => {
            if (!currentCookDetectedMinutes) return;
            ensureCookAudioUnlocked();
            const secs = Math.min(5999, currentCookDetectedMinutes * 60);
            pauseCookTimer();
            cookTimerSecondsLeft = secs;
            cookTimerTotalSeconds = secs;
            cookTimerEngaged = true;
            if (timerWidget) timerWidget.classList.remove('hidden');
            renderTimerDigits();
            startCookTimer();
            showToast(`Minuteur lancé pour ${formatDurationMinutes(currentCookDetectedMinutes)} !`, 'info');
        });
    }

    // Swipe tactile gauche/droite sur le panneau d'étapes
    if (stepsPane) {
        let cookTouchStartX = 0;
        let cookTouchStartY = 0;
        stepsPane.addEventListener('touchstart', (e) => {
            if (e.touches && e.touches.length === 1) {
                cookTouchStartX = e.touches[0].clientX;
                cookTouchStartY = e.touches[0].clientY;
            }
        }, { passive: true });
        stepsPane.addEventListener('touchend', (e) => {
            if (!e.changedTouches || e.changedTouches.length !== 1) return;
            const dx = e.changedTouches[0].clientX - cookTouchStartX;
            const dy = e.changedTouches[0].clientY - cookTouchStartY;
            if (Math.abs(dx) >= 50 && Math.abs(dx) > Math.abs(dy) * 1.3) {
                if (dx < 0) {
                    if (currentCookStepIndex < activeCookSteps.length - 1) {
                        currentCookStepIndex++;
                        updateCookStepView();
                    }
                } else if (dx > 0) {
                    if (currentCookStepIndex > 0) {
                        currentCookStepIndex--;
                        updateCookStepView();
                    }
                }
            }
        }, { passive: true });
    }

    if (exitBtn) exitBtn.addEventListener('click', exitCookMode);

    if (prevBtn) {
        prevBtn.addEventListener('click', () => {
            if (currentCookStepIndex > 0) {
                currentCookStepIndex--;
                updateCookStepView();
            }
        });
    }

    if (nextBtn) {
        nextBtn.addEventListener('click', () => {
            if (currentCookStepIndex < activeCookSteps.length - 1) {
                currentCookStepIndex++;
                updateCookStepView();
            } else {
                showToast("🎉 Recette terminée ! Bon appétit !", "success");
                exitCookMode();
            }
        });
    }

    // Minuteur
    if (timerToggleBtn && timerWidget) {
        timerToggleBtn.addEventListener('click', () => {
            timerWidget.classList.toggle('hidden');
            updateCookTimerTogglePill();
        });
    }

    if (timerStartBtn) {
        timerStartBtn.addEventListener('click', () => {
            ensureCookAudioUnlocked();
            if (isCookTimerRunning) {
                pauseCookTimer();
            } else {
                startCookTimer();
            }
        });
    }

    if (timerResetBtn) {
        timerResetBtn.addEventListener('click', () => {
            resetCookTimer(0);
        });
    }

    // Les boutons +1m / +3m / +5m / +10m additionnent réellement du temps au minuteur
    timerPresets.forEach(btn => {
        btn.addEventListener('click', () => {
            ensureCookAudioUnlocked();
            const mins = parseInt(btn.dataset.minutes, 10) || 1;
            cookTimerSecondsLeft = Math.min(5999, cookTimerSecondsLeft + mins * 60);
            if (!isCookTimerRunning) {
                cookTimerTotalSeconds = cookTimerSecondsLeft;
            } else if (cookTimerTotalSeconds < cookTimerSecondsLeft) {
                cookTimerTotalSeconds = cookTimerSecondsLeft;
            }
            renderTimerDigits();
            if (!isCookTimerRunning && timerStartBtn) {
                timerStartBtn.innerHTML = '<i class="fa-solid fa-play"></i> Démarrer';
            }
        });
    });

    // Ré-acquérir automatiquement le WakeLock quand l'onglet redevient visible en Mode Cuisine
    document.addEventListener('visibilitychange', () => {
        const overlay = document.getElementById('cookModeOverlay');
        if (document.visibilityState === 'visible' && overlay && !overlay.classList.contains('hidden')) {
            requestWakeLock();
        }
    });

    // Raccourcis clavier en mode cuisine (Échap est géré de façon centralisée dans setupNavigationAndModals)
    window.addEventListener('keydown', (e) => {
        const overlay = document.getElementById('cookModeOverlay');
        if (!overlay || overlay.classList.contains('hidden')) return;
        const lightbox = document.getElementById('photoLightboxModal');
        if (lightbox && !lightbox.classList.contains('hidden')) return;

        const activeTag = document.activeElement?.tagName;
        const isInteractiveFocused = ['INPUT', 'BUTTON', 'TEXTAREA', 'SELECT', 'A', 'LABEL'].includes(activeTag);

        if (e.key === 'ArrowRight') {
            e.preventDefault();
            if (nextBtn) nextBtn.click();
        } else if (e.key === ' ' && !isInteractiveFocused) {
            e.preventDefault();
            if (nextBtn) nextBtn.click();
        } else if (e.key === 'ArrowLeft') {
            e.preventDefault();
            if (prevBtn) prevBtn.click();
        }
    });
}

async function requestWakeLock() {
    try {
        if ('wakeLock' in navigator) {
            if (cookWakeLock !== null) {
                try { await cookWakeLock.release(); } catch { }
                cookWakeLock = null;
            }
            cookWakeLock = await navigator.wakeLock.request('screen');
            const pill = document.getElementById('wakeLockStatus');
            if (pill) {
                pill.style.display = 'inline-flex';
                pill.innerHTML = '<i class="fa-solid fa-sun"></i> Écran éveillé';
            }
            cookWakeLock.addEventListener('release', () => {
                if (pill) pill.style.display = 'none';
            });
        }
    } catch (err) {
        console.warn("WakeLock non disponible ou refusé:", err);
    }
}

function releaseWakeLock() {
    if (cookWakeLock !== null) {
        try {
            cookWakeLock.release();
        } catch (e) { }
        cookWakeLock = null;
    }
}

function startCookMode(recipe, portions) {
    activeCookRecipe = recipe;
    const overlay = document.getElementById('cookModeOverlay');
    const titleElem = document.getElementById('cookRecipeTitle');
    const portionsBadge = document.getElementById('cookPortionsBadge');
    const ingredientsListElem = document.getElementById('cookIngredientsChecklist');

    if (!overlay) return;

    const isPlaceholderScanText = recipe.content && /^Recette conservée au format scan manuscrit/i.test(recipe.content.trim());
    const effectiveContent = isPlaceholderScanText ? '' : (recipe.content || '');
    const { basePortions, ingredients, instructions } = parseRecipeContentIntoStructured(effectiveContent);
    const safePortions = (typeof portions === 'number' && portions >= 1) ? portions : (basePortions || 4);

    if (titleElem) titleElem.textContent = recipe.title;
    if (portionsBadge) portionsBadge.textContent = `${safePortions} pers.`;

    // Charger les ingrédients (échappés contre XSS)
    if (ingredientsListElem) {
        ingredientsListElem.innerHTML = '';
        if (ingredients.length > 0) {
            ingredients.forEach((ing, idx) => {
                const scaledText = escapeHtml(scaleIngredientAmount(ing, safePortions, basePortions));
                const li = document.createElement('li');
                li.className = 'cook-check-item';
                li.innerHTML = `
                    <input type="checkbox" id="cook_ing_${idx}">
                    <label for="cook_ing_${idx}" style="cursor:pointer; flex:1;">${scaledText}</label>
                `;
                const chk = li.querySelector('input[type="checkbox"]');
                chk.addEventListener('change', () => {
                    li.classList.toggle('done', chk.checked);
                    updateCookIngredientsTabLabel();
                });
                ingredientsListElem.appendChild(li);
            });
        } else {
            ingredientsListElem.innerHTML = '<li style="color:var(--text-muted); font-size:0.88rem;">Aucun ingrédient textuel répertorié.</li>';
        }
    }
    updateCookIngredientsTabLabel();

    // Charger les étapes ou les pages de scan manuscrit si la recette n'a pas de texte
    const scanImages = getRecipeImages(recipe).map(u => normalizeSafeImageUrl(u)).filter(Boolean);
    if (instructions && instructions.length > 0) {
        activeCookScanPages = [];
        activeCookSteps = instructions;
    } else if (!effectiveContent.trim() && scanImages.length > 0) {
        activeCookScanPages = scanImages;
        activeCookSteps = scanImages.map((_, idx) =>
            scanImages.length > 1
                ? `Page manuscrite ${idx + 1} sur ${scanImages.length}`
                : "Recette manuscrite scannée"
        );
    } else {
        activeCookScanPages = [];
        activeCookSteps = ["Préparer la recette selon vos ingrédients et vos notes."];
    }
    currentCookStepIndex = 0;

    // Appliquer la taille de texte sauvegardée, onglet mobile par défaut « Étapes » et minuteur propre
    applyCookFontSize(getStoredCookFontSize(), false);
    setCookMobileTab('steps');
    resetCookTimer(300);

    updateCookStepView();
    requestWakeLock();

    overlay.classList.remove('hidden');
    syncBodyModalLock();
}

function updateCookStepView() {
    const stepTextElem = document.getElementById('cookStepText');
    const stepBox = stepTextElem ? stepTextElem.closest('.cook-step-content-box') : null;
    const trackerElem = document.getElementById('cookStepIndexDisplay');
    const progressBar = document.getElementById('cookStepProgressBar');
    const prevBtn = document.getElementById('cookPrevStepBtn');
    const nextBtn = document.getElementById('cookNextStepBtn');
    const stepTabLabel = document.getElementById('cookTabStepLabel');
    const detectedTimerBtn = document.getElementById('cookDetectedTimerBtn');
    const detectedTimerLabel = document.getElementById('cookDetectedTimerLabel');

    const totalSteps = activeCookSteps.length;
    const currentStep = activeCookSteps[currentCookStepIndex] || "";
    const activeScanImgUrl = activeCookScanPages[currentCookStepIndex] || '';

    if (stepTextElem) {
        stepTextElem.textContent = currentStep;
        stepTextElem.style.display = activeScanImgUrl ? 'none' : '';
    }

    if (stepBox) {
        let fallbackImg = stepBox.querySelector('.cook-scan-fallback-img');
        if (activeScanImgUrl) {
            if (!fallbackImg) {
                fallbackImg = document.createElement('img');
                fallbackImg.className = 'cook-scan-fallback-img';
                fallbackImg.style.cursor = 'zoom-in';
                fallbackImg.title = 'Toucher pour agrandir en plein écran';
                fallbackImg.addEventListener('click', () => {
                    openPhotoLightbox(activeCookScanPages, currentCookStepIndex, activeCookRecipe?.title || '');
                });
                stepBox.appendChild(fallbackImg);
            }
            fallbackImg.src = activeScanImgUrl;
            fallbackImg.alt = `${activeCookRecipe?.title || 'Recette'} - Page ${currentCookStepIndex + 1}`;
            fallbackImg.classList.remove('hidden');
        } else if (fallbackImg) {
            fallbackImg.remove();
        }
    }

    if (trackerElem) {
        trackerElem.textContent = activeScanImgUrl
            ? `Page ${currentCookStepIndex + 1} sur ${totalSteps}`
            : `Étape ${currentCookStepIndex + 1} sur ${totalSteps}`;
    }

    if (stepTabLabel) {
        stepTabLabel.textContent = activeScanImgUrl
            ? `Page ${currentCookStepIndex + 1}/${totalSteps}`
            : `Étape ${currentCookStepIndex + 1}/${totalSteps}`;
    }

    // Détection automatique d'une durée explicite dans l'étape active
    const detectedMins = activeScanImgUrl ? null : detectStepDurationMinutes(currentStep);
    currentCookDetectedMinutes = detectedMins;
    if (detectedTimerBtn) {
        if (detectedMins !== null) {
            if (detectedTimerLabel) {
                detectedTimerLabel.textContent = `Lancer ${formatDurationMinutes(detectedMins)}`;
            }
            detectedTimerBtn.classList.remove('hidden');
        } else {
            detectedTimerBtn.classList.add('hidden');
        }
    }

    if (progressBar) {
        const pct = Math.round(((currentCookStepIndex + 1) / totalSteps) * 100);
        progressBar.style.width = `${pct}%`;
    }

    if (prevBtn) {
        prevBtn.disabled = currentCookStepIndex === 0;
        prevBtn.style.opacity = currentCookStepIndex === 0 ? '0.35' : '1';
    }

    if (nextBtn) {
        if (currentCookStepIndex === totalSteps - 1) {
            nextBtn.innerHTML = '<i class="fa-solid fa-circle-check"></i> Terminer';
        } else {
            nextBtn.innerHTML = 'Suivant <i class="fa-solid fa-arrow-right"></i>';
        }
    }
}

function exitCookMode() {
    const overlay = document.getElementById('cookModeOverlay');
    if (overlay) overlay.classList.add('hidden');
    document.body.style.overflow = '';
    releaseWakeLock();
    pauseCookTimer();
    clearTimeout(cookTimerFlashTimeout);
    document.getElementById('cookTimerWidget')?.classList.remove('cook-timer-flash');
    closeCookAudioContext();
    syncBodyModalLock();
}

function startCookTimer() {
    const timerStartBtn = document.getElementById('cookTimerStartBtn');
    if (isCookTimerRunning) return;

    if (cookTimerSecondsLeft <= 0) {
        showToast("Ajoutez d'abord du temps (+1m, +3m, +5m, +10m) avant de lancer le minuteur.", "info");
        return;
    }

    ensureCookAudioUnlocked();
    if (cookTimerTotalSeconds < cookTimerSecondsLeft || cookTimerTotalSeconds <= 0) {
        cookTimerTotalSeconds = cookTimerSecondsLeft;
    }
    cookTimerEngaged = true;
    isCookTimerRunning = true;
    if (timerStartBtn) timerStartBtn.innerHTML = '<i class="fa-solid fa-pause"></i> Pause';
    renderTimerDigits();

    cookTimerInterval = setInterval(() => {
        if (cookTimerSecondsLeft > 1) {
            cookTimerSecondsLeft--;
            renderTimerDigits();
        } else {
            cookTimerSecondsLeft = 0;
            pauseCookTimer();
            renderTimerDigits();
            const btn = document.getElementById('cookTimerStartBtn');
            if (btn) btn.innerHTML = '<i class="fa-solid fa-play"></i> Démarrer';
            playTimerSoundAlert();
            if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
                try { navigator.vibrate([200, 100, 200]); } catch { }
            }
            const widget = document.getElementById('cookTimerWidget');
            if (widget) {
                widget.classList.remove('cook-timer-flash');
                void widget.offsetWidth;
                widget.classList.add('cook-timer-flash');
                clearTimeout(cookTimerFlashTimeout);
                cookTimerFlashTimeout = setTimeout(() => {
                    widget.classList.remove('cook-timer-flash');
                }, 1800);
            }
            showToast("⏰ Minuteur terminé !", "success");
        }
    }, 1000);
}

function pauseCookTimer() {
    isCookTimerRunning = false;
    clearInterval(cookTimerInterval);
    const timerStartBtn = document.getElementById('cookTimerStartBtn');
    if (timerStartBtn) {
        timerStartBtn.innerHTML = cookTimerSecondsLeft > 0
            ? '<i class="fa-solid fa-play"></i> Reprendre'
            : '<i class="fa-solid fa-play"></i> Démarrer';
    }
    updateCookTimerTogglePill();
}

function resetCookTimer(seconds = 300) {
    pauseCookTimer();
    clearTimeout(cookTimerFlashTimeout);
    document.getElementById('cookTimerWidget')?.classList.remove('cook-timer-flash');
    cookTimerSecondsLeft = Math.max(0, seconds);
    cookTimerTotalSeconds = Math.max(0, seconds);
    cookTimerEngaged = false;
    renderTimerDigits();
    const timerStartBtn = document.getElementById('cookTimerStartBtn');
    if (timerStartBtn) timerStartBtn.innerHTML = '<i class="fa-solid fa-play"></i> Démarrer';
}

function renderTimerDigits() {
    const display = document.getElementById('cookTimerDisplay');
    const ring = document.getElementById('cookTimerRing');
    const widget = document.getElementById('cookTimerWidget');

    if (display) {
        const mins = Math.floor(cookTimerSecondsLeft / 60);
        const secs = cookTimerSecondsLeft % 60;
        display.textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }

    const isWarning = cookTimerSecondsLeft > 0 && cookTimerSecondsLeft <= 30;
    if (ring) {
        let dashoffset = 0;
        if (cookTimerSecondsLeft <= 0 && cookTimerEngaged) {
            dashoffset = COOK_TIMER_RING_CIRCUMFERENCE;
        } else if (cookTimerTotalSeconds > 0 && cookTimerSecondsLeft > 0) {
            const ratio = Math.max(0, Math.min(1, cookTimerSecondsLeft / cookTimerTotalSeconds));
            dashoffset = COOK_TIMER_RING_CIRCUMFERENCE * (1 - ratio);
        } else {
            dashoffset = 0;
        }
        ring.style.strokeDashoffset = dashoffset.toFixed(2);
        ring.classList.toggle('is-warning', isWarning);
    }

    if (widget) {
        widget.classList.toggle('is-warning', isWarning);
    }

    updateCookTimerTogglePill();
}

function playTimerSoundAlert() {
    try {
        const audioCtx = ensureCookAudioUnlocked();
        if (!audioCtx) return;
        const now = audioCtx.currentTime;
        // Triple bip doux et audible sur smartphone
        [0, 0.35, 0.7].forEach(delay => {
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            osc.connect(gain);
            gain.connect(audioCtx.destination);
            osc.frequency.setValueAtTime(587.33, now + delay); // Ré
            gain.gain.setValueAtTime(0.3, now + delay);
            gain.gain.exponentialRampToValueAtTime(0.01, now + delay + 0.28);
            osc.start(now + delay);
            osc.stop(now + delay + 0.3);
        });
    } catch (e) { }
}
/* ============================================================ */
/* 12. SUGGESTIONS IA PERSONNALISÉES SELON LE CARNET ("POUR ANNE") */
/* ============================================================ */
const TECHNICAL_KEYWORD_STOPWORDS = new Set([
    'scan', 'manuscrit', 'manuscrite', 'scan manuscrit', 'pages', 'page', 'config', 'ia', 'photo', 'ocr',
    'recette', 'recette web', 'idee ia', 'marmiton', '750g', 'cuisineaz', 'chefclub', 'journaldesfemmes',
    'ptitchef', 'hervecuisine', 'ricardocuisine', 'cookeo'
]);

function normalizeSuggestionToken(str) {
    return String(str || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim();
}

function getCleanRecipeKeywords(recipe) {
    if (!recipe || !Array.isArray(recipe.keywords)) return [];
    return recipe.keywords
        .map(k => String(k || '').trim())
        .filter(k => k && !TECHNICAL_KEYWORD_STOPWORDS.has(normalizeSuggestionToken(k)) && !/^\d+\s*pages?$/i.test(k));
}

/**
 * Construit le profil culinaire d'Anne à partir des recettes déjà enregistrées dans le carnet
 */
function buildAnneCulinaryProfile(preferredType = 'auto', anchorRecipe = null) {
    const counts = { entree: 0, plat: 0, dessert: 0, boisson: 0 };
    const keywordFreq = new Map();
    const favoriteTitles = [];
    const existingTitles = [];

    for (const r of currentRecipes) {
        if (counts[r.type] !== undefined) counts[r.type]++;
        if (r.title) existingTitles.push(r.title.trim());
        if (favoriteRecipeIds.has(String(r.id)) && r.title) {
            favoriteTitles.push(r.title.trim());
        }
        const cleanKws = getCleanRecipeKeywords(r);
        for (const kw of cleanKws) {
            const norm = normalizeSuggestionToken(kw);
            if (!norm) continue;
            const entry = keywordFreq.get(norm) || { label: kw, count: 0 };
            entry.count += favoriteRecipeIds.has(String(r.id)) ? 2 : 1;
            keywordFreq.set(norm, entry);
        }
    }

    let dominantType = 'plat';
    let maxCount = -1;
    for (const [typeKey, countVal] of Object.entries(counts)) {
        if (countVal > maxCount) {
            maxCount = countVal;
            dominantType = typeKey;
        }
    }

    const effectiveType = (preferredType && preferredType !== 'auto')
        ? preferredType
        : (anchorRecipe && counts[anchorRecipe.type] !== undefined ? anchorRecipe.type : dominantType);

    const topKeywords = Array.from(keywordFreq.values())
        .sort((a, b) => b.count - a.count)
        .slice(0, 12)
        .map(item => item.label);

    // Sélectionner jusqu'à 12 recettes représentatives pour guider Gemini
    const picked = [];
    const seenIds = new Set();
    const pushIfNew = (r) => {
        if (!r || seenIds.has(String(r.id)) || picked.length >= 12) return;
        seenIds.add(String(r.id));
        picked.push({
            title: r.title,
            type: r.type,
            keywords: getCleanRecipeKeywords(r).slice(0, 5)
        });
    };

    if (anchorRecipe) pushIfNew(anchorRecipe);
    currentRecipes.filter(r => favoriteRecipeIds.has(String(r.id)) && r.type === effectiveType).forEach(pushIfNew);
    currentRecipes.filter(r => r.type === effectiveType).forEach(pushIfNew);
    currentRecipes.filter(r => favoriteRecipeIds.has(String(r.id))).forEach(pushIfNew);
    currentRecipes.forEach(pushIfNew);

    return {
        totalCount: currentRecipes.length,
        counts,
        dominantType,
        preferredType: preferredType || 'auto',
        effectiveType,
        topKeywords,
        favoriteTitles: favoriteTitles.slice(0, 10),
        existingTitles: existingTitles.slice(0, 60),
        sampleRecipes: picked,
        anchorRecipe: anchorRecipe ? {
            title: anchorRecipe.title,
            type: anchorRecipe.type,
            keywords: getCleanRecipeKeywords(anchorRecipe).slice(0, 6)
        } : null
    };
}

/**
 * Trouve les recettes les plus proches déjà enregistrées dans le carnet d'Anne
 */
function findRelatedLocalRecipes(recipe, maxCount = 3) {
    if (!recipe || currentRecipes.length <= 1) return [];

    const sourceKeywords = new Set(getCleanRecipeKeywords(recipe).map(normalizeSuggestionToken));
    const sourceWords = new Set(
        normalizeSuggestionToken(recipe.title)
            .split(/[^a-z0-9]+/)
            .filter(w => w.length >= 4)
    );

    const scored = [];
    for (const candidate of currentRecipes) {
        if (String(candidate.id) === String(recipe.id)) continue;
        let score = 0;
        if (candidate.type === recipe.type) score += 3;

        const candKeywords = getCleanRecipeKeywords(candidate).map(normalizeSuggestionToken);
        for (const kw of candKeywords) {
            if (sourceKeywords.has(kw)) score += 2;
        }

        const candWords = normalizeSuggestionToken(candidate.title)
            .split(/[^a-z0-9]+/)
            .filter(w => w.length >= 4);
        for (const w of candWords) {
            if (sourceWords.has(w)) score += 1.5;
        }

        if (score > 0) {
            scored.push({ recipe: candidate, score });
        }
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, maxCount).map(item => item.recipe);
}

function buildSuggestionsPromptText(profile, cravingText = '') {
    const typeNames = {
        entree: 'Entrée',
        plat: 'Plat principal',
        dessert: 'Dessert',
        boisson: 'Boisson'
    };

    const targetInstruction = profile.preferredType && profile.preferredType !== 'auto'
        ? `Propose UNIQUEMENT des recettes de catégorie "${profile.preferredType}" (${typeNames[profile.preferredType] || profile.preferredType}).`
        : `Appuie-toi en priorité sur les types de recettes les plus présents et appréciés par Anne (catégorie dominante : "${profile.dominantType}" — ${typeNames[profile.dominantType] || profile.dominantType}), tout en restant fidèle à l'esprit de son carnet.`;

    const anchorText = profile.anchorRecipe
        ? `\nRECETTE D'INSPIRATION PRINCIPALE : "${profile.anchorRecipe.title}" (type: ${profile.anchorRecipe.type}, mots-clés: ${(profile.anchorRecipe.keywords || []).join(', ') || 'aucun'}). Propose des variantes créatives ou des recettes cousines dans le même esprit gourmand.`
        : '';

    const cravingBlock = cravingText && cravingText.trim()
        ? `\nENVIE PARTICULIÈRE D'ANNE POUR CETTE SÉLECTION : "${cravingText.trim()}".`
        : '';

    return `Tu es le chef cuisinier personnel d'Anne, spécialiste de la cuisine familiale française gourmande et accessible.
Voici l'analyse du carnet de recettes personnel d'Anne (${profile.totalCount} recettes enregistrées) :
- Répartition par type : Entrées (${profile.counts.entree || 0}), Plats (${profile.counts.plat || 0}), Desserts (${profile.counts.dessert || 0}), Boissons (${profile.counts.boisson || 0})
- Saveurs et mots-clés fréquents : ${(profile.topKeywords || []).join(', ') || 'cuisine familiale variée'}
- Coups de cœur (Favoris) : ${(profile.favoriteTitles || []).join(', ') || 'non précisés'}
- Exemples de recettes du carnet : ${(profile.sampleRecipes || []).map(r => `${r.title} [${r.type}]`).join(' ; ') || 'aucune pour le moment'}${anchorText}${cravingBlock}

CONSIGNE :
${targetInstruction}
Propose exactement 4 NOUVELLES recettes complètes, appétissantes et réalistes, en lien clair avec ce qu'Anne aime déjà cuisiner.
INTERDIT de proposer des titres déjà présents dans son carnet : ${(profile.existingTitles || []).join(' | ') || 'aucun'}.

Réponds STRICTEMENT avec un JSON valide (aucun texte autour) respectant exactement ce format :
{
  "suggestions": [
    {
      "title": "Nom appétissant de la recette",
      "type": "entree" | "plat" | "dessert" | "boisson",
      "servings": 4,
      "prepTime": "30 min",
      "basedOn": "Nom d'une recette du carnet d'Anne ou du type dominant",
      "reason": "Une phrase chaleureuse expliquant pourquoi cette idée va plaire à Anne par rapport à ses recettes enregistrées.",
      "keywords": ["mot-clé 1", "mot-clé 2", "mot-clé 3"],
      "ingredients": ["250 g de ...", "3 œufs"],
      "instructions": ["Étape 1...", "Étape 2..."]
    }
  ]
}`;
}

async function callGeminiSuggestions(apiKey, profile, cravingText = '') {
    if (edgeProxyState.hasServerKey) {
        try {
            const data = await callEdgeProxy({
                action: 'gemini-suggest',
                profile,
                craving: cravingText
            }, 32000);
            if (data && Array.isArray(data.suggestions)) {
                return data.suggestions;
            }
        } catch (err) {
            if (!shouldFallbackFromEdgeError(err, apiKey)) {
                if (err && err.code === 'UNKNOWN_ACTION' && !apiKey) {
                    const outdatedErr = new Error("Action gemini-suggest absente de l'Edge Function Supabase.");
                    outdatedErr.code = 'EDGE_OUTDATED';
                    outdatedErr.status = 501;
                    throw outdatedErr;
                }
                throw err;
            }
            console.warn("Edge gemini-suggest timeout/indisponible, repli clé locale:", err.message);
        }
    }

    if (!apiKey) {
        const err = new Error("Clé Gemini requise.");
        err.status = 401;
        err.code = 'INVALID_KEY';
        throw err;
    }

    const promptText = buildSuggestionsPromptText(profile, cravingText);

    const attemptSuggest = async (models) => {
        let lastError = null;
        let sawNotFound = false;

        for (const model of models) {
            let timer = null;
            try {
                const controller = new AbortController();
                timer = setTimeout(() => controller.abort(), 22000);

                const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
                const response = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    signal: controller.signal,
                    body: JSON.stringify({
                        contents: [{ parts: [{ text: promptText }] }],
                        generationConfig: buildGeminiGenConfig(model, {
                            temperature: 0.7,
                            response_mime_type: "application/json"
                        })
                    })
                });
                clearTimeout(timer);

                if (!response.ok) {
                    const errJson = await response.json().catch(() => ({}));
                    const err = new Error(errJson?.error?.message || `HTTP ${response.status}`);
                    err.status = response.status;
                    if (response.status === 401 || response.status === 403 || response.status === 429) {
                        throw err;
                    }
                    if (response.status === 404) sawNotFound = true;
                    throw err;
                }

                const data = await response.json();
                const textResponse = data.candidates?.[0]?.content?.parts?.[0]?.text;
                if (!textResponse) throw new Error("Réponse vide de Gemini");

                let cleanJsonStr = textResponse.trim();
                if (cleanJsonStr.startsWith('```')) {
                    cleanJsonStr = cleanJsonStr.replace(/^```(json)?\n?/, '').replace(/\n?```$/, '').trim();
                }

                const parsed = JSON.parse(cleanJsonStr);
                const suggestions = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.suggestions) ? parsed.suggestions : []);
                if (suggestions.length === 0) throw new Error("Aucune suggestion générée.");
                promoteWorkingGeminiModel(model);
                return { ok: true, suggestions };
            } catch (err) {
                console.warn(`Échec suggestions Gemini avec ${model}:`, err);
                if (err && (err.status === 401 || err.status === 403 || err.status === 429)) {
                    throw err;
                }
                lastError = err;
            } finally {
                if (timer) clearTimeout(timer);
            }
        }
        return { ok: false, sawNotFound, lastError };
    };

    const models = await getGeminiCandidateModels(apiKey);
    const firstTry = await attemptSuggest(models);
    if (firstTry.ok) return firstTry.suggestions;

    if (firstTry.sawNotFound && !cachedGeminiModels) {
        const refreshed = await fetchAvailableGeminiModels(apiKey);
        const retry = await attemptSuggest(refreshed);
        if (retry.ok) return retry.suggestions;
        if (retry.lastError) throw retry.lastError;
    }

    throw firstTry.lastError || new Error("Impossible de générer des suggestions pour le moment.");
}

function renderSuggestionsProfile(profile) {
    const box = document.getElementById('suggestionsProfileBox');
    if (!box) return;

    const labels = [
        { key: 'entree', label: '🥗 Entrées' },
        { key: 'plat', label: '🍲 Plats' },
        { key: 'dessert', label: '🍰 Desserts' },
        { key: 'boisson', label: '🍹 Boissons' }
    ];

    const chips = labels.map(item => {
        const count = profile.counts[item.key] || 0;
        const isDom = profile.totalCount > 0 && item.key === profile.dominantType;
        return `<span class="profile-stat-chip ${isDom ? 'dominant' : ''}">${item.label} : <strong>${count}</strong></span>`;
    }).join('');

    const kwsText = profile.topKeywords.length > 0
        ? `Saveurs fréquentes : <strong>${escapeHtml(profile.topKeywords.slice(0, 6).join(', '))}</strong>`
        : 'Ajoutez vos premières recettes pour affiner les suggestions !';

    box.innerHTML = `
        <div class="suggestions-profile-header">
            <i class="fa-solid fa-book-open" style="color: var(--accent-soft);"></i>
            <span>Votre carnet (${profile.totalCount} recette${profile.totalCount > 1 ? 's' : ''})</span>
        </div>
        <div class="suggestions-profile-chips">${chips}</div>
        <div style="font-size: 0.82rem; color: var(--text-muted);">${kwsText}</div>
    `;
}

function updateSuggestionsTypePillsUI() {
    document.querySelectorAll('.suggest-type-pill').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.suggestType === suggestionsSelectedType);
    });
}

function updateSuggestionsAnchorChipUI() {
    const chip = document.getElementById('suggestionsAnchorChip');
    const titleEl = document.getElementById('suggestionsAnchorTitle');
    if (!chip || !titleEl) return;

    if (suggestionsAnchorRecipe) {
        titleEl.textContent = suggestionsAnchorRecipe.title;
        chip.classList.remove('hidden');
    } else {
        titleEl.textContent = '';
        chip.classList.add('hidden');
    }
}

async function saveSuggestedRecipeDirectly(item, btnEl) {
    if (!supabaseClient) {
        showToast("Sauvegarde impossible, base de données non connectée.", "error");
        return;
    }

    const originalHtml = btnEl ? btnEl.innerHTML : '';
    if (btnEl) {
        btnEl.disabled = true;
        btnEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Ajout...';
    }

    try {
        const cleanType = ['entree', 'plat', 'dessert', 'boisson'].includes(item.type) ? item.type : 'plat';
        const cleanKeywords = Array.isArray(item.keywords)
            ? item.keywords.map(k => String(k || '').trim()).filter(Boolean)
            : [];
        if (!cleanKeywords.some(k => normalizeSuggestionToken(k).includes('idee'))) {
            cleanKeywords.push('idée ia');
        }

        let autoImageUrl = isSafeHttpImageUrl(item.imageUrl || item.image_url || '') || null;
        if (!autoImageUrl) {
            try {
                const foundPhotos = await searchRecipePhotosOnline(item.title, cleanType, cleanKeywords, 3000);
                if (Array.isArray(foundPhotos) && foundPhotos.length > 0) {
                    autoImageUrl = isSafeHttpImageUrl(foundPhotos[0].fullUrl || foundPhotos[0].thumbUrl) || null;
                }
            } catch { }
        }

        const recipeData = {
            title: String(item.title || 'Nouvelle idée').trim(),
            type: cleanType,
            keywords: cleanKeywords,
            content: formatStructuredRecipeText(item),
            url: null,
            image_url: autoImageUrl
        };

        const { error } = await supabaseClient.from('recipes').insert([recipeData]);
        if (error) throw error;

        if (btnEl) {
            btnEl.innerHTML = '<i class="fa-solid fa-circle-check"></i> Ajoutée au carnet';
            btnEl.classList.remove('primary-btn');
            btnEl.classList.add('ghost-btn');
        }
        await loadRecipes();
        renderSuggestionsProfile(buildAnneCulinaryProfile(suggestionsSelectedType, suggestionsAnchorRecipe));
        showToast(`« ${recipeData.title} » ajoutée à votre carnet !`, "success");
    } catch (err) {
        console.error("Erreur ajout suggestion:", err);
        if (btnEl) {
            btnEl.disabled = false;
            btnEl.innerHTML = originalHtml;
        }
        showToast("Impossible d'ajouter cette recette pour le moment.", "error");
    }
}

function openSuggestedRecipeInForm(item) {
    const suggestionsModal = document.getElementById('suggestionsModal');
    if (suggestionsModal) suggestionsModal.classList.add('hidden');

    resetRecipeForm();
    const mySession = formSessionToken;
    applyAiParsedRecipeToForm(item, [], 0, { defaultKeywords: ['idée ia'] });

    const bannerText = document.getElementById('aiSuccessBannerText');
    if (bannerText) {
        bannerText.textContent = "Idée IA inspirée de vos recettes ! Ajustez-la si besoin puis appuyez sur « Enregistrer la recette ». ";
    }
    const modalTitle = document.getElementById('modalTitle');
    if (modalTitle) {
        modalTitle.textContent = "Personnaliser la recette proposée";
    }

    const recipeModal = document.getElementById('recipeModal');
    if (recipeModal) {
        recipeModal.classList.remove('hidden');
        syncBodyModalLock();
        const scroll = recipeModal.querySelector('.modal-content');
        if (scroll) scroll.scrollTop = 0;
    }

    // Recherche de photo en arrière-plan (best-effort) pour pré-remplir et proposer les choix dans l'onglet Photo
    const cleanType = ['entree', 'plat', 'dessert', 'boisson'].includes(item?.type) ? item.type : 'plat';
    const cleanKeywords = Array.isArray(item?.keywords) ? item.keywords : [];
    if (item && item.title) {
        searchRecipePhotosOnline(item.title, cleanType, cleanKeywords, 4500)
            .then(photos => {
                const modal = document.getElementById('recipeModal');
                if (
                    mySession !== formSessionToken ||
                    !modal ||
                    modal.classList.contains('hidden') ||
                    !Array.isArray(photos) ||
                    photos.length === 0
                ) {
                    return;
                }
                const gridEl = document.getElementById('photoCandidatesGrid');
                if (gridEl) {
                    renderCandidateCardsIntoGrid(gridEl, photos, { replaceExistingCover: false, showSource: true });
                    setPhotoSearchStatus('success', `${photos.length} photo${photos.length > 1 ? 's' : ''} proposée${photos.length > 1 ? 's' : ''} automatiquement — cliquez pour changer.`);
                }
                if (currentRecipeImages.length === 0 && pendingImageBlobs.length === 0) {
                    applyCoverPhotoFromUrl(photos[0].fullUrl, { replaceExistingCover: true, silent: true });
                }
            })
            .catch(() => { });
    }
}

function renderSuggestionsCards(suggestions) {
    const grid = document.getElementById('suggestionsResultsGrid');
    if (!grid) return;

    if (!Array.isArray(suggestions) || suggestions.length === 0) {
        grid.innerHTML = `
            <div class="suggestions-empty-prompt">
                <i class="fa-solid fa-utensils" style="font-size: 2rem; color: var(--accent-soft); margin-bottom: 0.5rem;"></i>
                <p style="margin: 0 0 0.25rem 0; color: var(--text-heading); font-weight: 600;">Prêt à vous inspirer !</p>
                <small>Choisissez un type ou cliquez sur « Proposer 4 idées » pour découvrir des recettes adaptées à votre carnet.</small>
            </div>`;
        return;
    }

    const typeLabels = {
        entree: '🥗 Entrée',
        plat: '🍲 Plat',
        dessert: '🍰 Dessert',
        boisson: '🍹 Boisson'
    };

    grid.innerHTML = '';
    suggestions.forEach((item) => {
        const card = document.createElement('article');
        card.className = 'suggestion-card';

        const safeType = ['entree', 'plat', 'dessert', 'boisson'].includes(item.type) ? item.type : 'plat';
        const ingredientsList = Array.isArray(item.ingredients)
            ? item.ingredients.map(i => `<li>${escapeHtml(i)}</li>`).join('')
            : '';
        const stepsList = Array.isArray(item.instructions)
            ? item.instructions.map(s => `<li>${escapeHtml(s)}</li>`).join('')
            : '';

        card.innerHTML = `
            <div class="suggestion-card-top">
                <span class="recipe-type type-${safeType}">${typeLabels[safeType] || safeType}</span>
                ${item.prepTime ? `<span class="suggestion-time-pill"><i class="fa-regular fa-clock"></i> ${escapeHtml(item.prepTime)}</span>` : ''}
            </div>
            <h3 class="suggestion-card-title">${escapeHtml(item.title || 'Idée recette')}</h3>
            ${item.basedOn ? `<span class="suggestion-link-badge"><i class="fa-solid fa-link"></i> En lien avec : ${escapeHtml(item.basedOn)}</span>` : ''}
            ${item.reason ? `<p class="suggestion-reason">« ${escapeHtml(item.reason)} »</p>` : ''}
            <details class="suggestion-details">
                <summary>Voir les ingrédients &amp; étapes (${escapeHtml(item.servings || 4)} pers.)</summary>
                <div class="suggestion-details-body">
                    ${ingredientsList ? `<div><strong>Ingrédients :</strong><ul>${ingredientsList}</ul></div>` : ''}
                    ${stepsList ? `<div><strong>Préparation :</strong><ol>${stepsList}</ol></div>` : ''}
                </div>
            </details>
            <div class="suggestion-card-actions">
                <button type="button" class="btn primary-btn mini-btn save-suggestion-btn">
                    <i class="fa-solid fa-plus"></i> Ajouter au carnet
                </button>
                <button type="button" class="btn ghost-btn mini-btn edit-suggestion-btn">
                    <i class="fa-solid fa-pen"></i> Modifier
                </button>
            </div>
        `;

        const saveBtn = card.querySelector('.save-suggestion-btn');
        const editBtn = card.querySelector('.edit-suggestion-btn');
        if (saveBtn) saveBtn.addEventListener('click', () => saveSuggestedRecipeDirectly(item, saveBtn));
        if (editBtn) editBtn.addEventListener('click', () => openSuggestedRecipeInForm(item));

        grid.appendChild(card);
    });
}

async function generateAiRecipeSuggestions() {
    const myRequestToken = ++suggestionsRequestToken;
    isGeneratingSuggestions = true;

    const genBtn = document.getElementById('generateSuggestionsBtn');
    const loadingBox = document.getElementById('suggestionsLoadingBox');
    const errorBox = document.getElementById('suggestionsErrorBox');
    const cravingInput = document.getElementById('suggestionsCravingInput');

    if (genBtn) genBtn.disabled = true;
    if (errorBox) {
        errorBox.classList.add('hidden');
        errorBox.innerHTML = '';
    }

    try {
        const { ready, apiKey } = await ensureGeminiVisionReady();
        if (myRequestToken !== suggestionsRequestToken) return;
        if (!ready) {
            if (errorBox) {
                renderInlineError(errorBox, {
                    code: 'INVALID_KEY',
                    title: 'Clé IA Google Gemini requise',
                    message: 'Configurez votre clé gratuite (1 fois) pour que l’IA vous propose des recettes personnalisées.',
                    retryable: true,
                    actionType: 'open-ai-settings',
                    actionLabel: 'Configurer l’IA'
                }, {
                    onRetry: () => generateAiRecipeSuggestions(),
                    onDismiss: () => errorBox.classList.add('hidden')
                });
            }
            return;
        }

        if (loadingBox) loadingBox.classList.remove('hidden');

        const profile = buildAnneCulinaryProfile(suggestionsSelectedType, suggestionsAnchorRecipe);
        renderSuggestionsProfile(profile);

        const craving = cravingInput ? cravingInput.value.trim() : '';
        const suggestions = await callGeminiSuggestions(apiKey, profile, craving);
        if (myRequestToken !== suggestionsRequestToken) return;

        lastGeneratedSuggestions = suggestions;
        lastSuggestionsAnchorId = suggestionsAnchorRecipe ? String(suggestionsAnchorRecipe.id) : null;
        renderSuggestionsCards(suggestions);
    } catch (err) {
        if (myRequestToken !== suggestionsRequestToken) return;
        console.error("Erreur génération suggestions:", err);
        const classified = classifyAppError(err, 'suggestions');
        if (errorBox) {
            renderInlineError(errorBox, classified, {
                onRetry: () => generateAiRecipeSuggestions(),
                onDismiss: () => errorBox.classList.add('hidden')
            });
        }
        showToast(`${classified.title} : ${classified.message}`, "error");
    } finally {
        if (myRequestToken === suggestionsRequestToken) {
            isGeneratingSuggestions = false;
            if (genBtn) genBtn.disabled = false;
            if (loadingBox) loadingBox.classList.add('hidden');
        }
    }
}

function openSuggestionsModal({ anchorRecipe = null, preselectType = null, autoRun = false } = {}) {
    const modal = document.getElementById('suggestionsModal');
    if (!modal) return;

    const newAnchorId = anchorRecipe ? String(anchorRecipe.id) : null;
    const contextChanged = newAnchorId !== lastSuggestionsAnchorId;

    suggestionsAnchorRecipe = anchorRecipe || null;

    if (contextChanged) {
        suggestionsRequestToken++;
        isGeneratingSuggestions = false;
        lastGeneratedSuggestions = [];
        lastSuggestionsAnchorId = newAnchorId;
        const cravingInput = document.getElementById('suggestionsCravingInput');
        if (cravingInput) cravingInput.value = '';
    }

    if (anchorRecipe && ['entree', 'plat', 'dessert', 'boisson'].includes(anchorRecipe.type)) {
        suggestionsSelectedType = anchorRecipe.type;
    } else if (preselectType) {
        suggestionsSelectedType = preselectType;
    } else {
        const activeFilter = document.getElementById('typeFilter')?.value;
        suggestionsSelectedType = (activeFilter && activeFilter !== 'all') ? activeFilter : 'auto';
    }

    updateSuggestionsTypePillsUI();
    updateSuggestionsAnchorChipUI();

    const profile = buildAnneCulinaryProfile(suggestionsSelectedType, suggestionsAnchorRecipe);
    renderSuggestionsProfile(profile);

    const errBox = document.getElementById('suggestionsErrorBox');
    if (errBox) {
        errBox.classList.add('hidden');
        errBox.innerHTML = '';
    }

    if (lastGeneratedSuggestions.length === 0 || contextChanged) {
        renderSuggestionsCards([]);
    }

    modal.classList.remove('hidden');
    syncBodyModalLock();

    if (autoRun || contextChanged || (lastGeneratedSuggestions.length === 0 && !isGeneratingSuggestions)) {
        generateAiRecipeSuggestions();
    }
}

function setupSuggestionsModal() {
    const openBtn = document.getElementById('openSuggestionsBtn');
    const modal = document.getElementById('suggestionsModal');
    const closeBtn = document.querySelector('.suggestions-close-btn');
    const generateBtn = document.getElementById('generateSuggestionsBtn');
    const clearAnchorBtn = document.getElementById('clearSuggestionsAnchorBtn');
    const cravingInput = document.getElementById('suggestionsCravingInput');

    if (openBtn) {
        openBtn.addEventListener('click', () => {
            openSuggestionsModal({ anchorRecipe: null, autoRun: lastGeneratedSuggestions.length === 0 || lastSuggestionsAnchorId !== null });
        });
    }

    if (closeBtn && modal) {
        closeBtn.addEventListener('click', () => {
            modal.classList.add('hidden');
            syncBodyModalLock();
        });
    }

    document.querySelectorAll('.suggest-type-pill').forEach(btn => {
        btn.addEventListener('click', () => {
            suggestionsSelectedType = btn.dataset.suggestType || 'auto';
            updateSuggestionsTypePillsUI();
            const profile = buildAnneCulinaryProfile(suggestionsSelectedType, suggestionsAnchorRecipe);
            renderSuggestionsProfile(profile);
        });
    });

    if (clearAnchorBtn) {
        clearAnchorBtn.addEventListener('click', () => {
            suggestionsAnchorRecipe = null;
            lastSuggestionsAnchorId = null;
            updateSuggestionsAnchorChipUI();
            const profile = buildAnneCulinaryProfile(suggestionsSelectedType, null);
            renderSuggestionsProfile(profile);
        });
    }

    if (generateBtn) {
        generateBtn.addEventListener('click', () => {
            generateAiRecipeSuggestions();
        });
    }

    if (cravingInput) {
        cravingInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                generateAiRecipeSuggestions();
            }
        });
    }
}

function showToast(message, type = 'info') {
    const container = document.getElementById('toastContainer');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;

    let icon = 'fa-circle-info';
    if (type === 'success') icon = 'fa-circle-check';
    if (type === 'error') icon = 'fa-triangle-exclamation';

    const iconEl = document.createElement('i');
    iconEl.className = `fa-solid ${icon}`;
    const spanEl = document.createElement('span');
    spanEl.textContent = String(message ?? '');
    toast.appendChild(iconEl);
    toast.appendChild(spanEl);
    container.appendChild(toast);

    setTimeout(() => {
        toast.style.animation = 'toastOut 0.3s ease forwards';
        setTimeout(() => toast.remove(), 300);
    }, 4000);
}

/* ============================================================ */
/* 12. VITRINE « À LA UNE », CARNETS & CARNET FAMILIAL D'ANNE   */
/* ============================================================ */

function getDefaultSeedCollections() {
    return [
        { id: 'col_fetes', name: 'Repas de Fêtes', emoji: '🎄', recipeIds: [] },
        { id: 'col_gouters', name: 'Goûters & Gâteaux', emoji: '🧒', recipeIds: [] },
        { id: 'col_mamie', name: 'Carnet de Mamie', emoji: '👵', recipeIds: [] }
    ];
}

function normalizeCarnetMeta(raw) {
    const base = {
        version: 1,
        updatedAt: 0,
        collectionsSeeded: false,
        collections: [],
        notes: {},
        mealPlan: createEmptyMealPlan(),
        grocery: null
    };
    if (!raw || typeof raw !== 'object') return base;
    base.updatedAt = Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : 0;
    base.collectionsSeeded = Boolean(raw.collectionsSeeded);
    if (Array.isArray(raw.collections)) {
        base.collections = raw.collections
            .filter(c => c && typeof c === 'object' && typeof c.id === 'string' && typeof c.name === 'string' && c.name.trim())
            .map(c => ({
                id: String(c.id),
                name: String(c.name).trim().slice(0, 40),
                emoji: typeof c.emoji === 'string' && c.emoji.trim() ? c.emoji.trim().slice(0, 4) : '🍽️',
                recipeIds: Array.isArray(c.recipeIds) ? Array.from(new Set(c.recipeIds.map(String))) : []
            }));
    }
    if (raw.notes && typeof raw.notes === 'object') {
        Object.keys(raw.notes).forEach(k => {
            const entry = raw.notes[k];
            if (!entry || typeof entry !== 'object') return;
            const rating = Math.max(0, Math.min(5, parseInt(entry.rating, 10) || 0));
            const cookedCount = Math.max(0, parseInt(entry.cookedCount, 10) || 0);
            const lastCookedAt = typeof entry.lastCookedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(entry.lastCookedAt)
                ? entry.lastCookedAt
                : null;
            const note = typeof entry.note === 'string' ? entry.note.slice(0, 1500) : '';
            const resultPhotoUrl = typeof entry.resultPhotoUrl === 'string' ? normalizeSafeImageUrl(entry.resultPhotoUrl) : '';
            if (rating > 0 || cookedCount > 0 || lastCookedAt || note.trim() || resultPhotoUrl) {
                base.notes[String(k)] = { rating, cookedCount, lastCookedAt, note, resultPhotoUrl };
            }
        });
    }
    base.mealPlan = normalizeMealPlan(raw.mealPlan);
    if (raw.grocery && typeof raw.grocery === 'object' && Array.isArray(raw.grocery.items)) {
        base.grocery = {
            updatedAt: Number.isFinite(Number(raw.grocery.updatedAt)) ? Number(raw.grocery.updatedAt) : 0,
            items: raw.grocery.items
                .filter(it => it && typeof it.text === 'string' && it.text.trim())
                .slice(0, 400)
                .map(it => ({
                    id: String(it.id || ('g_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6))),
                    text: String(it.text).trim().slice(0, 240),
                    checked: Boolean(it.checked),
                    recipeTitle: it.recipeTitle ? String(it.recipeTitle).slice(0, 120) : null,
                    ...(Number(it.mergedCount) > 1 ? { mergedCount: Number(it.mergedCount) } : {})
                }))
        };
    }
    return base;
}

function loadCarnetMetaFromStorage() {
    try {
        const raw = localStorage.getItem(CARNET_META_KEY);
        if (raw) {
            carnetMeta = normalizeCarnetMeta(JSON.parse(raw));
        }
    } catch {
        carnetMeta = normalizeCarnetMeta(null);
    }
    if (!carnetMeta.collectionsSeeded && carnetMeta.collections.length === 0) {
        carnetMeta.collections = getDefaultSeedCollections();
        carnetMeta.collectionsSeeded = true;
        saveCarnetMetaLocal(false);
    }
}

function saveCarnetMetaLocal(bumpTimestamp = true) {
    if (bumpTimestamp) {
        carnetMeta.updatedAt = Date.now();
    }
    try {
        localStorage.setItem(CARNET_META_KEY, JSON.stringify(carnetMeta));
    } catch (e) {
        console.warn("Impossible d'enregistrer carnetMeta en local:", e);
    }
}

function scheduleCarnetMetaCloudSync() {
    if (!supabaseClient) return;
    if (carnetCloudSaveTimer) clearTimeout(carnetCloudSaveTimer);
    carnetCloudSaveTimer = setTimeout(() => {
        pushCarnetMetaToCloud();
    }, 650);
}

async function pushCarnetMetaToCloud() {
    if (!supabaseClient) return;
    try {
        const payloadContent = JSON.stringify(carnetMeta);
        const { data } = await supabaseClient
            .from('recipes')
            .select('id')
            .eq('title', CARNET_META_ROW_TITLE)
            .maybeSingle();

        const rowPayload = {
            title: CARNET_META_ROW_TITLE,
            type: 'system_config',
            keywords: ['carnet_meta'],
            content: payloadContent,
            url: null,
            image_url: null
        };

        if (data && data.id) {
            await supabaseClient.from('recipes').update(rowPayload).eq('id', data.id);
        } else {
            await supabaseClient.from('recipes').insert([rowPayload]);
        }
    } catch (err) {
        console.warn("Synchronisation cloud des carnets/notes différée:", err);
    }
}

async function syncCarnetMetaFromCloudRow(cloudRow) {
    if (!cloudRow || !cloudRow.content) {
        const hasLocalData = carnetMeta.updatedAt > 0 ||
            Object.keys(carnetMeta.notes).length > 0 ||
            carnetMeta.collections.some(c => c.recipeIds.length > 0) ||
            getPlannerPlannedCount() > 0 ||
            groceryList.length > 0;
        if (hasLocalData && supabaseClient) {
            if (!carnetMeta.grocery && groceryList.length > 0) {
                localGroceryUpdatedAt = localGroceryUpdatedAt || Date.now();
                carnetMeta.grocery = { updatedAt: localGroceryUpdatedAt, items: groceryList };
                saveCarnetMetaLocal(true);
            }
            scheduleCarnetMetaCloudSync();
        }
        return;
    }
    try {
        const remote = normalizeCarnetMeta(JSON.parse(cloudRow.content));
        let needPush = false;

        if (remote.updatedAt > carnetMeta.updatedAt) {
            carnetMeta = remote;
            saveCarnetMetaLocal(false);
        } else if (carnetMeta.updatedAt > remote.updatedAt) {
            needPush = true;
        }

        // Fusion dédiée de la liste de courses par horodatage propre (sans jamais perdre une liste locale existante)
        if (remote.grocery && remote.grocery.updatedAt > localGroceryUpdatedAt) {
            groceryList = remote.grocery.items;
            localGroceryUpdatedAt = remote.grocery.updatedAt;
            try {
                localStorage.setItem(GROCERY_UPDATED_AT_KEY, String(localGroceryUpdatedAt));
            } catch { }
            saveGroceryToStorage(false);
        } else if (groceryList.length > 0 && (!remote.grocery || localGroceryUpdatedAt > remote.grocery.updatedAt)) {
            if (!localGroceryUpdatedAt) {
                localGroceryUpdatedAt = Date.now();
                try {
                    localStorage.setItem(GROCERY_UPDATED_AT_KEY, String(localGroceryUpdatedAt));
                } catch { }
            }
            carnetMeta.grocery = { updatedAt: localGroceryUpdatedAt, items: groceryList };
            saveCarnetMetaLocal(true);
            needPush = true;
        }

        if (needPush) {
            scheduleCarnetMetaCloudSync();
        }

        updatePlannerCountBadge();
        const plannerModal = document.getElementById('plannerModal');
        if (plannerModal && !plannerModal.classList.contains('hidden')) {
            renderPlannerGrid();
        }
    } catch (err) {
        console.warn("Impossible de lire la ligne cloud carnet_meta:", err);
    }
}

function pruneStaleCarnetMeta(recipes) {
    if (!Array.isArray(recipes) || recipes.length === 0) return;
    const validIds = new Set(recipes.map(r => String(r.id)));
    let changed = false;

    Object.keys(carnetMeta.notes).forEach(id => {
        if (!validIds.has(id)) {
            delete carnetMeta.notes[id];
            changed = true;
        }
    });

    carnetMeta.collections.forEach(col => {
        const before = col.recipeIds.length;
        col.recipeIds = col.recipeIds.filter(id => validIds.has(String(id)));
        if (col.recipeIds.length !== before) changed = true;
    });

    if (activeCollectionId && !['smart_quick', 'smart_top'].includes(activeCollectionId)) {
        if (!carnetMeta.collections.some(c => c.id === activeCollectionId)) {
            activeCollectionId = null;
        }
    }

    if (changed) {
        saveCarnetMetaLocal(true);
        scheduleCarnetMetaCloudSync();
    }
}

function removeRecipeFromCarnetMeta(recipeId) {
    const strId = String(recipeId);
    let changed = false;
    if (carnetMeta.notes[strId]) {
        delete carnetMeta.notes[strId];
        changed = true;
    }
    carnetMeta.collections.forEach(col => {
        const idx = col.recipeIds.indexOf(strId);
        if (idx !== -1) {
            col.recipeIds.splice(idx, 1);
            changed = true;
        }
    });
    if (carnetMeta.mealPlan && carnetMeta.mealPlan.days) {
        PLANNER_DAYS.forEach(day => {
            const slots = carnetMeta.mealPlan.days[day.key];
            if (!slots) return;
            ['midi', 'soir'].forEach(mealKey => {
                if (slots[mealKey] && String(slots[mealKey].recipeId) === strId) {
                    slots[mealKey].recipeId = null;
                    changed = true;
                }
            });
        });
    }
    if (changed) {
        saveCarnetMetaLocal(true);
        scheduleCarnetMetaCloudSync();
    }
}

function getRecipeNoteEntry(recipeId) {
    const entry = carnetMeta.notes[String(recipeId)];
    if (!entry) {
        return { rating: 0, cookedCount: 0, lastCookedAt: null, note: '', resultPhotoUrl: '' };
    }
    return entry;
}

function updateRecipeNoteEntry(recipeId, patch) {
    const strId = String(recipeId);
    const current = { ...getRecipeNoteEntry(strId), ...patch };
    const isEmpty = !current.rating && !current.cookedCount && !current.lastCookedAt && !(current.note && current.note.trim()) && !current.resultPhotoUrl;
    if (isEmpty) {
        delete carnetMeta.notes[strId];
    } else {
        carnetMeta.notes[strId] = current;
    }
    saveCarnetMetaLocal(true);
    scheduleCarnetMetaCloudSync();
    return current;
}

function getTodayIsoDate() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function formatFrenchShortDate(isoDate) {
    if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return '';
    try {
        const [y, m, d] = isoDate.split('-').map(Number);
        const dt = new Date(y, m - 1, d);
        return dt.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
    } catch {
        return isoDate;
    }
}

function getRecipeCollections(recipeId) {
    const strId = String(recipeId);
    return carnetMeta.collections.filter(c => c.recipeIds.includes(strId));
}

function getCollectionRecipeIdsSet(collectionId) {
    if (collectionId === 'smart_quick') {
        const set = new Set();
        currentRecipes.forEach(r => {
            const meta = extractRecipeCardMeta(r);
            if (meta.durationMinutes !== null && meta.durationMinutes <= 25) {
                set.add(String(r.id));
            }
        });
        return set;
    }
    if (collectionId === 'smart_top') {
        const set = new Set();
        currentRecipes.forEach(r => {
            const strId = String(r.id);
            const entry = getRecipeNoteEntry(strId);
            if (favoriteRecipeIds.has(strId) || entry.rating >= 4 || entry.cookedCount >= 2) {
                set.add(strId);
            }
        });
        return set;
    }
    const found = carnetMeta.collections.find(c => c.id === collectionId);
    return new Set(found ? found.recipeIds.map(String) : []);
}

function toggleRecipeInCollection(recipeId, collectionId) {
    const strId = String(recipeId);
    const col = carnetMeta.collections.find(c => c.id === collectionId);
    if (!col) return false;
    const idx = col.recipeIds.indexOf(strId);
    let added = false;
    if (idx === -1) {
        col.recipeIds.push(strId);
        added = true;
    } else {
        col.recipeIds.splice(idx, 1);
    }
    saveCarnetMetaLocal(true);
    scheduleCarnetMetaCloudSync();
    return added;
}

function createOrUpdateCollection({ id = null, name, emoji = '🍽️', recipeIds = null }) {
    const cleanName = String(name || '').trim().slice(0, 40);
    if (!cleanName) return null;
    const cleanEmoji = String(emoji || '🍽️').trim().slice(0, 4) || '🍽️';
    carnetMeta.collectionsSeeded = true;

    if (id) {
        const existing = carnetMeta.collections.find(c => c.id === id);
        if (!existing) return null;
        existing.name = cleanName;
        existing.emoji = cleanEmoji;
        if (Array.isArray(recipeIds)) {
            existing.recipeIds = Array.from(new Set(recipeIds.map(String)));
        }
        saveCarnetMetaLocal(true);
        scheduleCarnetMetaCloudSync();
        return existing;
    }

    const newCol = {
        id: 'col_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        name: cleanName,
        emoji: cleanEmoji,
        recipeIds: Array.isArray(recipeIds) ? Array.from(new Set(recipeIds.map(String))) : []
    };
    carnetMeta.collections.push(newCol);
    saveCarnetMetaLocal(true);
    scheduleCarnetMetaCloudSync();
    return newCol;
}

function deleteCollection(collectionId) {
    const idx = carnetMeta.collections.findIndex(c => c.id === collectionId);
    if (idx === -1) return false;
    carnetMeta.collections.splice(idx, 1);
    if (activeCollectionId === collectionId) {
        activeCollectionId = null;
    }
    saveCarnetMetaLocal(true);
    scheduleCarnetMetaCloudSync();
    return true;
}

async function uploadResultPhotoForRecipe(recipeId, file) {
    if (!file) throw new Error('Aucun fichier sélectionné.');
    const compressedBlob = await compressImageBlob(file, 1200, 0.82);

    if (supabaseClient) {
        try {
            const safeId = String(recipeId).replace(/[^a-zA-Z0-9_-]/g, '');
            const fileName = `result_${safeId}_${Date.now()}.jpg`;
            const { error: uploadError } = await supabaseClient.storage
                .from('recipe-images')
                .upload(fileName, compressedBlob, { contentType: 'image/jpeg', upsert: false });
            if (!uploadError) {
                const { data: pub } = supabaseClient.storage.from('recipe-images').getPublicUrl(fileName);
                if (pub && pub.publicUrl) {
                    return pub.publicUrl;
                }
            }
        } catch (err) {
            console.warn("Repli Base64 pour la photo de réalisation:", err);
        }
    }

    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => reject(new Error('Lecture de la photo impossible.'));
        reader.readAsDataURL(compressedBlob);
    });
}

/* --- 12.1 VITRINE « À LA UNE » --- */
function isSpotlightHiddenByUser() {
    try {
        return localStorage.getItem(SPOTLIGHT_HIDDEN_KEY) === '1';
    } catch {
        return false;
    }
}

function setSpotlightHiddenByUser(hidden) {
    try {
        localStorage.setItem(SPOTLIGHT_HIDDEN_KEY, hidden ? '1' : '0');
    } catch { }
}

function pickSpotlightRecipe(excludeId = null, deterministic = false) {
    if (!Array.isArray(currentRecipes) || currentRecipes.length === 0) return null;

    // Prioriser les recettes visuelles / appréciées / favorites
    const preferred = currentRecipes.filter(r => {
        const imgs = getRecipeImages(r);
        const entry = getRecipeNoteEntry(r.id);
        return imgs.length > 0 || favoriteRecipeIds.has(String(r.id)) || entry.rating >= 4;
    });

    let pool = preferred.length >= 2 ? preferred : currentRecipes;
    if (excludeId && pool.length > 1) {
        pool = pool.filter(r => String(r.id) !== String(excludeId));
    }
    if (pool.length === 0) pool = currentRecipes;

    if (deterministic) {
        const now = new Date();
        const dayKey = now.getFullYear() * 10000 + (now.getMonth() + 1) * 100 + now.getDate();
        return pool[dayKey % pool.length];
    }

    return pool[Math.floor(Math.random() * pool.length)];
}

function renderFeaturedSpotlight() {
    const section = document.getElementById('featuredSpotlightSection');
    const collapsedBar = document.getElementById('spotlightCollapsedBar');
    if (!section || !collapsedBar) return;

    const searchTerm = (document.getElementById('searchInput')?.value || '').trim();
    const filterType = document.getElementById('typeFilter')?.value || 'all';
    const hasFilter = Boolean(searchTerm || filterType !== 'all' || favFilterOnly || scanFilterOnly || activeCollectionId);

    if (hasFilter || currentRecipes.length === 0) {
        section.classList.add('hidden');
        collapsedBar.classList.add('hidden');
        return;
    }

    if (isSpotlightHiddenByUser()) {
        section.classList.add('hidden');
        collapsedBar.classList.remove('hidden');
        return;
    }

    collapsedBar.classList.add('hidden');

    let recipe = featuredSpotlightRecipeId
        ? currentRecipes.find(r => String(r.id) === String(featuredSpotlightRecipeId))
        : null;
    if (!recipe) {
        recipe = pickSpotlightRecipe(null, true);
        featuredSpotlightRecipeId = recipe ? String(recipe.id) : null;
    }
    if (!recipe) {
        section.classList.add('hidden');
        return;
    }

    const images = getRecipeImages(recipe);
    const coverUrl = images.length > 0 ? sanitizeImageUrl(images[0]) : '';
    const isScan = (recipe.keywords && recipe.keywords.some(k => k.toLowerCase().includes('scan') || k.toLowerCase().includes('manuscrit'))) ||
        (!recipe.content && images.length > 0);
    const meta = extractRecipeCardMeta(recipe);
    const noteEntry = getRecipeNoteEntry(recipe.id);
    const isFav = favoriteRecipeIds.has(String(recipe.id));

    const typeLabels = {
        entree: '🥗 Entrée',
        plat: '🍲 Plat principal',
        dessert: '🍰 Dessert',
        boisson: '🍹 Boisson'
    };

    let snippet = '';
    if (noteEntry.note && noteEntry.note.trim()) {
        snippet = `« ${noteEntry.note.trim().replace(/\s+/g, ' ').slice(0, 150)}${noteEntry.note.trim().length > 150 ? '…' : ''} »`;
    } else if (recipe.content && !/^Recette conservée au format scan manuscrit/i.test(recipe.content.trim())) {
        const cleaned = recipe.content.replace(/INGR[ÉE]DIENTS[^:\n]*:/i, '').replace(/\s+/g, ' ').trim();
        snippet = cleaned.slice(0, 140) + (cleaned.length > 140 ? '…' : '');
    } else if (isScan) {
        snippet = 'Recette manuscrite authentique issue du carnet familial d\'Anne.';
    }

    const pills = [];
    if (meta.duration) pills.push(`<span class="spotlight-meta-pill"><i class="fa-regular fa-clock"></i> ${escapeHtml(meta.duration)}</span>`);
    if (meta.temperature) pills.push(`<span class="spotlight-meta-pill temp">🔥 ${escapeHtml(meta.temperature)}</span>`);
    else if (meta.noOven) pills.push(`<span class="spotlight-meta-pill eco">Sans four</span>`);
    if (meta.ingredientCount) pills.push(`<span class="spotlight-meta-pill"><i class="fa-solid fa-basket-shopping"></i> ${meta.ingredientCount} ingr.</span>`);
    if (noteEntry.rating > 0) pills.push(`<span class="spotlight-meta-pill gold">${'★'.repeat(noteEntry.rating)}${'☆'.repeat(5 - noteEntry.rating)} ${noteEntry.rating}/5</span>`);
    if (noteEntry.cookedCount > 0) pills.push(`<span class="spotlight-meta-pill eco">🍳 Fait ${noteEntry.cookedCount}×</span>`);

    const bgStyle = coverUrl
        ? `background-image: linear-gradient(110deg, rgba(17,15,22,0.92) 0%, rgba(17,15,22,0.74) 55%, rgba(17,15,22,0.45) 100%), url('${coverUrl}');`
        : '';

    section.classList.remove('hidden');
    section.innerHTML = `
        <article class="spotlight-card ${coverUrl ? 'has-cover' : `cat-${['entree', 'plat', 'dessert', 'boisson'].includes(recipe.type) ? recipe.type : 'plat'}`}" ${bgStyle ? `style="${bgStyle}"` : ''}>
            <button type="button" id="spotlightCollapseBtn" class="spotlight-collapse-btn" title="Masquer « À la Une »" aria-label="Masquer la vitrine À la Une">
                <i class="fa-solid fa-xmark"></i>
            </button>
            <div class="spotlight-body">
                <div class="spotlight-badges">
                    <span class="spotlight-badge-featured"><i class="fa-solid fa-wand-magic-sparkles"></i> À la Une${isFav ? ' • Favori' : ''}</span>
                    <span class="spotlight-badge-sub">${escapeHtml(typeLabels[recipe.type] || 'Recette')}</span>
                    ${isScan ? '<span class="spotlight-badge-sub"><i class="fa-solid fa-feather-pointed"></i> Manuscrit</span>' : ''}
                </div>
                <h2 class="spotlight-title">${escapeHtml(recipe.title)}</h2>
                ${snippet ? `<p class="spotlight-snippet">${escapeHtml(snippet)}</p>` : ''}
                ${pills.length > 0 ? `<div class="spotlight-meta-row">${pills.join('')}</div>` : ''}
            </div>
            <div class="spotlight-actions">
                <button type="button" id="spotlightCookBtn" class="btn primary-btn spotlight-btn-main">
                    <i class="fa-solid fa-fire-burner"></i> Cuisiner
                </button>
                <button type="button" id="spotlightOpenBtn" class="btn spotlight-btn-ghost">
                    <i class="fa-solid fa-book-open"></i> Ouvrir
                </button>
                <button type="button" id="spotlightShuffleBtn" class="btn spotlight-btn-ghost" title="Proposer une autre recette à la Une" aria-label="Autre recette à la Une">
                    <i class="fa-solid fa-dice"></i> Autre
                </button>
            </div>
        </article>
    `;

    document.getElementById('spotlightCollapseBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        setSpotlightHiddenByUser(true);
        renderFeaturedSpotlight();
    });
    document.getElementById('spotlightCookBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        startCookMode(recipe);
    });
    document.getElementById('spotlightOpenBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        openViewModal(recipe);
    });
    document.getElementById('spotlightShuffleBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        const next = pickSpotlightRecipe(recipe.id, false);
        featuredSpotlightRecipeId = next ? String(next.id) : null;
        renderFeaturedSpotlight();
    });
    section.querySelector('.spotlight-card')?.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        openViewModal(recipe);
    });
}

function setupSpotlightControls() {
    const restoreBtn = document.getElementById('toggleSpotlightBtn');
    if (restoreBtn && !restoreBtn.dataset.bound) {
        restoreBtn.dataset.bound = '1';
        restoreBtn.addEventListener('click', () => {
            setSpotlightHiddenByUser(false);
            renderFeaturedSpotlight();
        });
    }
}

/* --- 12.2 ÉTAGÈRE « MES CARNETS » (COLLECTIONS) --- */
function renderCollectionsShelf() {
    const listEl = document.getElementById('collectionsShelfList');
    if (!listEl) return;

    const smartQuickCount = getCollectionRecipeIdsSet('smart_quick').size;
    const smartTopCount = getCollectionRecipeIdsSet('smart_top').size;

    const cards = [
        {
            id: 'smart_quick',
            emoji: '⚡',
            name: 'Soirs pressés',
            countText: String(smartQuickCount),
            tooltip: `Recettes prêtes en 25 min ou moins (${smartQuickCount})`,
            isSmart: true
        },
        {
            id: 'smart_top',
            emoji: '⭐',
            name: "Pépites d'Anne",
            countText: String(smartTopCount),
            tooltip: `Favoris et notes 4★ et plus (${smartTopCount})`,
            isSmart: true
        },
        ...carnetMeta.collections.map(col => ({
            id: col.id,
            emoji: col.emoji,
            name: col.name,
            countText: String(col.recipeIds.length),
            tooltip: `${col.recipeIds.length} recette${col.recipeIds.length > 1 ? 's' : ''}`,
            isSmart: false,
            raw: col
        }))
    ];

    const labelHtml = `<span class="collections-inline-label"><i class="fa-solid fa-book-bookmark" aria-hidden="true"></i> Carnets</span>`;
    listEl.innerHTML = labelHtml + cards.map(item => {
        const isActive = activeCollectionId === item.id;
        return `
            <div class="collection-card ${isActive ? 'active' : ''} ${item.isSmart ? 'is-smart' : ''}" data-col-id="${escapeHtml(item.id)}" role="button" tabindex="0" aria-pressed="${isActive ? 'true' : 'false'}" title="${escapeHtml(item.tooltip)}">
                <span class="collection-card-emoji" aria-hidden="true">${escapeHtml(item.emoji)}</span>
                <span class="collection-card-name">${escapeHtml(item.name)}</span>
                <span class="collection-card-count">${escapeHtml(item.countText)}</span>
                ${!item.isSmart ? `<button type="button" class="collection-edit-btn" data-edit-col="${escapeHtml(item.id)}" title="Modifier le carnet ${escapeHtml(item.name)}" aria-label="Modifier le carnet ${escapeHtml(item.name)}"><i class="fa-solid fa-pen"></i></button>` : ''}
            </div>
        `;
    }).join('');

    listEl.querySelectorAll('.collection-card').forEach(cardEl => {
        const colId = cardEl.dataset.colId;
        const toggleSelect = () => {
            activeCollectionId = activeCollectionId === colId ? null : colId;
            renderRecipes();
        };
        cardEl.addEventListener('click', (e) => {
            if (e.target.closest('.collection-edit-btn')) return;
            toggleSelect();
        });
        cardEl.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                toggleSelect();
            }
        });
    });

    listEl.querySelectorAll('.collection-edit-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const colId = btn.dataset.editCol;
            const col = carnetMeta.collections.find(c => c.id === colId);
            if (col) openCollectionModal(col);
        });
    });
}

function renderCollectionEmojiPicker() {
    const grid = document.getElementById('collectionEmojiGrid');
    if (!grid) return;
    grid.innerHTML = COLLECTION_EMOJIS.map(em => `
        <button type="button" class="emoji-choice-btn ${em === selectedCollectionEmoji ? 'active' : ''}" data-emoji="${em}" aria-label="Icône ${em}">${em}</button>
    `).join('');
    grid.querySelectorAll('.emoji-choice-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            selectedCollectionEmoji = btn.dataset.emoji || '🍽️';
            grid.querySelectorAll('.emoji-choice-btn').forEach(b => b.classList.toggle('active', b === btn));
        });
    });
}

function renderCollectionRecipesChecklist(selectedIdsSet, filterTerm = '') {
    const listEl = document.getElementById('collectionRecipesList');
    if (!listEl) return;
    const normFilter = normalizeSuggestionToken(filterTerm || '');
    const sorted = [...currentRecipes].sort((a, b) =>
        String(a.title || '').localeCompare(String(b.title || ''), 'fr', { sensitivity: 'base' })
    );
    const filtered = sorted.filter(r => !normFilter || normalizeSuggestionToken(r.title || '').includes(normFilter));

    if (filtered.length === 0) {
        listEl.innerHTML = `<p class="collection-empty-note">Aucune recette à afficher.</p>`;
        return;
    }

    listEl.innerHTML = filtered.map(r => {
        const sid = String(r.id);
        const checked = selectedIdsSet.has(sid);
        return `
            <label class="collection-check-row">
                <input type="checkbox" value="${escapeHtml(sid)}" ${checked ? 'checked' : ''}>
                <span>${escapeHtml(r.title)}</span>
            </label>
        `;
    }).join('');

    listEl.querySelectorAll('input[type="checkbox"]').forEach(cb => {
        cb.addEventListener('change', () => {
            if (cb.checked) selectedIdsSet.add(cb.value);
            else selectedIdsSet.delete(cb.value);
        });
    });
}

let pendingCollectionRecipeSelection = new Set();

function openCollectionModal(col = null) {
    const modal = document.getElementById('collectionModal');
    const titleEl = document.getElementById('collectionModalTitle');
    const nameInput = document.getElementById('collectionNameInput');
    const deleteBtn = document.getElementById('collectionDeleteBtn');
    const filterInput = document.getElementById('collectionRecipeFilterInput');
    if (!modal || !nameInput) return;

    editingCollectionId = col ? col.id : null;
    selectedCollectionEmoji = col ? col.emoji : '🍽️';
    pendingCollectionRecipeSelection = new Set(col ? col.recipeIds.map(String) : []);

    if (titleEl) {
        titleEl.innerHTML = col
            ? '<i class="fa-solid fa-pen accent-icon"></i> Modifier le carnet'
            : '<i class="fa-solid fa-book-bookmark accent-icon"></i> Nouveau carnet';
    }
    nameInput.value = col ? col.name : '';
    if (filterInput) filterInput.value = '';
    if (deleteBtn) deleteBtn.classList.toggle('hidden', !col);

    renderCollectionEmojiPicker();
    renderCollectionRecipesChecklist(pendingCollectionRecipeSelection, '');

    modal.classList.remove('hidden');
    syncBodyModalLock();
    setTimeout(() => nameInput.focus(), 50);
}

function openAssignCollectionModal(recipe) {
    const modal = document.getElementById('assignCollectionModal');
    const recipeTitleEl = document.getElementById('assignCollectionRecipeTitle');
    const listEl = document.getElementById('assignCollectionList');
    if (!modal || !listEl || !recipe) return;

    assigningRecipeId = String(recipe.id);
    if (recipeTitleEl) {
        recipeTitleEl.innerHTML = `Choisissez les carnets pour <strong>« ${escapeHtml(recipe.title)} »</strong> :`;
    }

    const renderList = () => {
        if (carnetMeta.collections.length === 0) {
            listEl.innerHTML = `<p class="collection-empty-note">Aucun carnet créé pour le moment. Utilisez le champ ci-dessous pour en créer un.</p>`;
            return;
        }
        listEl.innerHTML = carnetMeta.collections.map(col => {
            const isIn = col.recipeIds.includes(assigningRecipeId);
            return `
                <label class="collection-check-row assign-row ${isIn ? 'checked' : ''}">
                    <input type="checkbox" data-col-id="${escapeHtml(col.id)}" ${isIn ? 'checked' : ''}>
                    <span class="assign-col-emoji">${escapeHtml(col.emoji)}</span>
                    <span class="assign-col-name">${escapeHtml(col.name)}</span>
                    <span class="assign-col-count">${col.recipeIds.length}</span>
                </label>
            `;
        }).join('');

        listEl.querySelectorAll('input[type="checkbox"]').forEach(cb => {
            cb.addEventListener('change', () => {
                const colId = cb.dataset.colId;
                toggleRecipeInCollection(assigningRecipeId, colId);
                renderList();
                renderRecipes();
                if (currentViewingRecipe && String(currentViewingRecipe.id) === assigningRecipeId) {
                    refreshOpenViewCarnetSection();
                }
            });
        });
    };

    renderList();
    modal.classList.remove('hidden');
    syncBodyModalLock();
}

function setupCollectionsUI() {
    const createBtn = document.getElementById('createCollectionBtn');
    const colModal = document.getElementById('collectionModal');
    const colCloseBtn = document.getElementById('collectionCloseBtn');
    const colCancelBtn = document.getElementById('collectionCancelBtn');
    const colDeleteBtn = document.getElementById('collectionDeleteBtn');
    const colForm = document.getElementById('collectionForm');
    const colNameInput = document.getElementById('collectionNameInput');
    const colFilterInput = document.getElementById('collectionRecipeFilterInput');

    const assignModal = document.getElementById('assignCollectionModal');
    const assignCloseBtn = document.getElementById('assignCollectionCloseBtn');
    const assignDoneBtn = document.getElementById('assignCollectionDoneBtn');
    const quickCreateForm = document.getElementById('quickCreateCollectionForm');
    const quickNameInput = document.getElementById('quickCollectionNameInput');

    if (createBtn && !createBtn.dataset.bound) {
        createBtn.dataset.bound = '1';
        createBtn.addEventListener('click', () => openCollectionModal(null));
    }

    const closeColModal = () => {
        if (colModal) colModal.classList.add('hidden');
        syncBodyModalLock();
    };
    if (colCloseBtn) colCloseBtn.addEventListener('click', closeColModal);
    if (colCancelBtn) colCancelBtn.addEventListener('click', closeColModal);

    if (colFilterInput) {
        colFilterInput.addEventListener('input', () => {
            renderCollectionRecipesChecklist(pendingCollectionRecipeSelection, colFilterInput.value);
        });
    }

    if (colDeleteBtn) {
        colDeleteBtn.addEventListener('click', () => {
            if (!editingCollectionId) return;
            const col = carnetMeta.collections.find(c => c.id === editingCollectionId);
            if (!col) return;
            if (!confirm(`Supprimer le carnet « ${col.name} » ? (Les recettes ne seront pas supprimées.)`)) return;
            deleteCollection(editingCollectionId);
            closeColModal();
            renderRecipes();
            if (currentViewingRecipe) refreshOpenViewCarnetSection();
            showToast(`Carnet « ${col.name} » supprimé.`, 'info');
        });
    }

    if (colForm && colNameInput) {
        colForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const name = colNameInput.value.trim();
            if (!name) {
                showToast('Veuillez saisir un nom pour le carnet.', 'error');
                colNameInput.focus();
                return;
            }
            const saved = createOrUpdateCollection({
                id: editingCollectionId,
                name,
                emoji: selectedCollectionEmoji,
                recipeIds: Array.from(pendingCollectionRecipeSelection)
            });
            closeColModal();
            renderRecipes();
            if (currentViewingRecipe) refreshOpenViewCarnetSection();
            if (saved) {
                showToast(
                    editingCollectionId
                        ? `Carnet « ${saved.name} » mis à jour.`
                        : `Carnet « ${saved.emoji} ${saved.name} » créé !`,
                    'success'
                );
            }
        });
    }

    const closeAssignModal = () => {
        if (assignModal) assignModal.classList.add('hidden');
        syncBodyModalLock();
    };
    if (assignCloseBtn) assignCloseBtn.addEventListener('click', closeAssignModal);
    if (assignDoneBtn) assignDoneBtn.addEventListener('click', closeAssignModal);

    if (quickCreateForm && quickNameInput) {
        quickCreateForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const name = quickNameInput.value.trim();
            if (!name || !assigningRecipeId) return;
            const created = createOrUpdateCollection({
                name,
                emoji: '📌',
                recipeIds: [assigningRecipeId]
            });
            quickNameInput.value = '';
            if (created) {
                const recipe = currentRecipes.find(r => String(r.id) === assigningRecipeId);
                if (recipe) openAssignCollectionModal(recipe);
                renderRecipes();
                if (currentViewingRecipe && String(currentViewingRecipe.id) === assigningRecipeId) {
                    refreshOpenViewCarnetSection();
                }
                showToast(`Ajoutée au nouveau carnet « ${created.name} » !`, 'success');
            }
        });
    }
}

/* --- 12.3 CARNET FAMILIAL D'ANNE DANS LA FICHE RECETTE --- */
const CARNET_STAR_LABELS = [
    'Non notée',
    '1/5 — À retravailler',
    '2/5 — Moyen',
    '3/5 — Bon',
    '4/5 — Très bon !',
    "5/5 — Validé à l'unanimité !"
];

function renderCarnetFamilySectionHtml(recipe) {
    const entry = getRecipeNoteEntry(recipe.id);
    const cols = getRecipeCollections(recipe.id);
    const originImages = getRecipeImages(recipe).map(u => normalizeSafeImageUrl(u)).filter(Boolean);
    const originThumb = originImages.length > 0 ? sanitizeImageUrl(originImages[0]) : '';
    const resultThumb = entry.resultPhotoUrl ? sanitizeImageUrl(entry.resultPhotoUrl) : '';
    const lastCookedText = entry.lastCookedAt ? formatFrenchShortDate(entry.lastCookedAt) : '';

    const starsHtml = [1, 2, 3, 4, 5].map(n => `
        <button type="button" class="carnet-star-btn ${n <= entry.rating ? 'active' : ''}" data-star="${n}" title="Noter ${n}/5" aria-label="Noter ${n} sur 5">
            ${n <= entry.rating ? '★' : '☆'}
        </button>
    `).join('');

    const colChipsHtml = cols.map(c =>
        `<span class="carnet-col-chip">${escapeHtml(c.emoji)} ${escapeHtml(c.name)}</span>`
    ).join('');

    const noteContentHtml = entry.note && entry.note.trim()
        ? `<p class="carnet-note-text">${escapeHtml(entry.note.trim()).replace(/\n/g, '<br>')}</p>`
        : `<p class="carnet-note-placeholder">Aucune astuce notée pour l'instant (ex. « 10 min de moins dans notre four »).</p>`;

    let realizationHtml = '';
    if (resultThumb) {
        realizationHtml = `
            <div class="carnet-realization-duo">
                ${originThumb ? `
                    <button type="button" class="carnet-duo-card" data-lightbox-kind="origin" title="Agrandir la fiche ou photo d'origine">
                        <img src="${originThumb}" alt="Photo ou scan d'origine">
                        <span>✍️ Fiche d'origine</span>
                    </button>
                ` : ''}
                <button type="button" class="carnet-duo-card is-result" data-lightbox-kind="result" title="Agrandir notre réalisation">
                    <img src="${resultThumb}" alt="Notre réalisation">
                    <span>📸 Notre réalisation</span>
                </button>
                <div class="carnet-result-actions">
                    <label class="btn ghost-btn mini-btn carnet-upload-label" title="Remplacer la photo de réalisation">
                        <i class="fa-solid fa-camera"></i> Changer
                        <input type="file" accept="image/*" class="hidden-input carnet-result-file-input">
                    </label>
                    <button type="button" class="btn ghost-btn btn-danger-ghost mini-btn carnet-remove-result-btn" title="Retirer la photo de réalisation">
                        <i class="fa-solid fa-trash"></i> Retirer
                    </button>
                </div>
            </div>
        `;
    } else {
        realizationHtml = `
            <div class="carnet-realization-empty">
                <label class="btn ghost-btn mini-btn carnet-upload-label">
                    <i class="fa-solid fa-camera"></i> 📸 Ajouter une photo de notre réalisation
                    <input type="file" accept="image/*" class="hidden-input carnet-result-file-input">
                </label>
            </div>
        `;
    }

    return `
        <section class="carnet-family-section" id="carnetFamilySection">
            <div class="carnet-family-bar">
                <div class="carnet-rating-group" aria-label="Note familiale">
                    <div class="carnet-stars-row">${starsHtml}</div>
                    <span class="carnet-star-label">${escapeHtml(CARNET_STAR_LABELS[entry.rating] || 'Non notée')}</span>
                </div>

                <div class="carnet-cooked-group">
                    <button type="button" class="carnet-cooked-btn ${entry.cookedCount > 0 ? 'has-count' : ''}" id="carnetCookedIncBtn" title="Incrémenter le compteur">
                        ${entry.cookedCount > 0 ? `✅ Cuisinée <strong>${entry.cookedCount}</strong> fois (+1)` : `🍳 Je l'ai cuisinée !`}
                    </button>
                    ${entry.cookedCount > 0 ? `<button type="button" class="carnet-cooked-dec-btn" id="carnetCookedDecBtn" title="Retirer 1" aria-label="Retirer 1 du compteur">−</button>` : ''}
                    ${lastCookedText ? `<span class="carnet-last-cooked">Dernière fois : ${escapeHtml(lastCookedText)}</span>` : ''}
                </div>
            </div>

            <div class="carnet-collections-row">
                <span class="carnet-col-label"><i class="fa-solid fa-book-bookmark"></i> Carnets :</span>
                ${colChipsHtml}
                <button type="button" class="carnet-col-add-btn" id="carnetAssignColBtn">
                    <i class="fa-solid fa-plus"></i> ${cols.length > 0 ? 'Gérer' : 'Ranger dans un carnet'}
                </button>
                <button type="button" class="carnet-col-add-btn carnet-planner-add-btn" id="carnetAddPlannerBtn">
                    <i class="fa-solid fa-calendar-plus"></i> + Semainier
                </button>
            </div>

            <div class="carnet-margin-note">
                <div class="carnet-margin-header">
                    <span>📌 Astuces &amp; Notes d'Anne</span>
                    <button type="button" class="carnet-note-edit-btn" id="carnetNoteEditBtn">
                        <i class="fa-solid fa-pen"></i> ${entry.note && entry.note.trim() ? 'Modifier' : 'Ajouter une astuce'}
                    </button>
                </div>
                <div id="carnetNoteDisplay">${noteContentHtml}</div>
                <div id="carnetNoteEditor" class="carnet-note-editor hidden">
                    <textarea id="carnetNoteTextarea" rows="3" maxlength="1500" placeholder="Ex : 10 min de moins dans notre four, ajouter un zeste de citron...">${escapeHtml(entry.note || '')}</textarea>
                    <div class="carnet-note-editor-actions">
                        <button type="button" class="btn ghost-btn mini-btn" id="carnetNoteCancelBtn">Annuler</button>
                        <button type="button" class="btn primary-btn mini-btn" id="carnetNoteSaveBtn">
                            <i class="fa-solid fa-floppy-disk"></i> Enregistrer
                        </button>
                    </div>
                </div>
            </div>

            <div class="carnet-realization-box">
                ${realizationHtml}
            </div>
        </section>
    `;
}

function refreshOpenViewCarnetSection() {
    if (!currentViewingRecipe) return;
    const contentArea = document.getElementById('viewModalContentArea');
    const existing = document.getElementById('carnetFamilySection');
    if (!contentArea || !existing) return;
    const wrapper = document.createElement('div');
    wrapper.innerHTML = renderCarnetFamilySectionHtml(currentViewingRecipe);
    const nextSection = wrapper.firstElementChild;
    if (nextSection) {
        existing.replaceWith(nextSection);
        bindCarnetFamilySection(currentViewingRecipe, contentArea);
    }
}

function bindCarnetFamilySection(recipe, contentArea) {
    const section = contentArea.querySelector('#carnetFamilySection');
    if (!section || !recipe) return;

    section.querySelectorAll('.carnet-star-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const clicked = parseInt(btn.dataset.star, 10) || 0;
            const current = getRecipeNoteEntry(recipe.id).rating || 0;
            const next = clicked === current ? 0 : clicked;
            updateRecipeNoteEntry(recipe.id, { rating: next });
            refreshOpenViewCarnetSection();
            renderRecipes();
            showToast(next > 0 ? `Note enregistrée : ${next}/5 ★` : 'Note retirée.', 'info');
        });
    });

    section.querySelector('#carnetCookedIncBtn')?.addEventListener('click', () => {
        const current = getRecipeNoteEntry(recipe.id).cookedCount || 0;
        const nextCount = current + 1;
        updateRecipeNoteEntry(recipe.id, { cookedCount: nextCount, lastCookedAt: getTodayIsoDate() });
        refreshOpenViewCarnetSection();
        renderRecipes();
        showToast(`Bravo ! Cuisinée ${nextCount} fois 🍳`, 'success');
    });

    section.querySelector('#carnetCookedDecBtn')?.addEventListener('click', () => {
        const current = getRecipeNoteEntry(recipe.id).cookedCount || 0;
        if (current <= 0) return;
        const nextCount = current - 1;
        updateRecipeNoteEntry(recipe.id, {
            cookedCount: nextCount,
            lastCookedAt: nextCount === 0 ? null : getRecipeNoteEntry(recipe.id).lastCookedAt
        });
        refreshOpenViewCarnetSection();
        renderRecipes();
    });

    section.querySelector('#carnetAssignColBtn')?.addEventListener('click', () => {
        openAssignCollectionModal(recipe);
    });

    section.querySelector('#carnetAddPlannerBtn')?.addEventListener('click', () => {
        document.getElementById('viewRecipeModal')?.classList.add('hidden');
        openPlannerForRecipe(recipe);
    });

    const editNoteBtn = section.querySelector('#carnetNoteEditBtn');
    const noteDisplay = section.querySelector('#carnetNoteDisplay');
    const noteEditor = section.querySelector('#carnetNoteEditor');
    const noteTextarea = section.querySelector('#carnetNoteTextarea');
    const noteCancelBtn = section.querySelector('#carnetNoteCancelBtn');
    const noteSaveBtn = section.querySelector('#carnetNoteSaveBtn');

    if (editNoteBtn && noteDisplay && noteEditor && noteTextarea) {
        editNoteBtn.addEventListener('click', () => {
            noteDisplay.classList.add('hidden');
            noteEditor.classList.remove('hidden');
            editNoteBtn.classList.add('hidden');
            noteTextarea.focus();
        });
        noteCancelBtn?.addEventListener('click', () => {
            noteTextarea.value = getRecipeNoteEntry(recipe.id).note || '';
            noteEditor.classList.add('hidden');
            noteDisplay.classList.remove('hidden');
            editNoteBtn.classList.remove('hidden');
        });
        noteSaveBtn?.addEventListener('click', () => {
            const cleanNote = noteTextarea.value.trim();
            updateRecipeNoteEntry(recipe.id, { note: cleanNote });
            refreshOpenViewCarnetSection();
            renderRecipes();
            showToast(cleanNote ? 'Astuce enregistrée !' : 'Note supprimée.', 'success');
        });
    }

    const fileInput = section.querySelector('.carnet-result-file-input');
    if (fileInput) {
        fileInput.addEventListener('change', async () => {
            const file = fileInput.files && fileInput.files[0];
            if (!file || isUploadingResultPhoto) return;
            isUploadingResultPhoto = true;
            showToast('Enregistrement de votre photo de réalisation...', 'info');
            try {
                const url = await uploadResultPhotoForRecipe(recipe.id, file);
                if (url) {
                    updateRecipeNoteEntry(recipe.id, { resultPhotoUrl: url });
                    refreshOpenViewCarnetSection();
                    renderRecipes();
                    showToast('Photo de votre réalisation ajoutée ! 📸', 'success');
                }
            } catch (err) {
                console.error('Erreur upload photo réalisation:', err);
                showToast('Impossible d\'ajouter la photo pour le moment.', 'error');
            } finally {
                isUploadingResultPhoto = false;
                fileInput.value = '';
            }
        });
    }

    section.querySelector('.carnet-remove-result-btn')?.addEventListener('click', () => {
        if (!confirm('Retirer la photo de votre réalisation ?')) return;
        updateRecipeNoteEntry(recipe.id, { resultPhotoUrl: '' });
        refreshOpenViewCarnetSection();
        renderRecipes();
        showToast('Photo de réalisation retirée.', 'info');
    });

    section.querySelectorAll('.carnet-duo-card').forEach(btn => {
        btn.addEventListener('click', () => {
            const originImages = getRecipeImages(recipe).map(u => normalizeSafeImageUrl(u)).filter(Boolean);
            const resultUrl = normalizeSafeImageUrl(getRecipeNoteEntry(recipe.id).resultPhotoUrl);
            const gallery = [...originImages];
            if (resultUrl) gallery.push(resultUrl);
            if (gallery.length === 0) return;
            const kind = btn.dataset.lightboxKind;
            const startIdx = kind === 'result' && resultUrl ? gallery.length - 1 : 0;
            const caption = kind === 'result' ? `${recipe.title} — Notre réalisation` : recipe.title;
            openPhotoLightbox(gallery, startIdx, caption);
        });
    });
}

/* --- 12.4 EN-TÊTE COMPACT AU SCROLL --- */
function setupCompactStickyHeader() {
    const bar = document.getElementById('compactStickyBar');
    const brandBtn = document.getElementById('compactBrandBtn');
    const compactSearch = document.getElementById('compactSearchInput');
    const mainSearch = document.getElementById('searchInput');
    const compactAdd = document.getElementById('compactAddBtn');
    const compactTheme = document.getElementById('compactThemeBtn');
    if (!bar) return;

    const updateVisibility = () => {
        const hasModalOpen = document.body.classList.contains('modal-open');
        const shouldShow = window.scrollY > 240 && !hasModalOpen;
        bar.classList.toggle('hidden', !shouldShow);
        bar.setAttribute('aria-hidden', shouldShow ? 'false' : 'true');
    };

    window.addEventListener('scroll', updateVisibility, { passive: true });
    updateVisibility();

    if (brandBtn) {
        brandBtn.addEventListener('click', () => {
            window.scrollTo({ top: 0, behavior: 'smooth' });
        });
    }

    if (compactSearch && mainSearch) {
        let timer = null;
        compactSearch.addEventListener('input', () => {
            mainSearch.value = compactSearch.value;
            clearTimeout(timer);
            timer = setTimeout(() => renderRecipes(), 150);
        });
    }

    if (compactAdd) {
        compactAdd.addEventListener('click', () => {
            document.getElementById('addRecipeBtn')?.click();
        });
    }
    if (compactTheme) {
        compactTheme.addEventListener('click', () => {
            document.getElementById('themeToggleBtn')?.click();
        });
    }
}

/* ============================================================ */
/* 13. SEMAINIER, RAYONS DE COURSES & FUSION INTELLIGENTE (v28) */
/* ============================================================ */

function normalizeAisleToken(str) {
    return String(str || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[’']/g, "'")
        .replace(/\s+/g, ' ')
        .trim();
}

function classifyGroceryAisle(text) {
    const norm = normalizeAisleToken(text);
    const fallback = GROCERY_AISLES[GROCERY_AISLES.length - 1];
    if (!norm) return fallback;

    let bestAisle = null;
    let bestLen = 0;

    for (const aisle of GROCERY_AISLES) {
        if (!aisle.keywords || aisle.keywords.length === 0) continue;
        for (const kw of aisle.keywords) {
            const normKw = normalizeAisleToken(kw);
            if (!normKw) continue;
            if (norm.includes(normKw)) {
                // Vérification limite de mot pour éviter les faux positifs (ex: "sel" dans "selle" ou "bar" dans "barquette")
                const escaped = normKw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const re = new RegExp(`(?:^|[^a-z])${escaped}(?:s|x)?(?:[^a-z]|$)`, 'i');
                if (re.test(norm) && normKw.length > bestLen) {
                    bestLen = normKw.length;
                    bestAisle = aisle;
                }
            }
        }
    }
    return bestAisle || fallback;
}

function groupGroceryItemsByAisle(items) {
    const buckets = new Map();
    GROCERY_AISLES.forEach(a => buckets.set(a.id, []));

    items.forEach(item => {
        const aisle = classifyGroceryAisle(item.text);
        const list = buckets.get(aisle.id) || buckets.get('autres');
        list.push(item);
    });

    const result = [];
    GROCERY_AISLES.forEach(aisle => {
        const list = buckets.get(aisle.id);
        if (list && list.length > 0) {
            result.push({ aisle, items: list });
        }
    });
    return result;
}

function parseNumericToken(raw) {
    const str = String(raw || '').trim();
    if (!str) return null;
    if (str.includes('/')) {
        const parts = str.split('/');
        const num = parseFloat(parts[0]);
        const den = parseFloat(parts[1]);
        if (!den || isNaN(num) || isNaN(den)) return null;
        return num / den;
    }
    const val = parseFloat(str.replace(',', '.'));
    return Number.isFinite(val) && val > 0 ? val : null;
}

function canonicalizeUnitForMerge(rawUnit) {
    const u = normalizeAisleToken(rawUnit || '').replace(/\.$/, '');
    if (!u) return { group: 'count', factor: 1, label: '' };
    if (['g', 'gr', 'gramme', 'grammes'].includes(u)) return { group: 'mass', factor: 1, label: 'g' };
    if (['kg', 'kilo', 'kilos', 'kilogramme', 'kilogrammes'].includes(u)) return { group: 'mass', factor: 1000, label: 'g' };
    if (['mg'].includes(u)) return { group: 'mass', factor: 0.001, label: 'g' };
    if (['ml'].includes(u)) return { group: 'vol', factor: 1, label: 'ml' };
    if (['cl'].includes(u)) return { group: 'vol', factor: 10, label: 'ml' };
    if (['dl'].includes(u)) return { group: 'vol', factor: 100, label: 'ml' };
    if (['l', 'litre', 'litres'].includes(u)) return { group: 'vol', factor: 1000, label: 'ml' };
    if (/^(?:c\.?\s*(?:a|à)\s*s(?:oupe)?|cs|cuillere(?:s)?\s+a\s+soupe)$/.test(u)) return { group: 'tbsp', factor: 1, label: 'c. à soupe' };
    if (/^(?:c\.?\s*(?:a|à)\s*c(?:afe)?|cc|cuillere(?:s)?\s+a\s+cafe)$/.test(u)) return { group: 'tsp', factor: 1, label: 'c. à café' };
    if (['sachet', 'sachets'].includes(u)) return { group: 'sachet', factor: 1, label: 'sachet' };
    if (['tranche', 'tranches'].includes(u)) return { group: 'tranche', factor: 1, label: 'tranche' };
    if (['gousse', 'gousses'].includes(u)) return { group: 'gousse', factor: 1, label: 'gousse' };
    if (['pincee', 'pincees'].includes(u)) return { group: 'pincee', factor: 1, label: 'pincée' };
    if (['pot', 'pots'].includes(u)) return { group: 'pot', factor: 1, label: 'pot' };
    if (['boite', 'boites'].includes(u)) return { group: 'boite', factor: 1, label: 'boîte' };
    return null;
}

function formatMergedQuantity(value, group) {
    const formatNum = (n) => {
        if (Math.abs(n - Math.round(n)) < 0.01) return String(Math.round(n));
        if (n >= 10) return String(Math.round(n));
        return String(Number(n.toFixed(1))).replace('.', ',');
    };

    if (group === 'mass') {
        if (value >= 1000) return `${formatNum(value / 1000)} kg`;
        return `${formatNum(value)} g`;
    }
    if (group === 'vol') {
        if (value >= 1000) return `${formatNum(value / 1000)} L`;
        if (value >= 10 && Math.abs(value % 10) < 0.01) return `${formatNum(value / 10)} cl`;
        return `${formatNum(value)} ml`;
    }
    if (group === 'count') return formatNum(value);
    if (group === 'tbsp') return `${formatNum(value)} c. à soupe`;
    if (group === 'tsp') return `${formatNum(value)} c. à café`;
    if (group === 'sachet') return `${formatNum(value)} sachet${value > 1.01 ? 's' : ''}`;
    if (group === 'tranche') return `${formatNum(value)} tranche${value > 1.01 ? 's' : ''}`;
    if (group === 'gousse') return `${formatNum(value)} gousse${value > 1.01 ? 's' : ''}`;
    if (group === 'pincee') return `${formatNum(value)} pincée${value > 1.01 ? 's' : ''}`;
    if (group === 'pot') return `${formatNum(value)} pot${value > 1.01 ? 's' : ''}`;
    if (group === 'boite') return `${formatNum(value)} boîte${value > 1.01 ? 's' : ''}`;
    return formatNum(value);
}

function parseIngredientForMerge(rawText) {
    const original = String(rawText || '').trim();
    if (!original) return null;

    const unitRe = /^(?:(\d+\s*\/\s*\d+|\d+(?:[.,]\d+)?)\s*)(?:(kg|kilos?|kilogrammes?|gr|g|grammes?|mg|ml|cl|dl|litres?|l|c\.?\s*[aà]\s*soupe|c\.?\s*[aà]\s*caf[ée]|cuill[èe]res?\s+[aà]\s+soupe|cuill[èe]res?\s+[aà]\s+caf[ée]|cs|cc|sachets?|tranches?|gousses?|pinc[ée]es?|pots?|bo[îi]tes?)\.?\s+)?(.+)$/i;
    const match = original.match(unitRe);
    if (!match) return null;

    const qty = parseNumericToken(match[1]);
    if (qty === null) return null;

    const unitInfo = canonicalizeUnitForMerge(match[2] || '');
    if (!unitInfo) return null;

    let displayName = match[3].trim();
    const prepMatch = displayName.match(/^(de\s+|d['’]\s*|du\s+|des\s+)(.+)$/i);
    const prep = prepMatch ? prepMatch[1] : '';
    if (prepMatch) displayName = prepMatch[2].trim();

    let canonicalName = normalizeAisleToken(displayName)
        .replace(/\(.*?\)/g, '')
        .replace(/[.,;:!?]+$/g, '')
        .trim();
    if (canonicalName.length < 2) return null;
    if (canonicalName.endsWith('s') && canonicalName.length > 4 && !/(?:raisin|radis|mais|couscous|anchois|pois|epinards)$/.test(canonicalName)) {
        canonicalName = canonicalName.slice(0, -1);
    }

    return {
        original,
        baseQty: qty * unitInfo.factor,
        group: unitInfo.group,
        prep: prep ? prep.trim() + (prep.includes("'") || prep.includes("’") ? '' : ' ') : '',
        displayName,
        canonicalName
    };
}

function mergeIngredientEntries(entries) {
    const mergedMap = new Map();
    const unmerged = [];
    let fusionCount = 0;

    entries.forEach(({ text, recipeTitle }) => {
        const cleanText = String(text || '').trim();
        if (!cleanText) return;
        const parsed = parseIngredientForMerge(cleanText);
        if (!parsed) {
            const normKey = normalizeAisleToken(cleanText);
            const existingUn = unmerged.find(u => u.normKey === normKey);
            if (existingUn) {
                if (recipeTitle && !existingUn.recipes.includes(recipeTitle)) {
                    existingUn.recipes.push(recipeTitle);
                }
                existingUn.mergedCount += 1;
                fusionCount += 1;
            } else {
                unmerged.push({
                    normKey,
                    text: cleanText,
                    recipes: recipeTitle ? [recipeTitle] : [],
                    mergedCount: 1
                });
            }
            return;
        }

        const key = `${parsed.canonicalName}__${parsed.group}`;
        if (mergedMap.has(key)) {
            const bucket = mergedMap.get(key);
            bucket.baseQty += parsed.baseQty;
            bucket.mergedCount += 1;
            if (recipeTitle && !bucket.recipes.includes(recipeTitle)) {
                bucket.recipes.push(recipeTitle);
            }
            fusionCount += 1;
        } else {
            mergedMap.set(key, {
                ...parsed,
                recipes: recipeTitle ? [recipeTitle] : [],
                mergedCount: 1
            });
        }
    });

    const out = [];
    mergedMap.forEach(bucket => {
        let formatted = '';
        if (bucket.mergedCount === 1) {
            formatted = bucket.original;
        } else {
            const qtyStr = formatMergedQuantity(bucket.baseQty, bucket.group);
            const sep = bucket.group === 'count' ? ' ' : (bucket.prep ? ` ${bucket.prep}` : ' ');
            formatted = `${qtyStr}${sep}${bucket.displayName}`.replace(/\s+/g, ' ').trim();
        }
        out.push({
            text: formatted,
            recipeTitle: bucket.recipes.length > 0 ? bucket.recipes.join(', ') : null,
            mergedCount: bucket.mergedCount
        });
    });

    unmerged.forEach(u => {
        out.push({
            text: u.text,
            recipeTitle: u.recipes.length > 0 ? u.recipes.join(', ') : null,
            mergedCount: u.mergedCount
        });
    });

    return { items: out, fusionCount };
}

function createEmptyMealPlan() {
    const days = {};
    PLANNER_DAYS.forEach(d => {
        days[d.key] = { midi: null, soir: null };
    });
    return { days };
}

function normalizeMealSlot(slot) {
    if (!slot || typeof slot !== 'object') return null;
    const title = String(slot.title || '').trim().slice(0, 100);
    if (!title) return null;
    const basePortions = Math.max(1, Math.min(24, parseInt(slot.basePortions, 10) || 4));
    const portions = Math.max(1, Math.min(24, parseInt(slot.portions, 10) || basePortions));
    return {
        recipeId: slot.recipeId !== null && slot.recipeId !== undefined && slot.recipeId !== '' ? String(slot.recipeId) : null,
        title,
        portions,
        basePortions
    };
}

function normalizeMealPlan(raw) {
    const empty = createEmptyMealPlan();
    if (!raw || typeof raw !== 'object' || !raw.days || typeof raw.days !== 'object') {
        return empty;
    }
    PLANNER_DAYS.forEach(d => {
        const src = raw.days[d.key];
        if (src && typeof src === 'object') {
            empty.days[d.key] = {
                midi: normalizeMealSlot(src.midi),
                soir: normalizeMealSlot(src.soir)
            };
        }
    });
    return empty;
}

function getPlannerPlannedCount() {
    if (!carnetMeta.mealPlan || !carnetMeta.mealPlan.days) return 0;
    let count = 0;
    PLANNER_DAYS.forEach(d => {
        const dayObj = carnetMeta.mealPlan.days[d.key];
        if (!dayObj) return;
        if (dayObj.midi) count++;
        if (dayObj.soir) count++;
    });
    return count;
}

function updatePlannerCountBadge() {
    const count = getPlannerPlannedCount();
    const badgeText = count > 99 ? '99+' : String(count);
    const badge = document.getElementById('plannerCountBadge');
    if (badge) {
        badge.textContent = badgeText;
        badge.classList.toggle('hidden', count === 0);
    }
    const mobBadge = document.getElementById('mobPlannerCountBadge');
    if (mobBadge) {
        mobBadge.textContent = badgeText;
        mobBadge.classList.toggle('hidden', count === 0);
    }
    const summary = document.getElementById('plannerPlannedSummary');
    if (summary) {
        summary.textContent = `${count} repas planifié${count > 1 ? 's' : ''}`;
    }
}

function ensureMealPlanInitialized() {
    if (!carnetMeta.mealPlan || !carnetMeta.mealPlan.days) {
        carnetMeta.mealPlan = createEmptyMealPlan();
    }
    PLANNER_DAYS.forEach(d => {
        if (!carnetMeta.mealPlan.days[d.key]) {
            carnetMeta.mealPlan.days[d.key] = { midi: null, soir: null };
        }
    });
}

function openPlannerModal() {
    const modal = document.getElementById('plannerModal');
    if (!modal) return;
    ensureMealPlanInitialized();
    renderPlannerGrid();
    modal.classList.remove('hidden');
    syncBodyModalLock();
}

function closePlannerModal() {
    const modal = document.getElementById('plannerModal');
    if (modal) modal.classList.add('hidden');
    plannerAssignRecipePending = null;
    syncBodyModalLock();
}

function openPlannerForRecipe(recipe) {
    if (!recipe) return;
    plannerAssignRecipePending = recipe;
    openPlannerModal();
}

function assignSlotMeal(dayKey, mealKey, entry) {
    ensureMealPlanInitialized();
    carnetMeta.mealPlan.days[dayKey][mealKey] = entry ? normalizeMealSlot(entry) : null;
    saveCarnetMetaLocal(true);
    scheduleCarnetMetaCloudSync();
    updatePlannerCountBadge();
    renderPlannerGrid();
}

function getRecipeBasePortionsFast(recipe) {
    if (!recipe || !recipe.content) return 4;
    const explicit = detectExplicitServings(recipe.content);
    return explicit !== null ? explicit : 4;
}

function renderPlannerGrid() {
    const grid = document.getElementById('plannerDaysGrid');
    const banner = document.getElementById('plannerAssignBanner');
    const bannerText = document.getElementById('plannerAssignBannerText');
    if (!grid) return;

    ensureMealPlanInitialized();
    updatePlannerCountBadge();

    if (banner && bannerText) {
        if (plannerAssignRecipePending) {
            bannerText.innerHTML = `Touchez un créneau pour y placer <strong>« ${escapeHtml(plannerAssignRecipePending.title)} »</strong> :`;
            banner.classList.remove('hidden');
        } else {
            banner.classList.add('hidden');
        }
    }

    const todayJsDay = new Date().getDay();
    grid.innerHTML = '';

    PLANNER_DAYS.forEach(day => {
        const isToday = day.jsDay === todayJsDay;
        const daySlots = carnetMeta.mealPlan.days[day.key] || { midi: null, soir: null };
        const card = document.createElement('div');
        card.className = `planner-day-card ${isToday ? 'is-today' : ''}`;

        let slotsHtml = '';
        [
            { key: 'midi', label: '☀️ Midi' },
            { key: 'soir', label: '🌙 Soir' }
        ].forEach(slotMeta => {
            const slot = daySlots[slotMeta.key];
            if (!slot) {
                slotsHtml += `
                    <button type="button" class="planner-slot-empty ${plannerAssignRecipePending ? 'is-assign-target' : ''}" data-day="${day.key}" data-meal="${slotMeta.key}">
                        <span class="planner-slot-label">${slotMeta.label}</span>
                        <span class="planner-slot-plus"><i class="fa-solid fa-plus"></i> ${plannerAssignRecipePending ? 'Placer ici' : 'Choisir'}</span>
                    </button>
                `;
            } else {
                const linkedRecipe = slot.recipeId ? currentRecipes.find(r => String(r.id) === String(slot.recipeId)) : null;
                const imgs = linkedRecipe ? getRecipeImages(linkedRecipe) : [];
                const thumbUrl = imgs.length > 0 ? sanitizeImageUrl(imgs[0]) : '';
                slotsHtml += `
                    <div class="planner-slot-filled ${plannerAssignRecipePending ? 'is-assign-target' : ''}" data-day="${day.key}" data-meal="${slotMeta.key}">
                        <div class="planner-slot-top">
                            <span class="planner-slot-label">${slotMeta.label}</span>
                            <div class="planner-slot-actions">
                                <button type="button" class="planner-slot-icon-btn" data-act="change" data-day="${day.key}" data-meal="${slotMeta.key}" title="Changer ce repas" aria-label="Changer ce repas"><i class="fa-solid fa-rotate"></i></button>
                                <button type="button" class="planner-slot-icon-btn danger" data-act="remove" data-day="${day.key}" data-meal="${slotMeta.key}" title="Retirer ce repas" aria-label="Retirer ce repas"><i class="fa-solid fa-xmark"></i></button>
                            </div>
                        </div>
                        <div class="planner-slot-main">
                            ${thumbUrl ? `<img src="${thumbUrl}" class="planner-slot-thumb" alt="${escapeHtml(slot.title)}">` : ''}
                            <button type="button" class="planner-slot-title-btn ${linkedRecipe ? 'is-linked' : ''}" data-act="${linkedRecipe ? 'open' : 'change'}" data-day="${day.key}" data-meal="${slotMeta.key}" title="${linkedRecipe ? 'Ouvrir la fiche recette' : 'Modifier ce repas'}">
                                ${escapeHtml(slot.title)}
                            </button>
                        </div>
                        ${linkedRecipe ? `
                            <div class="planner-slot-portions">
                                <button type="button" class="planner-p-btn" data-act="dec" data-day="${day.key}" data-meal="${slotMeta.key}" aria-label="Moins de personnes">−</button>
                                <span>${slot.portions} pers.</span>
                                <button type="button" class="planner-p-btn" data-act="inc" data-day="${day.key}" data-meal="${slotMeta.key}" aria-label="Plus de personnes">+</button>
                            </div>
                        ` : `<span class="planner-custom-badge">Repas libre</span>`}
                    </div>
                `;
            }
        });

        card.innerHTML = `
            <div class="planner-day-header">
                <span class="planner-day-name">${escapeHtml(day.label)}</span>
                ${isToday ? '<span class="planner-today-pill">Aujourd\'hui</span>' : ''}
            </div>
            <div class="planner-day-slots">${slotsHtml}</div>
        `;

        card.querySelectorAll('.planner-slot-empty').forEach(btn => {
            btn.addEventListener('click', () => {
                const dk = btn.dataset.day;
                const mk = btn.dataset.meal;
                if (plannerAssignRecipePending) {
                    const r = plannerAssignRecipePending;
                    const baseP = getRecipeBasePortionsFast(r);
                    plannerAssignRecipePending = null;
                    assignSlotMeal(dk, mk, { recipeId: r.id, title: r.title, portions: baseP, basePortions: baseP });
                    showToast(`« ${r.title} » ajoutée au semainier !`, 'success');
                } else {
                    openPlannerPickModal(dk, mk);
                }
            });
        });

        card.querySelectorAll('.planner-slot-filled').forEach(slotEl => {
            const dk = slotEl.dataset.day;
            const mk = slotEl.dataset.meal;
            if (plannerAssignRecipePending) {
                slotEl.addEventListener('click', (e) => {
                    if (e.target.closest('button')) return;
                    const r = plannerAssignRecipePending;
                    const baseP = getRecipeBasePortionsFast(r);
                    plannerAssignRecipePending = null;
                    assignSlotMeal(dk, mk, { recipeId: r.id, title: r.title, portions: baseP, basePortions: baseP });
                    showToast(`Créneau mis à jour avec « ${r.title} » !`, 'success');
                });
            }
        });

        card.querySelectorAll('[data-act]').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const act = btn.dataset.act;
                const dk = btn.dataset.day;
                const mk = btn.dataset.meal;
                const current = carnetMeta.mealPlan.days[dk]?.[mk];

                if (plannerAssignRecipePending && (act === 'change' || act === 'open')) {
                    const r = plannerAssignRecipePending;
                    const baseP = getRecipeBasePortionsFast(r);
                    plannerAssignRecipePending = null;
                    assignSlotMeal(dk, mk, { recipeId: r.id, title: r.title, portions: baseP, basePortions: baseP });
                    showToast(`Créneau mis à jour avec « ${r.title} » !`, 'success');
                    return;
                }

                if (act === 'remove') {
                    assignSlotMeal(dk, mk, null);
                } else if (act === 'change') {
                    openPlannerPickModal(dk, mk);
                } else if (act === 'open' && current?.recipeId) {
                    const rec = currentRecipes.find(r => String(r.id) === String(current.recipeId));
                    if (rec) {
                        closePlannerModal();
                        openViewModal(rec);
                    }
                } else if (act === 'inc' && current) {
                    assignSlotMeal(dk, mk, { ...current, portions: Math.min(24, current.portions + 1) });
                } else if (act === 'dec' && current) {
                    assignSlotMeal(dk, mk, { ...current, portions: Math.max(1, current.portions - 1) });
                }
            });
        });

        grid.appendChild(card);
    });
}

function openPlannerPickModal(dayKey, mealKey) {
    const modal = document.getElementById('plannerPickModal');
    const titleEl = document.getElementById('plannerPickSlotTitle');
    const searchInput = document.getElementById('plannerPickSearchInput');
    const customInput = document.getElementById('plannerCustomMealInput');
    if (!modal) return;

    activePlannerPickSlot = { dayKey, mealKey };
    activePlannerPickFilter = 'all';

    const dayObj = PLANNER_DAYS.find(d => d.key === dayKey);
    const mealLabel = mealKey === 'midi' ? '☀️ Midi' : '🌙 Soir';
    if (titleEl) {
        titleEl.innerHTML = `<i class="fa-solid fa-utensils accent-icon"></i> ${escapeHtml(dayObj ? dayObj.label : dayKey)} — ${mealLabel}`;
    }
    if (searchInput) searchInput.value = '';
    if (customInput) customInput.value = '';
    document.querySelectorAll('.planner-pick-pill').forEach(p => {
        p.classList.toggle('active', p.dataset.pickFilter === 'all');
    });

    renderPlannerPickList();
    modal.classList.remove('hidden');
    syncBodyModalLock();
}

function closePlannerPickModal() {
    const modal = document.getElementById('plannerPickModal');
    if (modal) modal.classList.add('hidden');
    activePlannerPickSlot = null;
    syncBodyModalLock();
}

function renderPlannerPickList() {
    const listEl = document.getElementById('plannerPickRecipesList');
    const searchInput = document.getElementById('plannerPickSearchInput');
    if (!listEl) return;

    const term = normalizeSuggestionToken(searchInput ? searchInput.value : '');
    const filtered = currentRecipes.filter(r => {
        const matchesTerm = !term || normalizeSuggestionToken(r.title || '').includes(term);
        if (!matchesTerm) return false;
        if (activePlannerPickFilter === 'fav') return favoriteRecipeIds.has(String(r.id));
        if (['plat', 'entree', 'dessert', 'boisson'].includes(activePlannerPickFilter)) {
            return r.type === activePlannerPickFilter;
        }
        return true;
    }).sort((a, b) => {
        const favDiff = (favoriteRecipeIds.has(String(b.id)) ? 1 : 0) - (favoriteRecipeIds.has(String(a.id)) ? 1 : 0);
        if (favDiff !== 0) return favDiff;
        return String(a.title || '').localeCompare(String(b.title || ''), 'fr', { sensitivity: 'base' });
    });

    if (filtered.length === 0) {
        listEl.innerHTML = `<p class="collection-empty-note">Aucune recette trouvée pour ce filtre.</p>`;
        return;
    }

    const typeEmoji = { entree: '🥗', plat: '🍲', dessert: '🍰', boisson: '🍹' };
    listEl.innerHTML = filtered.map(r => {
        const imgs = getRecipeImages(r);
        const thumb = imgs.length > 0 ? sanitizeImageUrl(imgs[0]) : '';
        const meta = extractRecipeCardMeta(r);
        return `
            <button type="button" class="planner-pick-item" data-recipe-id="${escapeHtml(String(r.id))}">
                ${thumb ? `<img src="${thumb}" class="planner-pick-thumb" alt="${escapeHtml(r.title)}" loading="lazy">` : `<span class="planner-pick-emoji">${typeEmoji[r.type] || '🍽️'}</span>`}
                <div class="planner-pick-info">
                    <div class="planner-pick-title">${escapeHtml(r.title)}</div>
                    <div class="planner-pick-meta">
                        ${meta.duration ? `<span>⏱ ${escapeHtml(meta.duration)}</span>` : ''}
                        ${favoriteRecipeIds.has(String(r.id)) ? '<span>❤️ Favori</span>' : ''}
                    </div>
                </div>
                <i class="fa-solid fa-plus planner-pick-plus"></i>
            </button>
        `;
    }).join('');

    listEl.querySelectorAll('.planner-pick-item').forEach(btn => {
        btn.addEventListener('click', () => {
            if (!activePlannerPickSlot) return;
            const rec = currentRecipes.find(r => String(r.id) === String(btn.dataset.recipeId));
            if (!rec) return;
            const baseP = getRecipeBasePortionsFast(rec);
            assignSlotMeal(activePlannerPickSlot.dayKey, activePlannerPickSlot.mealKey, {
                recipeId: rec.id,
                title: rec.title,
                portions: baseP,
                basePortions: baseP
            });
            closePlannerPickModal();
            showToast(`« ${rec.title} » ajoutée au semainier !`, 'success');
        });
    });
}

function autoFillPlannerEmptySlots() {
    ensureMealPlanInitialized();
    const emptySlots = [];
    PLANNER_DAYS.forEach(d => {
        ['midi', 'soir'].forEach(mk => {
            if (!carnetMeta.mealPlan.days[d.key][mk]) emptySlots.push({ dayKey: d.key, mealKey: mk });
        });
    });

    if (emptySlots.length === 0) {
        showToast('Tous les créneaux sont déjà remplis !', 'info');
        return;
    }

    const usedIds = new Set();
    PLANNER_DAYS.forEach(d => {
        ['midi', 'soir'].forEach(mk => {
            const s = carnetMeta.mealPlan.days[d.key][mk];
            if (s && s.recipeId) usedIds.add(String(s.recipeId));
        });
    });

    let candidates = currentRecipes.filter(r => r.type === 'plat' || r.type === 'entree');
    if (candidates.length < 3) candidates = [...currentRecipes];
    if (candidates.length === 0) {
        showToast('Ajoutez d\'abord des recettes dans votre carnet.', 'info');
        return;
    }

    // Mélange léger en privilégiant les favoris et les mieux notées
    candidates = candidates
        .filter(r => !usedIds.has(String(r.id)))
        .map(r => {
            const entry = getRecipeNoteEntry(r.id);
            const score = (favoriteRecipeIds.has(String(r.id)) ? 3 : 0) + (entry.rating || 0) + Math.random() * 2.5;
            return { r, score };
        })
        .sort((a, b) => b.score - a.score)
        .map(x => x.r);

    if (candidates.length === 0) {
        showToast('Toutes vos recettes adaptées sont déjà dans la semaine !', 'info');
        return;
    }

    let filled = 0;
    emptySlots.forEach((slot, idx) => {
        const rec = candidates[idx];
        if (!rec) return;
        const baseP = getRecipeBasePortionsFast(rec);
        carnetMeta.mealPlan.days[slot.dayKey][slot.mealKey] = {
            recipeId: rec.id,
            title: rec.title,
            portions: baseP,
            basePortions: baseP
        };
        filled++;
    });

    if (filled > 0) {
        saveCarnetMetaLocal(true);
        scheduleCarnetMetaCloudSync();
        updatePlannerCountBadge();
        renderPlannerGrid();
        showToast(`${filled} créneau${filled > 1 ? 'x' : ''} rempli${filled > 1 ? 's' : ''} depuis votre carnet !`, 'success');
    }
}

function sharePlannerMenu() {
    ensureMealPlanInitialized();
    const lines = ["📅 *Menu de la semaine (Livre de recettes d'Anne)* :"];
    let any = false;
    PLANNER_DAYS.forEach(d => {
        const dayObj = carnetMeta.mealPlan.days[d.key];
        const midi = dayObj?.midi;
        const soir = dayObj?.soir;
        if (!midi && !soir) return;
        any = true;
        lines.push('', `*${d.label}*`);
        if (midi) lines.push(`☀️ Midi : ${midi.title}${midi.recipeId ? ` (${midi.portions} pers.)` : ''}`);
        if (soir) lines.push(`🌙 Soir : ${soir.title}${soir.recipeId ? ` (${soir.portions} pers.)` : ''}`);
    });
    if (!any) {
        showToast('Planifiez au moins un repas avant de partager.', 'info');
        return;
    }
    const text = lines.join('\n');
    if (navigator.share) {
        navigator.share({ title: 'Menu de la semaine', text }).catch(() => { });
    } else {
        copyTextWithFallback(text)
            .then(() => showToast('Menu copié dans le presse-papier !', 'success'))
            .catch(() => showToast('Impossible de copier automatiquement.', 'error'));
    }
}

function generateWeeklyGroceryFromPlanner() {
    ensureMealPlanInitialized();
    const rawEntries = [];
    let linkedCount = 0;

    PLANNER_DAYS.forEach(d => {
        ['midi', 'soir'].forEach(mk => {
            const slot = carnetMeta.mealPlan.days[d.key][mk];
            if (!slot || !slot.recipeId) return;
            const rec = currentRecipes.find(r => String(r.id) === String(slot.recipeId));
            if (!rec || !rec.content) return;
            const { ingredients } = parseRecipeContentIntoStructured(rec.content);
            if (!ingredients || ingredients.length === 0) return;
            linkedCount++;
            ingredients.forEach(ing => {
                const scaled = scaleIngredientAmount(ing, slot.portions, slot.basePortions || 4);
                rawEntries.push({ text: scaled, recipeTitle: rec.title });
            });
        });
    });

    if (rawEntries.length === 0) {
        showToast('Planifiez au moins une recette contenant des ingrédients pour générer les courses.', 'info');
        return;
    }

    const { items: mergedItems, fusionCount } = mergeIngredientEntries(rawEntries);
    const existingUnchecked = new Set(
        groceryList.filter(i => !i.checked).map(i => normalizeAisleToken(i.text))
    );

    let added = 0;
    mergedItems.forEach((item, idx) => {
        const norm = normalizeAisleToken(item.text);
        if (norm && existingUnchecked.has(norm)) return;
        if (norm) existingUnchecked.add(norm);
        groceryList.push({
            id: 'g_' + Date.now() + '_w' + idx + '_' + Math.random().toString(36).slice(2, 6),
            text: item.text,
            checked: false,
            recipeTitle: item.recipeTitle,
            ...(item.mergedCount > 1 ? { mergedCount: item.mergedCount } : {})
        });
        added++;
    });

    setGroceryViewMode('by-aisle', true);
    saveGroceryToStorage(true);
    closePlannerModal();
    openGroceryModal();

    const fusionMsg = fusionCount > 0 ? `, ${fusionCount} fusion${fusionCount > 1 ? 's' : ''} intelligente${fusionCount > 1 ? 's' : ''}` : '';
    showToast(`${added} article${added > 1 ? 's' : ''} généré${added > 1 ? 's' : ''} depuis ${linkedCount} recette${linkedCount > 1 ? 's' : ''}${fusionMsg} !`, 'success');
}

function setupPlannerUI() {
    const openBtns = [
        document.getElementById('openPlannerBtn'),
        document.getElementById('mobPlannerBtn')
    ];
    openBtns.forEach(btn => {
        if (btn && !btn.dataset.bound) {
            btn.dataset.bound = '1';
            btn.addEventListener('click', openPlannerModal);
        }
    });

    document.getElementById('plannerCloseBtn')?.addEventListener('click', closePlannerModal);
    document.getElementById('plannerPickCloseBtn')?.addEventListener('click', closePlannerPickModal);

    document.getElementById('cancelPlannerAssignBtn')?.addEventListener('click', () => {
        plannerAssignRecipePending = null;
        renderPlannerGrid();
    });

    document.getElementById('autoFillPlannerBtn')?.addEventListener('click', autoFillPlannerEmptySlots);
    document.getElementById('sharePlannerBtn')?.addEventListener('click', sharePlannerMenu);
    document.getElementById('plannerGenerateGroceryBtn')?.addEventListener('click', generateWeeklyGroceryFromPlanner);

    document.getElementById('clearPlannerBtn')?.addEventListener('click', () => {
        if (getPlannerPlannedCount() === 0) return;
        if (!confirm('Vider tout le menu de la semaine ?')) return;
        carnetMeta.mealPlan = createEmptyMealPlan();
        saveCarnetMetaLocal(true);
        scheduleCarnetMetaCloudSync();
        updatePlannerCountBadge();
        renderPlannerGrid();
        showToast('Semainier vidé.', 'info');
    });

    const customForm = document.getElementById('plannerCustomMealForm');
    const customInput = document.getElementById('plannerCustomMealInput');
    if (customForm && customInput) {
        customForm.addEventListener('submit', (e) => {
            e.preventDefault();
            if (!activePlannerPickSlot) return;
            const title = customInput.value.trim();
            if (!title) return;
            assignSlotMeal(activePlannerPickSlot.dayKey, activePlannerPickSlot.mealKey, {
                recipeId: null,
                title,
                portions: 4,
                basePortions: 4
            });
            customInput.value = '';
            closePlannerPickModal();
            showToast(`« ${title} » noté dans le semainier !`, 'success');
        });
    }

    const pickSearch = document.getElementById('plannerPickSearchInput');
    if (pickSearch) {
        pickSearch.addEventListener('input', renderPlannerPickList);
    }

    document.querySelectorAll('.planner-pick-pill').forEach(pill => {
        pill.addEventListener('click', () => {
            activePlannerPickFilter = pill.dataset.pickFilter || 'all';
            document.querySelectorAll('.planner-pick-pill').forEach(p => p.classList.toggle('active', p === pill));
            renderPlannerPickList();
        });
    });
}
