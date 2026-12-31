// Envia para o Hugging Face (dataset) os arquivos JSONL do HD e o indice da pagina.
// Retomavel: guarda em .hf-enviados.json o sha256 de cada arquivo ja enviado.
// Uso: node enviar-hf.mjs [--loop] [--segundos=60] [--hd=E:/rastro-web-index/dados]
// Token: --token=... , variavel HF_TOKEN ou arquivo .hf-token

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { uploadFiles } from '@huggingface/hub';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const REPO = 'KELVYN23213213123/rastro-web-index';

function argStr(name, def) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
}

const HD_DIR = argStr('hd', 'E:/rastro-web-index/dados');
const DADOS_LOCAL = path.join(ROOT, 'dados');
const INDICE_DIR = path.join(ROOT, 'docs', 'indice');
const SEM_INDICE = process.argv.includes('--sem-indice');
const LOOP = process.argv.includes('--loop');
const INTERVAL_MS = Math.max(1, Number(argStr('segundos', 60))) * 1000;
const ENVIADOS_ARQ = path.join(ROOT, '.hf-enviados.json');
const LOG = path.join(ROOT, 'enviar-hf.log');

const TOKEN = argStr('token', process.env.HF_TOKEN || '') ||
  (fs.existsSync(path.join(ROOT, '.hf-token')) ? fs.readFileSync(path.join(ROOT, '.hf-token'), 'utf8').trim() : '');
if (!TOKEN) {
  console.error('falta o token do Hugging Face: use --token=..., HF_TOKEN ou o arquivo .hf-token');
  process.exit(1);
}

function log(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  try { fs.appendFileSync(LOG, line + '\n'); } catch {}
}

function hashFile(p) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(p, 'r');
  try {
    const buf = Buffer.allocUnsafe(4 * 1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

function lerEnviados() {
  try { return JSON.parse(fs.readFileSync(ENVIADOS_ARQ, 'utf8')); } catch { return {}; }
}
function salvarEnviados(m) {
  const tmp = ENVIADOS_ARQ + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(m));
  fs.renameSync(tmp, ENVIADOS_ARQ);
}

async function lerBlob(p) {
  if (typeof fs.openAsBlob === 'function') return await fs.openAsBlob(p, { type: 'application/octet-stream' });
  return new Blob([fs.readFileSync(p)]);
}

function listar() {
  const vistos = new Set();
  const out = [];
  const addDados = (dir, origem) => {
    let nomes = [];
    try { nomes = fs.readdirSync(dir).filter((n) => /^rastro-\d+\.jsonl$/.test(n)).sort(); } catch { return; }
    // Em ./dados o ultimo arquivo ainda esta sendo escrito pelo crawler: fica para depois.
    if (origem === 'local' && nomes.length > 0) nomes = nomes.slice(0, -1);
    for (const f of nomes) {
      const p = 'dados/' + f;
      if (vistos.has(p)) continue;
      vistos.add(p);
      out.push({ path: p, full: path.join(dir, f), origem });
    }
  };
  addDados(DADOS_LOCAL, 'local');
  addDados(HD_DIR, 'hd');
  if (!SEM_INDICE) {
    let nomes = [];
    try { nomes = fs.readdirSync(INDICE_DIR).filter((n) => n === 'manifest.json' || /^parte-\d+\.json$/.test(n)).sort(); } catch {}
    // manifest.json por ultimo
    nomes.sort((a, b) => (a === 'manifest.json' ? 1 : 0) - (b === 'manifest.json' ? 1 : 0) || a.localeCompare(b));
    for (const f of nomes) out.push({ path: 'indice/' + f, full: path.join(INDICE_DIR, f), origem: 'indice' });
  }
  return out;
}

async function enviarReadme(enviados) {
  const dados = Object.keys(enviados).filter((p) => p.startsWith('dados/')).sort();
  const totalBytes = dados.reduce((s, p) => s + (enviados[p].size || 0), 0);
  const texto = [
    '# Rastro Web Index — dados',
    '',
    'Indice web em formato JSONL (um registro JSON por linha), coletado pelo crawler do projeto Rastro Web Index.',
    '',
    `- Arquivos de dados: ${dados.length} (${(totalBytes / 1048576).toFixed(1)} MB) em \`dados/rastro-NNNN.jsonl\`,`,
    '  arquivos de ate 50 MB cada.',
    '- `indice/manifest.json` e `indice/parte-NN.json`: indice leve usado pela pagina de busca.',
    '- `indice/` e carregado pela pagina hospedada no GitHub Pages; os JSONL completos ficam aqui.',
    '',
    '## Abrir direto',
    '',
    '```',
    'https://huggingface.co/datasets/KELVYN23213213123/rastro-web-index/resolve/main/dados/rastro-0001.jsonl',
    'https://huggingface.co/datasets/KELVYN23213213123/rastro-web-index/resolve/main/indice/manifest.json',
    '```',
    '',
    '## Campos',
    '',
    'id, url, final_url, status, content_type, lang, title, description, keywords, canonical, headings, text, links, links_count, word_count, depth, fetched_at, elapsed_ms, size_bytes.',
    '',
  ].join('\n');
  await uploadFiles({
    repo: { type: 'dataset', name: REPO },
    accessToken: TOKEN,
    files: [{ path: 'README.md', content: new Blob([texto], { type: 'text/markdown' }) }],
    commitTitle: 'Atualiza README com contagem dos arquivos',
  });
  log('README.md do dataset atualizado');
}

async function rodar() {
  const enviados = lerEnviados();
  // Indice primeiro (e pequeno e a pagina depende dele); os JSONL grandes vem depois.
  const itens = listar().sort((a, b) => (a.origem === 'indice' ? 0 : 1) - (b.origem === 'indice' ? 0 : 1));
  for (const it of itens) {
    let st;
    try { st = fs.statSync(it.full); } catch { continue; }
    if (!st.size) continue;
    const sha = hashFile(it.full);
    const ant = enviados[it.path];
    if (ant && ant.sha === sha && ant.size === st.size) continue;
    const t0 = Date.now();
    try {
      const blob = await lerBlob(it.full);
      await uploadFiles({
        repo: { type: 'dataset', name: REPO },
        accessToken: TOKEN,
        files: [{ path: it.path, content: blob }],
        commitTitle: `Envia ${path.basename(it.path)}`,
      });
      enviados[it.path] = { size: st.size, sha };
      salvarEnviados(enviados);
      const seg = ((Date.now() - t0) / 1000).toFixed(1);
      const kbs = Math.round(st.size / 1024 / Math.max(0.1, (Date.now() - t0) / 1000));
      log(`enviado: ${it.path} (${(st.size / 1048576).toFixed(1)} MB, ${seg}s, ${kbs} KB/s, ${it.origem})`);
    } catch (e) {
      log(`falha ao enviar ${it.path}: ${e?.message || e}`);
      return false;
    }
  }
  try { await enviarReadme(enviados); } catch (e) { log(`falha no README: ${e?.message || e}`); }
  return true;
}

log(`inicio: dataset ${REPO} | dados local + ${HD_DIR} | indice=${SEM_INDICE ? 'nao' : INDICE_DIR} | loop=${LOOP}`);
for (;;) {
  const ok = await rodar();
  if (!LOOP) break;
  if (!ok) log('houve falha; nova tentativa no proximo ciclo');
  await new Promise((r) => setTimeout(r, INTERVAL_MS));
}
