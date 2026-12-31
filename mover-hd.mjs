// Move para o HD os arquivos JSONL ja fechados pelo crawler.
// Roda junto com o crawler: a cada N segundos procura os rastro-NNNN.jsonl
// que nao sao o mais novo de ./dados (esse ainda esta sendo escrito),
// espera o tamanho parar de mudar, copia para o HD, confere o hash e apaga o original.
// Uso: node mover-hd.mjs [--dst=E:/rastro-web-index/dados] [--segundos=30] [--estavel=30]

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(ROOT, 'dados');

function argStr(name, def) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
}

const DST = argStr('dst', 'E:/rastro-web-index/dados');
const INTERVAL_MS = Math.max(1, Number(argStr('segundos', 30))) * 1000;
const STABLE_MS = Math.max(1, Number(argStr('estavel', 30))) * 1000;
const LOG_FILE = path.join(ROOT, 'mover-hd.log');
const MIN_FREE_BYTES = 512 * 1024 * 1024; // nao copia se o HD tiver menos que isso livre

function log(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  try { fs.appendFileSync(LOG_FILE, line + '\n'); } catch {}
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

function espacoLivre(p) {
  try { const st = fs.statfsSync(p); return Number(st.bavail) * Number(st.bsize); } catch { return Infinity; }
}

const vistos = new Map(); // nome -> { size, mtimeMs, desde }

function mover() {
  let nomes;
  try { nomes = fs.readdirSync(SRC).filter((f) => /^rastro-\d+\.jsonl$/.test(f)).sort(); } catch { return; }
  if (nomes.length < 2) return; // so ha o arquivo atual
  const atual = nomes[nomes.length - 1];
  const agora = Date.now();
  for (const nome of nomes) {
    if (nome === atual) continue;
    const src = path.join(SRC, nome);
    let st;
    try { st = fs.statSync(src); } catch { continue; }
    if (!st.size) continue;
    const ant = vistos.get(nome);
    if (!ant || ant.size !== st.size || ant.mtimeMs !== st.mtimeMs) {
      vistos.set(nome, { size: st.size, mtimeMs: st.mtimeMs, desde: agora });
      continue;
    }
    if (agora - ant.desde < STABLE_MS) continue;
    try {
      if (espacoLivre(DST) < MIN_FREE_BYTES + st.size) { log(`sem espaco no HD para ${nome}: parado por agora`); return; }
      fs.mkdirSync(DST, { recursive: true });
      const dst = path.join(DST, nome);
      const tmp = dst + '.parcial';
      let jaIgual = false;
      try { if (fs.statSync(dst).size === st.size) jaIgual = true; } catch {}
      if (jaIgual) jaIgual = hashFile(dst) === hashFile(src);
      if (!jaIgual) {
        fs.copyFileSync(src, tmp);
        const hSrc = hashFile(src);
        const hTmp = hashFile(tmp);
        if (hSrc !== hTmp) { fs.rmSync(tmp, { force: true }); log(`copia de ${nome} nao confere (hash diferente); nova tentativa depois`); continue; }
        try { fs.rmSync(dst, { force: true }); } catch {}
        fs.renameSync(tmp, dst);
      }
      fs.unlinkSync(src);
      vistos.delete(nome);
      const mb = (st.size / 1048576).toFixed(1);
      log(`enviado: ${nome} (${mb} MB) -> ${dst}`);
    } catch (e) {
      log(`falha ao mover ${nome}: ${e?.message || e}`);
    }
  }
}

log(`inicio: de ${SRC} para ${DST} | intervalo=${INTERVAL_MS / 1000}s | espera=${STABLE_MS / 1000}s`);
let rodando = true;
process.on('SIGINT', () => { rodando = false; });
process.on('SIGTERM', () => { rodando = false; });
while (rodando) {
  mover();
  await new Promise((r) => setTimeout(r, INTERVAL_MS));
}
log('fim');
