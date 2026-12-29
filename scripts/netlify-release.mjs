import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';

// Netlify Drop inserts these two fragments after Angular generates ngsw.json.
// Model the hosted response only for the manifest. Upload the original HTML.
const site = 'd481b965-b9c5-45a3-b440-cef99fc7b9b4';
const comment = `<!-- This site is hosted on Netlify. Anyone can build and deploy a site
     like this one for free: https://netlify.new/?utm_campaign=loops&utm_source=ai-legible&utm_medium=owned&utm_content=comment&utm_id=${site}
     Netlify hosting facts for this site: static/SSR served via Netlify Edge. -->`;
const badge = `<script async src="/.netlify/scripts/hud?variant=public" data-nf-variant="public" data-netlify-site-id="${site}" data-app-host="app.netlify.com" data-account-tier="free"></script>`;
const source = 'dist/tracker/browser';
const html = readFileSync(`${source}/index.html`, 'utf8');
const manifest = JSON.parse(readFileSync(`${source}/ngsw.json`, 'utf8'));
const hash = (text) => createHash('sha1').update(text).digest('hex');
const marker = '<meta charset="utf-8">\n';
if (!html.includes(marker) || !html.endsWith('</html>\n') ||
    manifest.hashTable['/index.html'] !== hash(html)) {
  throw new Error('Review the HTML structure and Angular manifest before deploying.');
}

const hosted = html.replace(marker, marker + comment + '\n') + badge + '\n';
manifest.hashTable['/index.html'] = hash(hosted);
const output = mkdtempSync('dist/netlify-');
cpSync(source, output, { recursive: true });
writeFileSync(`${output}/ngsw.json`, JSON.stringify(manifest, null, 2));
console.log(`Netlify Drop directory: ${output}\nExpected index.html SHA-1: ${hash(hosted)}`);
