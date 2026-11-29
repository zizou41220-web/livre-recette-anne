# Déploiement de la fonction sécurisée `recipe-proxy` (Supabase Edge Function)

Cette Edge Function permet à **Livre de recettes d'Anne** :
1. **De garder votre clé API Google Gemini 100 % secrète** sur les serveurs Supabase (elle n'est plus jamais stockée en clair dans la table `recipes` ni exposée dans le navigateur).
2. **D'importer des recettes web (Marmiton, Cookeo, 750g, etc.) sans passer par des proxys CORS publics lents ou bloqués**.

L'application détecte automatiquement si `recipe-proxy` est déployée. Tant qu'elle ne l'est pas, l'application continue de fonctionner en mode classique (clé locale + proxys CORS rapides en parallèle).

---

## Option A — Depuis le tableau de bord Supabase (le plus simple, sans rien installer)

1. Ouvrez votre projet sur [app.supabase.com](https://app.supabase.com).
2. Dans le menu de gauche, cliquez sur **Edge Functions** → **Create a new function** (ou **Deploy a new function**).
3. Nommez la fonction exactement : **`recipe-proxy`**.
4. **Désactivez** l'option *Enforce JWT Verification* (ou vérifiez qu'elle accepte la clé `anon` publique) afin que l'application PWA puisse l'appeler directement.
5. Copiez-collez tout le contenu du fichier [`supabase/functions/recipe-proxy/index.ts`](./functions/recipe-proxy/index.ts) et cliquez sur **Deploy**.
6. Dans **Project Settings** → **Edge Functions** → **Secrets** (ou directement dans l'onglet *Secrets* de la fonction), ajoutez un secret :
   * **Name :** `GEMINI_API_KEY`
   * **Value :** votre clé Google AI Studio (`AIzaSy...`)

---

## Option B — En ligne de commande (Supabase CLI)

Si vous utilisez la CLI Supabase sur votre ordinateur :

```bash
supabase login
supabase link --project-ref iwtuwtvgrocmxfkmidlk
supabase secrets set GEMINI_API_KEY=VOTRE_CLE_AIzaSy...
supabase functions deploy recipe-proxy --no-verify-jwt
```

---

## Nettoyage de l'ancienne clé stockée dans `recipes`

Une fois la fonction déployée avec le secret `GEMINI_API_KEY` :
1. Ouvrez **Livre de recettes d'Anne** et cliquez sur **IA Gemini** (ou actualisez avec `Ctrl + F5`).
2. Le bandeau vert **« Mode Sécurisé Serveur Actif »** apparaît automatiquement.
3. Cliquez sur le bouton **« Nettoyer l'ancienne clé cloud »** dans la fenêtre IA, ou exécutez dans **SQL Editor** sur Supabase :

```sql
DELETE FROM recipes WHERE title = '__APP_CONFIG__';
```
