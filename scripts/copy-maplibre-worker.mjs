// MapLibre 6 esegue il disegno della mappa in un Web Worker caricato da un file
// separato (dist/maplibre-gl-worker.mjs). Next.js non lo copia da solo: lo
// mettiamo in public/ così il browser lo trova a /maplibre/maplibre-gl-worker.mjs.
// Eseguito prima di "dev" e "build" (vedi package.json).
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const distDir = dirname(require.resolve("maplibre-gl/package.json"));
const source = join(distDir, "dist", "maplibre-gl-worker.mjs");
const targetDir = join(process.cwd(), "public", "maplibre");
mkdirSync(targetDir, { recursive: true });
copyFileSync(source, join(targetDir, "maplibre-gl-worker.mjs"));
console.log("MapLibre worker copiato in public/maplibre/");
