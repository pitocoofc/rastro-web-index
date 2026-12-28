// Gera rastro-dados.zip com todos os arquivos de dados e o codigo do projeto.
// Uso: node pack.mjs

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(ROOT, 'rastro-dados.zip');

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

function collectEntries() {
  const entries = [];
  const addDir = (rel) => {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) return;
    for (const name of fs.readdirSync(abs).sort()) {
      const r = path.join(rel, name).replace(/\\/g, '/');
      const a = path.join(ROOT, r);
      if (fs.statSync(a).isFile()) entries.push(r);
    }
  };
  addDir('dados');
  for (const f of ['README.md', 'relatorio.json', 'crawler.mjs', 'build_site.mjs', 'pack.mjs', 'seeds.txt', 'LICENSE']) {
    if (fs.existsSync(path.join(ROOT, f))) entries.push(f);
  }
  return entries;
}

function makeZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const rel of entries) {
    const data = fs.readFileSync(path.join(ROOT, rel));
    const nameBuf = Buffer.from(rel, 'utf8');
    const crc = crc32(data);
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const payload = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);            // nomes em UTF-8
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(FIXED_TIME, 10);
    local.writeUInt16LE(FIXED_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    chunks.push(local, nameBuf, payload);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(0x031e, 4);               // feito por: Unix, zip 3.0
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(FIXED_TIME, 12);
    cd.writeUInt16LE(FIXED_DATE, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE((0o100644 << 16) >>> 0, 38); // atributos externos
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);

    offset += local.length + nameBuf.length + payload.length;
    console.log(`+ ${rel} (${data.length} bytes -> ${payload.length} bytes)`);
  }

  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...chunks, centralBuf, eocd]);
}

const entries = collectEntries();
if (!entries.length) { console.error('Nenhum arquivo para empacotar.'); process.exit(1); }
const zip = makeZip(entries);
fs.writeFileSync(OUT, zip);
console.log(`ZIP criado: ${OUT} (${(zip.length / (1024 * 1024)).toFixed(2)} MB, ${entries.length} arquivos)`);
