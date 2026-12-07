// Marks a finished build (dist/) as not indexable: staging.flutterperu.com and the PR previews serve the same
// pages as production, so search engines must ignore them. Workers Static Assets applies every matching
// rule of dist/_headers, so the header reaches pages, files and the brand downloads alike.
import { appendFileSync, existsSync } from 'node:fs';

const file = 'dist/_headers';
if (!existsSync(file)) throw new Error(`${file} not found: run the build first`);
appendFileSync(file, '\n# Added by scripts/noindex.mjs (staging and PR previews).\n/*\n  X-Robots-Tag: noindex, nofollow\n');
console.log(`${file}: X-Robots-Tag noindex added`);
