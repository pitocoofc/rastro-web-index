// Gera o indice de busca leve para a pagina estatica em ./docs.
// Le os JSONL de ./dados e grava ./docs/indice/manifest.json + parte-NN.json
// Uso: node build_site.mjs [--dados-extra=E:/rastro-web-index/dados]
// (tambem le os diretorios de RASTRO_DADOS_EXTRA, separados por ';')

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(ROOT, 'dados');
const extraArg = process.argv.find((a) => a.startsWith('--dados-extra='));
const EXTRA_DIRS = (extraArg ? extraArg.slice('--dados-extra='.length) : (process.env.RASTRO_DADOS_EXTRA || '')).split(';').map((s) => s.trim()).filter(Boolean);
const DATA_DIRS = [DATA_DIR, ...EXTRA_DIRS].filter((d) => fs.existsSync(d));
const OUT_DIR = path.join(ROOT, 'docs', 'indice');
const PART_SIZE = 2000;

const CAMPOS = ['id', 'url', 'titulo', 'descricao', 'palavras_chave', 'cabecalhos', 'texto', 'site', 'idioma', 'palavras', 'links'];

function hostOf(u) {
  try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; }
}

function normalizar(s) {
  return String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

const STOPWORDS = new Set('a o e de da do das dos que em um uma para com por no na nos nas se ao aos as os é são foi ser seu sua seus suas como mais mas pelo pela pelos pelas entre também já não sim ou quando onde qual quais quem esta este isso isto aquilo the of and to in is for that with on as by an be are it or from this at was were has have not but they you we'.split(' '));

// Escolhe a janela de texto com mais palavras comuns (frases de verdade),
// evitando menus e listas de navegacao no inicio da pagina.
function escolherTrecho(texto, max = 320) {
  if (texto.length <= max) return texto;
  const palavras = [...texto.matchAll(/\S+/g)].map((m) => ({ w: m[0], i: m.index }));
  const parada = (w) => STOPWORDS.has(normalizar(w).replace(/[^a-z0-9]/g, ''));
  let melhorIni = 0;
  let melhorScore = -1;
  let esq = 0;
  let stops = 0;
  for (let dir = 0; dir < palavras.length; dir++) {
    if (parada(palavras[dir].w)) stops++;
    while (esq <= dir && palavras[dir].i + palavras[dir].w.length - palavras[esq].i > max) {
      if (parada(palavras[esq].w)) stops--;
      esq++;
    }
    if (esq > dir) continue;
    const n = dir - esq + 1;
    const span = palavras[dir].i + palavras[dir].w.length - palavras[esq].i;
    if (span < max * 0.6 || n < 12) continue;
    const score = (stops / n) * 2 + span / max + Math.min(1, n / 45);
    if (score > melhorScore) { melhorScore = score; melhorIni = palavras[esq].i; }
  }
  const trecho = texto.slice(melhorIni, melhorIni + max).trim();
  return melhorIni > 0 ? '…' + trecho : trecho;
}

const docs = [];
const sites = new Set();
const files = [];
const nomesVistos = new Set();
for (const dir of DATA_DIRS) {
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl')).sort()) {
    if (nomesVistos.has(f)) continue;
    nomesVistos.add(f);
    files.push(path.join(dir, f));
  }
}
files.sort((a, b) => path.basename(a).localeCompare(path.basename(b)));
for (const p of files) {
  const lines = fs.readFileSync(p, 'utf8').split('\n');
  for (const line of lines) {
    if (!line) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    const url = r.final_url || r.url || '';
    if (!url) continue;
    const h = r.headings || {};
    const cabecalhos = [...(h.h1 || []), ...(h.h2 || []), ...(h.h3 || [])].join(' · ').slice(0, 180);
    const site = hostOf(url);
    // Nos projetos Wikimedia o inicio do texto e so menu de navegacao; usa os cabecalhos.
    const wiki = /(^|\.)(wikipedia|wiktionary|wikibooks|wikiversity|wikinews|wikiquote|wikisource|wikidata|wikimedia)\.org$/.test(site);
    const texto = wiki ? '' : escolherTrecho(r.text || '', 320);
    docs.push([
      r.id,
      url,
      (r.title || '').slice(0, 130),
      (r.description || '').slice(0, 180),
      (r.keywords || '').slice(0, 100),
      cabecalhos,
      texto,
      site,
      (r.lang || '').slice(0, 12),
      r.word_count || 0,
      r.links_count || 0,
    ]);
    sites.add(hostOf(url));
  }
}

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

const arquivos = [];
let totalBytes = 0;
let maxPart = 0;
for (let i = 0, p = 0; i < docs.length; i += PART_SIZE, p++) {
  const parte = docs.slice(i, i + PART_SIZE);
  const nome = `parte-${String(p).padStart(2, '0')}.json`;
  const json = JSON.stringify(parte);
  fs.writeFileSync(path.join(OUT_DIR, nome), json);
  const bytes = Buffer.byteLength(json);
  totalBytes += bytes;
  maxPart = Math.max(maxPart, bytes);
  arquivos.push(nome);
}

const manifest = {
  total: docs.length,
  sites: sites.size,
  partes: arquivos.length,
  tamanho_parte: PART_SIZE,
  gerado_em: new Date().toISOString(),
  origem: 'Rastro Web Index — dados/rastro-*.jsonl' + (DATA_DIRS.length > 1 ? ' + ' + EXTRA_DIRS.join('; ') : ''),
  campos: CAMPOS,
  arquivos,
};
fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

console.log(`indice: ${docs.length} paginas | ${sites.size} sites | ${arquivos.length} partes | ${(totalBytes / 1048576).toFixed(2)} MB | maior parte ${(maxPart / 1024).toFixed(0)} KB`);
