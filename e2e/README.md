# Tests visuels du créateur d'itinéraire

Playwright + un petit harnais Vite (`harness/`) qui monte l'îlot `RouteBuilder` dans la coquille
du layout (navbar fixe + conteneur), **sans Rails, Keycloak ni BRouter**. Tout le réseau est simulé
(`tests/fixtures.ts`) : API Rails, BRouter, fonds de carte (fond uni), tuiles d'altitude
(relief fictif), horloge figée au 20/06/2026. Les captures sont donc déterministes.

Projets (`playwright.config.ts`) : `desktop` 1440×900, `laptop` 1024×700, `mobile` (Pixel 7
portrait), `mobile-landscape`. Chacun a ses références dans `tests/__screenshots__/<projet>/`
(versionnées). Densité de pixels forcée à 1 : le rendu GL logiciel est sinon très lent.

## Utilisation

```bash
cd e2e
npm install && npx playwright install chromium   # une fois
npm test                       # compare aux références
npm run update                 # régénère après un changement visuel voulu
npx playwright test --project=mobile -g "chargé"
npm run report                 # rapport HTML (diffs) après un échec
```

Le serveur Vite du harnais démarre tout seul (port 4173). La suite complète prend ~9 min
(rendu WebGL logiciel) : cibler un projet (`--project=mobile`) pendant le développement.

## Limites

- Les références dépendent des polices du système (les emojis du menu « Fond de carte »
  s'affichent en carrés ici). Pour la CI, les générer dans l'image Docker officielle Playwright.
- Ignorés : profil d'altitude replié sur téléphone (pas d'en-tête cliquable) et menu ⋯ en paysage
  (bouton introuvable, à examiner).
- Playwright est installé ici et pas à la racine : le `node_modules` du projet vient de Docker
  (store pnpm différent), `pnpm add` y échoue.
- Ajouter une route d'API appelée par le créateur : la simuler dans `mockBackend`
  (sinon elle répond 404 et l'appli affiche son erreur).
