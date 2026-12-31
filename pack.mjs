// Gera um ou mais ZIPs com todos os arquivos de dados e o codigo do projeto.
// Cada ZIP fica abaixo do limite de 100 MB por arquivo do GitHub.
// Uso: node pack.mjs [--dados-extra=E:/rastro-web-index/dados]
// (tambem le os diretorios de RASTRO_DADOS_EXTRA, separados por ';')

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const LIMIT = 90 * 1024 * 1024; // alvo por ZIP (limite do GitHub: 100 MB)
const extraArg = process.argv.find((a) => a.startsWith('--dados-extra='));
const EXTRA_DIRS = (extraArg ? extraArg.slice('--dados-extra='.length) : (process.env.RASTRO_DADOS_EXTRA || '')).split(';').map((s) => s.trim()).filter(Boolean);
const DATA_DIRS = [path.join(ROOT, 'dados'), ...EXTRA_DIRS].filter((d) => fs.existsSync(d));

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

const FIXED_TIME = (12 << 11) | (0 << 5) | 0;               // 12:00:00
const FIXED_DATE = ((2026 - 1980) << 9) | (12 << 5) | 28;   // 2026-12-28

// Arquivos de dados (JSONL) entram em ordem; os demais ficam no primeiro ZIP.
const dataFiles = [];
const nomesDados = new Set();
for (const dir of DATA_DIRS) {
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl')).sort()) {
    if (nomesDados.has(f)) continue;
    nomesDados.add(f);
    dataFiles.push({ rel: `dados/${f}`, full: path.join(dir, f) });
  }
}
dataFiles.sort((a, b) => a.rel.localeCompare(b.rel));
const extraFiles = [];
for (const f of ['README.md', 'relatorio.json', 'crawler.mjs', 'build_site.mjs', 'pack.mjs', 'seeds.txt', 'LICENSE']) {
  if (fs.existsSync(path.join(ROOT, f))) extraFiles.push(f);
}

function prepare(rel, full) {
  const data = fs.readFileSync(full || path.join(ROOT, rel));
  const deflated = zlib.deflateRawSync(data, { level: 9 });
  const useDeflate = deflated.length < data.length;
  return {
    rel,
    nameBuf: Buffer.from(rel, 'utf8'),
    crc: crc32(data),
    raw: data.length,
    payload: useDeflate ? deflated : data,
    method: useDeflate ? 8 : 0,
  };
}

function buildZip(items) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const it of items) {
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);            // nomes em UTF-8
    local.writeUInt16LE(it.method, 8);
    local.writeUInt16LE(FIXED_TIME, 10);
    local.writeUInt16LE(FIXED_DATE, 12);
    local.writeUInt32LE(it.crc, 14);
    local.writeUInt32LE(it.payload.length, 18);
    local.writeUInt32LE(it.raw, 22);
    local.writeUInt16LE(it.nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, it.nameBuf, it.payload);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(0x031e, 4);               // feito por: Unix, zip 3.0
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(it.method, 10);
    cd.writeUInt16LE(FIXED_TIME, 12);
    cd.writeUInt16LE(FIXED_DATE, 14);
    cd.writeUInt32LE(it.crc, 16);
    cd.writeUInt32LE(it.payload.length, 20);
    cd.writeUInt32LE(it.raw, 24);
    cd.writeUInt16LE(it.nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE((0o100644 << 16) >>> 0, 38); // atributos externos
    cd.writeUInt32LE(offset, 42);
    central.push(cd, it.nameBuf);
    offset += local.length + it.nameBuf.length + it.payload.length;
  }
  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(items.length, 8);
  eocd.writeUInt16LE(items.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, centralBuf, eocd]);
}

if (!dataFiles.length) { console.error('Nenhum arquivo de dados para empacotar.'); process.exit(1); }

// Remove ZIPs antigos.
for (const f of fs.readdirSync(ROOT)) {
  if (/^rastro-dados(?:-\d+)?\.zip$/.test(f)) fs.rmSync(path.join(ROOT, f));
}

const volumes = [];
let current = [];
let currentCompressed = 0;

const extras = extraFiles.map(prepare);
for (const it of extras) { current.push(it); currentCompressed += it.payload.length + 76 + it.nameBuf.length; }

for (const { rel, full } of dataFiles) {
  const it = prepare(rel, full);
  const est = it.payload.length + 76 + it.nameBuf.length;
  if (current.length && currentCompressed + est > LIMIT) {
    volumes.push(current);
    current = [];
    currentCompressed = 0;
  }
  if (it.payload.length + 76 + it.nameBuf.length > LIMIT) {
    console.error(`Arquivo grande demais para um ZIP unico: ${rel}`);
    process.exit(1);
  }
  console.log(`+ ${rel} (${it.raw} bytes -> ${it.payload.length} bytes)`);
  current.push(it);
  currentCompressed += est;
}
if (current.length) volumes.push(current);

const made = [];
volumes.forEach((items, idx) => {
  const zip = buildZip(items);
  if (zip.length > LIMIT + 8 * 1024 * 1024) {
    console.error(`ZIP ${idx + 1} passou do alvo: ${(zip.length / 1048576).toFixed(2)} MB`);
    process.exit(1);
  }
  const name = idx === 0 ? 'rastro-dados.zip' : `rastro-dados-${idx + 1}.zip`;
  fs.writeFileSync(path.join(ROOT, name), zip);
  made.push({ name, bytes: zip.length, itens: items.map((i) => i.rel) });
  console.log(`ZIP criado: ${name} (${(zip.length / (1024 * 1024)).toFixed(2)} MB, ${items.length} arquivos)`);
});
console.log(JSON.stringify(made, null, 2));
