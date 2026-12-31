// Rastro Web Index — crawler de paginas HTML para motor de busca.
// Sem dependencias externas. Gera arquivos JSONL de ate 50 MB em ./dados.
// Uso: node crawler.mjs [--max=50000] [--concurrency=64] [--minutes=75]
// Expansao: --append --only-existing --seed-existing-links --report=relatorio-faseA.json
//           --append --only-new-hosts --report=relatorio-faseB.json

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(ROOT, 'dados');
const SEEDS_FILE = path.join(ROOT, 'seeds.txt');
const LOG_FILE = path.join(ROOT, 'crawler.log');

function arg(name, def) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? Number(hit.split('=')[1]) : def;
}

function argStr(name, def) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
}

function flag(name) {
  return process.argv.includes(`--${name}`);
}

const TARGET_PAGES = arg('max', Number(process.env.MAX_PAGES || 50000)); // paginas novas desta execucao
const CONCURRENCY = arg('concurrency', 64);
const MAX_MINUTES = arg('minutes', 75);
const APPEND = flag('append');                       // mantem os arquivos existentes
const ONLY_EXISTING = flag('only-existing');         // so hosts que ja tem paginas no indice
const ONLY_NEW_HOSTS = flag('only-new-hosts');       // so hosts que ainda nao tem paginas
const SEED_EXISTING_LINKS = flag('seed-existing-links'); // usa links dos registros atuais como fila inicial
const REPORT_NAME = argStr('report', 'relatorio.json');
const ESTADO_FILE = argStr('estado', ''); // cache de estado (URLs vistas + fila) entre execucoes
const MIN_FREE_BYTES = Math.max(0, arg('min-free-mb', 1024)) * 1024 * 1024; // para de gravar se o disco tiver menos livre que isso
const ESTADO_MAX_BYTES = Math.max(4, arg('estado-max-mb', 256)) * 1024 * 1024; // teto do estado.json
const PER_HOST = arg('per-host', 2);
const HOST_INTERVAL_MS = arg('host-interval', 350);
const HOST_CAP = arg('host-cap', 1500); // maximo de tentativas de busca por host nesta execucao
// Disjuntor por host: falhas seguidas pausam o host para liberar os slots.
const NET_FAIL_LIMIT = arg('net-fail-limit', 3);
const NET_PAUSE_MS = arg('net-pause-ms', 120000);
const HTTP_FAIL_LIMIT = arg('http-fail-limit', 12);
const HTTP_PAUSE_MS = arg('http-pause-ms', 600000);
const PAUSE_MAX_MS = 3600000;
const HOST_QUEUE_CAP = 10000;  // maximo de URLs pendentes por host
const MAX_DEPTH = 10;
const MAX_QUEUE = 2000000;
const MAX_SEEN = 5000000;
const MAX_HOSTS = 900;
const FILE_LIMIT = 50 * 1024 * 1024;
const FETCH_TIMEOUT_MS = arg('timeout', 4500);
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const TEXT_LIMIT = 1200;
const LINKS_STORED = 30;
const LINKS_INTERNAL_CONSIDERED = 100;
const LINKS_EXTERNAL_CONSIDERED = 12;
const UA = 'RastroBot/1.0 (+https://github.com/pitocoofc/rastro-web-index; crawler de indice web)';
const HEADERS = {
  'user-agent': UA,
  accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
  'accept-language': 'pt-BR,pt;q=0.9,en;q=0.8',
};

let START = Date.now();
const netErrKinds = {};
function noteNetErr(e, hostKey) {
  stats.netErrors++;
  const code = String(e?.cause?.code || e?.cause?.message || e?.name || e || 'erro').slice(0, 40);
  const k = `${hostKey || '?'} ${code}`;
  netErrKinds[k] = (netErrKinds[k] || 0) + 1;
  const h = hostKey ? hosts.get(hostKey) : null;
  if (h) {
    h.netFail = (h.netFail || 0) + 1;
    if (h.netFail >= NET_FAIL_LIMIT) {
      const pausa = Math.min(PAUSE_MAX_MS, NET_PAUSE_MS * 2 ** Math.min(5, h.netFail - NET_FAIL_LIMIT));
      h.nextAt = Date.now() + pausa;
      h.pauses = (h.pauses || 0) + 1;
      stats.hostPauses++;
      if (h.pauses === 1) log(`disjuntor: ${h.key} pausado por ${Math.round(pausa / 1000)}s depois de ${h.netFail} erros de rede seguidos`);
    }
  }
}
const stats = {
  captured: 0,
  attempts: 0,
  blockedRobots: 0,
  skippedType: 0,
  httpErrors: 0,
  netErrors: 0,
  notHtmlStatus: 0,
  hostsKnown: 0,
  seenUrls: 0,
  idlePolls: 0,
  hostPauses: 0,
};

function espacoLivreBytes() {
  try {
    const st = fs.statfsSync(ROOT);
    return Number(st.bavail) * Number(st.bsize);
  } catch { return Infinity; }
}

function log(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  try { fs.appendFileSync(LOG_FILE, line + '\n'); } catch {}
}

// ---------- Normalizacao de URL ----------
const SKIP_EXT = /\.(?:jpe?g|png|gif|webp|svg|ico|bmp|tiff?|avif|css|js|mjs|cjs|json|xml|rss|atom|pdf|zip|rar|gz|tgz|bz2|xz|7z|tar|mp3|mp4|m4a|m4v|avi|mov|wmv|flv|webm|ogg|ogv|wav|flac|woff2?|ttf|otf|eot|docx?|xlsx?|pptx?|odt|ods|odp|exe|msi|dmg|pkg|apk|ipa|iso|img|bin|torrent|map|wasm|webmanifest|txt|csv|rtf|epub|mobi|ics|vcf)(?:[?#]|$)/i;
const TRACKING = /^(?:utm_[a-z]+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|ref_src|ref_url|_ga|yclid|twclid)$/i;
// Links antigos que costumam ser paginas especiais, login, busca ou redirecionamento lento.
const JUNK_SEED = /(?:Special:|Especial:|[?&]|index\.php|CreateAccount|\/login|\/signin|\/signup|\/register|\/search|\/lookup|\/redirect|\/redir|returnto|oldid=|action=|User:|Usu%C3%A1rio:|Utilizador:|Utilisateur:|Benutzer:|w\/index)/i;

// Atalho para URLs ja simples (minusculas, sem query/hash/escapamentos, sem barra final):
// evita new URL() e searchParams, que sao caros em milhoes de normalizacoes.
const FAST_URL = /^(https?):\/\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)(?::(\d+))?(\/[^?#\s%"'<>\\^`{|}]*)?$/;

function normalizeUrl(raw, base) {
  if (typeof raw !== 'string') return null;
  raw = raw.trim();
  if (!raw || raw.startsWith('#')) return null;
  if (/^(?:javascript|mailto|tel|data|sms|whatsapp|ftp|file):/i.test(raw)) return null;
  if (!base) {
    const fm = FAST_URL.exec(raw);
    if (fm) {
      const scheme = fm[1];
      const hostname = fm[2];
      const port = fm[3] || '';
      const p = fm[4] || '/';
      const portOk = !(port === '80' && scheme === 'http') && !(port === '443' && scheme === 'https');
      const pathOk = p === '/' || (!p.endsWith('/') && !p.includes('//') && !/(?:^|\/)\.{1,2}(?:\/|$)/.test(p));
      if (portOk && pathOk && !SKIP_EXT.test(p) && raw.length <= 500) {
        const origin = scheme + '://' + hostname + (port ? ':' + port : '');
        return { href: origin + p, host: hostname + (port ? ':' + port : '') };
      }
    }
  }
  let u;
  try { u = base ? new URL(raw, base) : new URL(raw); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) { u.username = ''; u.password = ''; }
  u.hash = '';
  u.hostname = u.hostname.toLowerCase();
  if (u.port === '80' && u.protocol === 'http:') u.port = '';
  if (u.port === '443' && u.protocol === 'https:') u.port = '';
  const params = [...u.searchParams.entries()].filter(([k]) => !TRACKING.test(k));
  params.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : (a[0] < b[0] ? -1 : 1)));
  u.search = '';
  for (const [k, v] of params) u.searchParams.append(k, v);
  if (u.pathname.length > 1 && u.pathname.endsWith('/')) u.pathname = u.pathname.replace(/\/+$/, '');
  if (u.href.length > 500) return null;
  if (!u.hostname.includes('.')) return null;
  if (SKIP_EXT.test(u.pathname)) return null;
  return u;
}

// ---------- Fila e agendador por host ----------
const hosts = new Map();
const hostList = [];
const seen = new Set();
const existingHosts = new Set();
let seededLinksAdded = 0;
let nextId = 0;
let recordsBase = 0;
let totalQueued = 0;
let inflight = 0;
let stopping = false;
let finished = false;

function getHostBucket(u) {
  const key = u.host;
  let h = hosts.get(key);
  if (!h) {
    h = { key, origin: u.origin, queue: [], active: 0, fetched: 0, captured: 0, nextAt: 0, crawlDelayMs: 0, netFail: 0, httpFail: 0, pauses: 0 };
    hosts.set(key, h);
    hostList.push(h);
    stats.hostsKnown++;
  }
  return h;
}

function addUrl(u, depth) {
  const href = u.href;
  if (seen.has(href)) return false;
  if (seen.size >= MAX_SEEN || totalQueued >= MAX_QUEUE || depth > MAX_DEPTH) return false;
  if (ONLY_EXISTING && !existingHosts.has(u.host)) return false;
  if (ONLY_NEW_HOSTS && existingHosts.has(u.host)) return false;
  if (!hosts.has(u.host) && hosts.size >= MAX_HOSTS) return false;
  seen.add(href);
  stats.seenUrls = seen.size;
  const h = getHostBucket(u);
  if (h.fetched >= HOST_CAP || h.queue.length >= HOST_QUEUE_CAP) return false;
  h.queue.push({ url: href, depth });
  totalQueued++;
  return true;
}

// Insere na fila uma URL ja normalizada (usado ao restaurar o estado salvo).
function addUrlRaw(href, depth) {
  if (seen.has(href)) return false;
  if (seen.size >= MAX_SEEN || totalQueued >= MAX_QUEUE || depth > MAX_DEPTH) return false;
  const m = /^https?:\/\/([^/]+)/.exec(href);
  if (!m) return false;
  const hostKey = m[1];
  let h = hosts.get(hostKey);
  if (!h) {
    if (ONLY_EXISTING && !existingHosts.has(hostKey)) return false;
    if (ONLY_NEW_HOSTS && existingHosts.has(hostKey)) return false;
    if (hosts.size >= MAX_HOSTS) return false;
    const slash = href.indexOf('/', m[0].length);
    const origin = slash > 0 ? href.slice(0, slash) : href;
    h = getHostBucket({ host: hostKey, origin });
  }
  if (h.fetched >= HOST_CAP || h.queue.length >= HOST_QUEUE_CAP) return false;
  seen.add(href);
  stats.seenUrls = seen.size;
  h.queue.push({ url: href, depth });
  totalQueued++;
  return true;
}

function pickTask() {
  const now = Date.now();
  let best = null;
  let bestScore = Infinity;
  for (let i = 0; i < hostList.length; i++) {
    const h = hostList[i];
    if (h.queue.length === 0 || h.active >= PER_HOST || now < h.nextAt || h.fetched >= HOST_CAP) continue;
    // Hosts ja ativos tem preferencia (reaproveitam conexao TLS); hosts com pagina tem preferencia sobre improdutivos.
    const score = (h.active === 0 ? 1e9 : 0) + (h.captured === 0 ? 1e6 : 0) + h.fetched;
    if (score < bestScore) { bestScore = score; best = h; }
  }
  if (!best) return null;
  const item = best.queue.shift();
  totalQueued--;
  best.active++;
  best.fetched++;
  stats.attempts++;
  best.nextAt = now + Math.max(HOST_INTERVAL_MS, best.crawlDelayMs || 0);
  return { host: best, url: item.url, depth: item.depth };
}

// ---------- robots.txt ----------
const robotsCache = new Map();

function parseRobots(text) {
  const groups = [];
  let cur = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    if (key === 'user-agent') {
      if (!cur || cur.hasRules) { cur = { agents: [], rules: [], hasRules: false, delay: 0 }; groups.push(cur); }
      cur.agents.push(val.toLowerCase());
    } else if (key === 'allow' || key === 'disallow') {
      if (!cur) continue;
      cur.hasRules = true;
      if (val !== '') cur.rules.push({ allow: key === 'allow', path: val });
    } else if (key === 'crawl-delay') {
      if (cur) { const d = parseFloat(val); if (Number.isFinite(d) && d > 0) cur.delay = d; }
    }
  }
  let chosen = null;
  let bestLen = -1;
  for (const g of groups) {
    for (const a of g.agents) {
      if (a === 'rastrobot' || a === 'rastrobot/1.0' || a === 'rastro') {
        const l = a.length;
        if (l > bestLen) { bestLen = l; chosen = g; }
      }
    }
  }
  if (!chosen) {
    for (const g of groups) {
      if (g.agents.includes('*')) { chosen = g; break; }
    }
  }
  return chosen ? { rules: chosen.rules, delay: chosen.delay } : { rules: [], delay: 0 };
}

async function getRobots(origin) {
  let p = robotsCache.get(origin);
  if (!p) {
    p = (async () => {
      try {
        const r = await fetch(origin + '/robots.txt', { signal: AbortSignal.timeout(5000), headers: { 'user-agent': UA } });
        if (!r.ok) { try { await r.body?.cancel(); } catch {} return { rules: [], delay: 0 }; }
        const txt = (await r.text()).slice(0, 500000);
        return parseRobots(txt);
      } catch {
        return { rules: [], delay: 0 };
      }
    })();
    robotsCache.set(origin, p);
  }
  return p;
}

function escapeRegex(s) { return s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'); }

function pathMatches(pattern, target) {
  let p = pattern;
  const anchored = p.endsWith('$');
  if (anchored) p = p.slice(0, -1);
  const re = new RegExp('^' + p.split('*').map(escapeRegex).join('.*') + (anchored ? '$' : ''));
  return re.test(target);
}

function isAllowed(robots, target) {
  if (!robots.rules.length) return true;
  let bestLen = -1;
  let allowed = true;
  for (const r of robots.rules) {
    if (pathMatches(r.path, target)) {
      const len = r.path.length;
      if (len > bestLen || (len === bestLen && r.allow)) { bestLen = len; allowed = r.allow; }
    }
  }
  return allowed;
}

// ---------- HTML ----------
const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–',
  laquo: '«', raquo: '»', copy: '©', reg: '®', trade: '™', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  middot: '·', bull: '•', deg: '°', ordm: 'º', ordf: 'ª', times: '×', divide: '÷', euro: '€', pound: '£',
  aacute: 'á', agrave: 'à', acirc: 'â', atilde: 'ã', auml: 'ä', eacute: 'é', egrave: 'è', ecirc: 'ê',
  iacute: 'í', icirc: 'î', oacute: 'ó', ocirc: 'ô', otilde: 'õ', ouml: 'ö', uacute: 'ú', uuml: 'ü',
  ccedil: 'ç', ntilde: 'ñ', Aacute: 'Á', Agrave: 'À', Acirc: 'Â', Atilde: 'Ã', Eacute: 'É', Ecirc: 'Ê',
  Iacute: 'Í', Oacute: 'Ó', Ocirc: 'Ô', Otilde: 'Õ', Uacute: 'Ú', Ccedil: 'Ç', Ntilde: 'Ñ', szlig: 'ß',
};

function decodeEntities(s) {
  return s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z][a-z0-9]+));?/gi, (m, hex, dec, name) => {
    if (hex) { const c = parseInt(hex, 16); return Number.isFinite(c) && c > 0 && c <= 0x10ffff ? safeChar(c) : m; }
    if (dec) { const c = parseInt(dec, 10); return Number.isFinite(c) && c > 0 && c <= 0x10ffff ? safeChar(c) : m; }
    if (name && Object.prototype.hasOwnProperty.call(ENTITIES, name)) return ENTITIES[name];
    return m;
  });
}

function safeChar(c) { try { return String.fromCodePoint(c); } catch { return ''; } }
function cleanText(s) {
  return decodeEntities(s)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseAttrs(tag) {
  const attrs = {};
  const body = tag.replace(/^<\s*[a-zA-Z0-9:_-]+/, '').replace(/\/?>$/, '');
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(body))) {
    const k = m[1].toLowerCase();
    attrs[k] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return attrs;
}

function decodeHtml(buf, contentType) {
  let charset = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType || '')?.[1];
  if (!charset) {
    const head = buf.subarray(0, 4096).toString('latin1');
    charset = /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i.exec(head)?.[1];
  }
  try { return new TextDecoder(charset || 'utf-8').decode(buf); }
  catch { return new TextDecoder('utf-8').decode(buf); }
}

function parseHtml(html, pageUrl) {
  const clean = html.replace(/<!--[\s\S]*?-->/g, ' ');
  const textHtml = clean.replace(/<(script|style|noscript|template|svg|canvas|iframe|object)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');

  let base = pageUrl;
  const baseTag = /<base\b[^>]*>/i.exec(clean);
  if (baseTag) {
    const a = parseAttrs(baseTag[0]);
    if (a.href) { try { base = new URL(decodeEntities(a.href), pageUrl).href; } catch {} }
  }

  const metas = {};
  const metaRe = /<meta\b[^>]*>/gi;
  let mm;
  while ((mm = metaRe.exec(clean))) {
    const a = parseAttrs(mm[0]);
    const key = (a.name || a.property || a['http-equiv'] || a.itemprop || '').toLowerCase();
    const val = a.content != null ? cleanText(String(a.content)) : '';
    if (key && val && !(key in metas)) metas[key] = val;
  }

  const titleM = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(clean);
  const title = titleM ? cleanText(titleM[1].replace(/<[^>]*>/g, ' ')).slice(0, 200) : '';

  let lang = '';
  const htmlTag = /<html\b[^>]*>/i.exec(clean);
  if (htmlTag) { const a = parseAttrs(htmlTag[0]); lang = (a.lang || a['xml:lang'] || '').slice(0, 20); }
  if (!lang && metas['content-language']) lang = metas['content-language'].slice(0, 20);

  let canonical = '';
  const canonTag = /<link\b[^>]*rel=["']?canonical[^>]*>/i.exec(clean) || /<link\b[^>]*canonical[^>]*>/i.exec(clean);
  if (canonTag) {
    const a = parseAttrs(canonTag[0]);
    if (a.href) { try { canonical = new URL(decodeEntities(a.href), base).href.slice(0, 300); } catch {} }
  }

  const collect = (tag, limit) => {
    const arr = [];
    const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}\\s*>`, 'gi');
    let m;
    while ((m = re.exec(textHtml)) && arr.length < limit) {
      const t = cleanText(m[1].replace(/<[^>]*>/g, ' ')).slice(0, 160);
      if (t) arr.push(t);
    }
    return arr;
  };

  const links = [];
  const seenLinks = new Set();
  let linksCount = 0;
  let anchorNofollow = 0;
  const aRe = /<a\b[^>]*>/gi;
  let am;
  while ((am = aRe.exec(clean))) {
    const a = parseAttrs(am[0]);
    if (a.href == null) continue;
    const rawHref = decodeEntities(String(a.href).trim());
    if (!rawHref || rawHref.startsWith('#')) continue;
    if (/^(?:javascript|mailto|tel|data|sms|whatsapp):/i.test(rawHref)) continue;
    linksCount++;
    if ((a.rel || '').toLowerCase().includes('nofollow')) { anchorNofollow++; continue; }
    if (links.length >= 120) continue;
    try {
      const u = new URL(rawHref, base);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        u.hash = '';
        const s = u.href;
        if (!seenLinks.has(s)) { seenLinks.add(s); links.push(s); }
      }
    } catch {}
  }

  let body = textHtml;
  const bodyM = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(textHtml);
  if (bodyM) body = bodyM[1];
  let fullText = cleanText(body.replace(/<[^>]*>/g, ' '));
  const wordCount = fullText ? fullText.split(/\s+/).length : 0;
  let text = fullText;
  if (text.length > TEXT_LIMIT) text = text.slice(0, TEXT_LIMIT).trimEnd() + '…';

  return {
    title,
    description: (metas.description || metas['og:description'] || metas['twitter:description'] || '').slice(0, 300),
    keywords: (metas.keywords || '').slice(0, 250),
    lang,
    canonical,
    metaRobots: metas.robots || '',
    headings: { h1: collect('h1', 5), h2: collect('h2', 8), h3: collect('h3', 8) },
    text,
    wordCount,
    links,
    linksCount,
    anchorNofollow,
  };
}

async function readBody(res, maxBytes) {
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    if (total + value.length > maxBytes) {
      chunks.push(value.subarray(0, maxBytes - total));
      total = maxBytes;
      try { await reader.cancel(); } catch {}
      break;
    }
    chunks.push(value);
    total += value.length;
  }
  return Buffer.concat(chunks);
}

// ---------- Gravador JSONL com rotacao em 50 MB ----------
class Writer {
  constructor(dir, limit, append) {
    this.dir = dir;
    this.limit = limit;
    this.index = 0;
    this.size = 0;
    this.path = '';
    this.files = [];
    this.totalBytes = 0;
    this.totalRecords = 0;
    if (append) {
      fs.mkdirSync(dir, { recursive: true });
      const existentes = fs.readdirSync(dir).filter((f) => /^rastro-\d+\.jsonl$/.test(f)).sort();
      const ultimo = existentes[existentes.length - 1];
      if (ultimo) this.index = parseInt(ultimo.match(/(\d+)/)[1], 10);
    } else {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
    }
    this.diskCheck = 1;
    this.diskFull = false;
    this.rotate();
  }
  rotate() {
    if (this.path) this.files.push({ file: path.basename(this.path), bytes: this.size, records: this.currentRecords });
    this.index++;
    this.size = 0;
    this.currentRecords = 0;
    this.path = path.join(this.dir, `rastro-${String(this.index).padStart(4, '0')}.jsonl`);
  }
  write(rec) {
    if (this.diskFull) return false;
    if (--this.diskCheck <= 0) {
      this.diskCheck = 20;
      const livre = espacoLivreBytes();
      if (livre < MIN_FREE_BYTES) {
        this.diskFull = true;
        log(`disco com pouco espaco livre (${Math.floor(livre / 1048576)} MB < ${Math.floor(MIN_FREE_BYTES / 1048576)} MB): parando de gravar`);
        return false;
      }
    }
    const line = JSON.stringify(rec) + '\n';
    const bytes = Buffer.byteLength(line);
    if (this.size > 0 && this.size + bytes > this.limit) this.rotate();
    fs.appendFileSync(this.path, line);
    this.size += bytes;
    this.totalBytes += bytes;
    this.totalRecords++;
    this.currentRecords++;
    return true;
  }
  close() {
    if (this.path) this.files.push({ file: path.basename(this.path), bytes: this.size, records: this.currentRecords });
    this.path = '';
  }
}

const writer = new Writer(DATA_DIR, FILE_LIMIT, APPEND);

// Le os registros ja gravados a partir de um ponto (indice do arquivo / byte):
// URLs vistas, hosts existentes e maior id. Extrai os campos do inicio da linha com regex
// (os registros sao gravados por este crawler); JSON completo so como reserva.
const headRe = /^\{"id":(\d+),"url":"((?:[^"\\]|\\.)*)","final_url":"((?:[^"\\]|\\.)*)"/;
const linkRe = /"links":\[(.*?)\]\s*,\s*"links_count"/;

function readTail(p, fromByte) {
  const size = fs.statSync(p).size;
  if (size <= fromByte) return '';
  const fd = fs.openSync(p, 'r');
  const buf = Buffer.allocUnsafe(size - fromByte);
  try { fs.readSync(fd, buf, 0, size - fromByte, fromByte); } finally { fs.closeSync(fd); }
  return buf.toString('utf8');
}

function scanData(fromIndex = 0, fromByte = 0) {
  const files = fs.readdirSync(DATA_DIR).filter((f) => /^rastro-\d+\.jsonl$/.test(f)).sort();
  let records = 0;
  const addSeen = (raw) => {
    if (!raw) return;
    const n = normalizeUrl(raw);
    if (n) seen.add(n.href);
  };
  const addRec = (id, url, finalUrl) => {
    records++;
    if (typeof id === 'number' && id > nextId) nextId = id;
    addSeen(url);
    addSeen(finalUrl);
    try { existingHosts.add(new URL(finalUrl || url).host); } catch {}
  };
  for (const f of files) {
    const idx = parseInt(f.match(/(\d+)/)[1], 10);
    if (idx < fromIndex) continue;
    const p = path.join(DATA_DIR, f);
    const text = (idx === fromIndex && fromByte > 0) ? readTail(p, fromByte) : fs.readFileSync(p, 'utf8');
    for (const line of text.split('\n')) {
      if (!line) continue;
      const m = headRe.exec(line);
      if (m) {
        let url = null;
        let finalUrl = null;
        try { url = m[2].includes('\\') ? JSON.parse('"' + m[2] + '"') : m[2]; } catch {}
        try { finalUrl = m[3].includes('\\') ? JSON.parse('"' + m[3] + '"') : m[3]; } catch {}
        addRec(Number(m[1]), url, finalUrl);
      } else {
        let r;
        try { r = JSON.parse(line); } catch { continue; }
        addRec(r.id, r.url, r.final_url);
      }
    }
  }
  return { files: files.length, records };
}

// Segunda passada: extrai so a lista "links" de cada linha e coloca na fila
// (addUrl deduplica pelo conjunto de URLs vistas).
function scanLinks(fromIndex = 0, fromByte = 0) {
  const files = fs.readdirSync(DATA_DIR).filter((f) => /^rastro-\d+\.jsonl$/.test(f)).sort();
  let added = 0;
  for (const f of files) {
    const idx = parseInt(f.match(/(\d+)/)[1], 10);
    if (idx < fromIndex) continue;
    const p = path.join(DATA_DIR, f);
    const text = (idx === fromIndex && fromByte > 0) ? readTail(p, fromByte) : fs.readFileSync(p, 'utf8');
    for (const line of text.split('\n')) {
      if (!line) continue;
      const lm = linkRe.exec(line);
      if (!lm) continue;
      let links = null;
      try { links = JSON.parse('[' + lm[1] + ']'); }
      catch { try { links = JSON.parse(line).links || []; } catch { continue; } }
      if (!Array.isArray(links)) continue;
      for (const l of links) {
        if (typeof l !== 'string') continue;
        const hm = /^https?:\/\/([^/?#]+)/i.exec(l);
        if (!hm || !existingHosts.has(hm[1].toLowerCase())) continue;
        const n = normalizeUrl(l);
        if (n && !JUNK_SEED.test(n.href) && existingHosts.has(n.host) && addUrl(n, 0)) { added++; seededLinksAdded++; }
      }
    }
  }
  return added;
}

// Estado em disco: evita reler os JSONL inteiros a cada reinicio.
// Formato: linha 0 = meta JSON; linhas "f\turl\tdepth" (fila) e "s\turl" (vistas).
function salvarEstado(file) {
  if (!file) return;
  const livre = espacoLivreBytes();
  if (livre < MIN_FREE_BYTES) {
    log(`estado nao salvo: pouco espaco livre (${Math.floor(livre / 1048576)} MB < ${Math.floor(MIN_FREE_BYTES / 1048576)} MB)`);
    return;
  }
  let scanIndex = writer.index;
  let scanByte = 0;
  try { if (writer.path) scanByte = fs.statSync(writer.path).size; } catch {}
  const meta = JSON.stringify({ nextId, hosts: [...existingHosts], scanIndex, scanByte, records: recordsBase + stats.captured });
  const tmp = file + '.tmp';
  const fd = fs.openSync(tmp, 'w');
  try {
    let bytes = 0;
    const chunks = [];
    let chunkBytes = 0;
    const flush = () => { if (chunks.length) { fs.writeSync(fd, chunks.join('')); chunks.length = 0; chunkBytes = 0; } };
    const put = (line) => {
      const b = Buffer.byteLength(line) + 1;
      if (bytes + b > ESTADO_MAX_BYTES) return false;
      chunks.push(line + '\n');
      bytes += b;
      chunkBytes += b;
      if (chunkBytes >= 4 * 1024 * 1024) flush();
      return true;
    };
    put(meta);
    let filaTotal = 0, filaSalva = 0, vistasSalvas = 0, truncado = false;
    outer: for (const h of hostList) {
      for (const it of h.queue) {
        filaTotal++;
        if (!put('f\t' + it.url + '\t' + it.depth)) { truncado = true; break outer; }
        filaSalva++;
      }
    }
    const seenTotal = seen.size;
    if (!truncado) {
      for (const s of seen) {
        if (!put('s\t' + s)) { truncado = true; break; }
        vistasSalvas++;
      }
    }
    flush();
    try { fs.renameSync(tmp, file); } catch { fs.copyFileSync(tmp, file); fs.rmSync(tmp, { force: true }); }
    if (truncado) log(`estado truncado no teto de ${Math.floor(ESTADO_MAX_BYTES / 1048576)} MB: fila ${filaSalva}/${filaTotal} | vistas ${vistasSalvas}/${seenTotal} | ${(bytes / 1048576).toFixed(1)} MB`);
    else log(`estado salvo: fila ${filaSalva} | vistas ${vistasSalvas} | ${(bytes / 1048576).toFixed(1)} MB`);
  } finally {
    try { fs.closeSync(fd); } catch {}
  }
}

function carregarEstado(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const meta = JSON.parse(lines[0]);
  nextId = meta.nextId || 0;
  recordsBase = meta.records || 0;
  for (const h of meta.hosts || []) existingHosts.add(h);
  let fila = 0;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.charCodeAt(0) !== 102) continue; // 'f'
    const a = line.indexOf('\t');
    const b = line.indexOf('\t', a + 1);
    const href = line.slice(a + 1, b >= 0 ? b : line.length);
    const depth = b >= 0 ? (Number(line.slice(b + 1)) || 0) : 0;
    if (addUrlRaw(href, depth)) fila++;
  }
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line && line.charCodeAt(0) === 115) seen.add(line.slice(2)); // 's'
  }
  return { fila, scanIndex: meta.scanIndex || 0, scanByte: meta.scanByte || 0, records: meta.records || 0 };
}

// ---------- Coleta ----------
let currentHostMsg = '';

async function processTask({ host, url, depth }) {
  const started = Date.now();
  const u = new URL(url);
  const rules = await getRobots(u.origin);
  if (rules.delay) host.crawlDelayMs = Math.max(host.crawlDelayMs, Math.min(rules.delay * 1000, 5000));
  if (!isAllowed(rules, u.pathname + u.search)) { stats.blockedRobots++; return; }

  let res;
  try {
    res = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: HEADERS,
    });
  } catch (e) {
    noteNetErr(e, host.key);
    return;
  }
  host.netFail = 0;

  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (!/text\/html|application\/xhtml\+xml/.test(ct)) {
    stats.skippedType++;
    try { await res.body?.cancel(); } catch {}
    return;
  }
  if (res.status !== 200) {
    stats.notHtmlStatus++;
    // 404/400/410 sao URLs ruins, nao bloqueio do host: nao contam no disjuntor.
    if (res.status === 403 || res.status === 429 || res.status === 401 || res.status >= 500) {
      host.httpFail = (host.httpFail || 0) + 1;
      if (host.httpFail >= HTTP_FAIL_LIMIT) {
        const pausa = Math.min(PAUSE_MAX_MS, HTTP_PAUSE_MS * 2 ** Math.min(4, Math.floor((host.httpFail - HTTP_FAIL_LIMIT) / HTTP_FAIL_LIMIT)));
        host.nextAt = Date.now() + pausa;
        host.pauses = (host.pauses || 0) + 1;
        stats.hostPauses++;
        if (host.pauses === 1) log(`disjuntor: ${host.key} pausado por ${Math.round(pausa / 1000)}s depois de ${host.httpFail} erros HTTP seguidos (status ${res.status})`);
      }
    }
    try { await res.body?.cancel(); } catch {}
    return;
  }
  host.httpFail = 0;
  if (stats.captured >= TARGET_PAGES) {
    try { await res.body?.cancel(); } catch {}
    return;
  }

  let buf;
  try { buf = await readBody(res, MAX_BODY_BYTES); }
  catch (e) { noteNetErr(e, host.key); return; }
  if (!buf.length) return;

  let page;
  try {
    const html = decodeHtml(buf, ct);
    page = parseHtml(html, res.url || url);
  } catch {
    stats.httpErrors++;
    return;
  }

  if (stats.captured >= TARGET_PAGES) return;
  const rec = {
    id: nextId + 1,
    url,
    final_url: res.url || url,
    status: res.status,
    content_type: ct.slice(0, 80),
    lang: page.lang,
    title: page.title,
    description: page.description,
    keywords: page.keywords,
    canonical: page.canonical,
    headings: page.headings,
    text: page.text,
    links: page.links.slice(0, LINKS_STORED),
    links_count: page.linksCount,
    word_count: page.wordCount,
    depth,
    fetched_at: new Date(started).toISOString(),
    elapsed_ms: Date.now() - started,
    size_bytes: buf.length,
  };
  if (!writer.write(rec)) { stop('pouco espaco em disco'); return; }
  nextId++;
  stats.captured++;
  host.captured++;

  if (stats.captured >= TARGET_PAGES) { stop('limite de paginas'); return; }

  const headerRobots = (res.headers.get('x-robots-tag') || '').toLowerCase();
  const nofollow = /nofollow/.test(page.metaRobots.toLowerCase()) || /nofollow/.test(headerRobots);
  if (!nofollow && depth < MAX_DEPTH) {
    const finalHost = new URL(res.url || url).host;
    const internal = [];
    const external = [];
    for (const href of page.links) {
      let lu;
      try { lu = new URL(href); } catch { continue; }
      if (lu.host === finalHost) internal.push(lu); else external.push(lu);
    }
    const ordered = internal.slice(0, LINKS_INTERNAL_CONSIDERED).concat(external.slice(0, LINKS_EXTERNAL_CONSIDERED));
    for (const lu of ordered) {
      const norm = normalizeUrl(lu.href);
      if (norm) addUrl(norm, depth + 1);
    }
  }
}

// ---------- Loop principal ----------
let emptyTicks = 0;
let lastReport = 0;

function progress(force = false) {
  const now = Date.now();
  if (!force && now - lastReport < 10000) return;
  lastReport = now;
  const secs = Math.max(0.001, (now - START) / 1000);
  const rate = stats.captured / secs;
  const mb = (writer.totalBytes / (1024 * 1024)).toFixed(2);
  const topErros = Object.entries(netErrKinds).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${k}=${v}`).join(', ');
  log(`progresso: ${stats.captured}/${TARGET_PAGES} paginas | ${rate.toFixed(1)}/s | fila=${totalQueued} | hosts=${hostList.length} | tentativas=${stats.attempts} | 403/erros_http=${stats.notHtmlStatus} | rede=${stats.netErrors}${topErros ? ' [' + topErros + ']' : ''} | robots=${stats.blockedRobots} | nao_html=${stats.skippedType} | ociosos=${stats.idlePolls} | pausas=${stats.hostPauses} | ${mb} MB | arq=${writer.index}`);
}

function stop(reason) {
  if (stopping) return;
  stopping = true;
  log(`parando: ${reason}`);
}

async function worker() {
  while (!stopping) {
    const task = pickTask();
    if (!task) {
      stats.idlePolls++;
      await new Promise((r) => setTimeout(r, 40));
      continue;
    }
    inflight++;
    try { await processTask(task); }
    catch (e) { stats.httpErrors++; log(`erro inesperado em ${task.url}: ${e?.message || e}`); }
    finally { task.host.active--; inflight--; }
  }
}

async function main() {
  try { fs.writeFileSync(LOG_FILE, ''); } catch {}
  let existentes = { files: 0, records: 0 };
  if (APPEND) {
    let fromEstado = null;
    if (ESTADO_FILE && fs.existsSync(ESTADO_FILE)) {
      try { fromEstado = carregarEstado(ESTADO_FILE); } catch (e) { log(`estado invalido, lendo tudo de novo: ${e?.message || e}`); fromEstado = null; }
    }
    if (fromEstado) {
      existentes = scanData(fromEstado.scanIndex, fromEstado.scanByte);
      existentes.records += fromEstado.records;
      recordsBase = existentes.records;
      if (SEED_EXISTING_LINKS) scanLinks(fromEstado.scanIndex, fromEstado.scanByte);
      log(`modo acrescentar (estado): ${existentes.records} registros em ${existentes.files} arquivo(s) | ${seen.size} URLs ja vistas | ${existingHosts.size} hosts existentes | ${fromEstado.fila} na fila restaurada | proximo id=${nextId + 1}`);
    } else {
      existentes = scanData(0, 0);
      recordsBase = existentes.records;
      if (SEED_EXISTING_LINKS) scanLinks(0, 0);
      log(`modo acrescentar: ${existentes.records} registros em ${existentes.files} arquivo(s) | ${seen.size} URLs ja vistas | ${existingHosts.size} hosts existentes | proximo id=${nextId + 1}`);
      if (ESTADO_FILE) { try { salvarEstado(ESTADO_FILE); log('estado inicial salvo'); } catch (e) { log(`falha ao salvar estado: ${e?.message || e}`); } }
    }
  }
  const seeds = fs.readFileSync(SEEDS_FILE, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    .filter((l, i, arr) => arr.indexOf(l) === i);
  let seeded = 0;
  for (const s of seeds) {
    const u = normalizeUrl(s);
    if (u && addUrl(u, 0)) seeded++;
  }
  const seededLinks = seededLinksAdded;
  // O limite de tempo passa a contar do inicio da coleta, nao do carregamento.
  START = Date.now();
  const modo = APPEND ? (ONLY_EXISTING ? 'somente-sites-atuais' : ONLY_NEW_HOSTS ? 'somente-sites-novos' : 'todos-os-hosts') : 'nova-coleta';
  log(`inicio: modo=${modo} | ${seeded} sementes | ${seededLinks} links dos registros atuais | fila=${totalQueued} | hosts=${hostList.length} | max=${TARGET_PAGES} | concorrencia=${CONCURRENCY} | limite=${MAX_MINUTES} min | arquivo_max=${FILE_LIMIT} bytes | max_hosts=${MAX_HOSTS} | host_cap=${HOST_CAP}`);

  let lastStateSave = Date.now();
  let lastDiskCheck = Date.now();
  const timer = setInterval(() => {
    progress();
    const now = Date.now();
    if (now - lastDiskCheck >= 10000) {
      lastDiskCheck = now;
      if (!writer.diskFull && espacoLivreBytes() < MIN_FREE_BYTES) {
        writer.diskFull = true;
        log(`disco com pouco espaco livre (${Math.floor(espacoLivreBytes() / 1048576)} MB < ${Math.floor(MIN_FREE_BYTES / 1048576)} MB): parando`);
        stop('pouco espaco em disco');
      }
    }
    if (now - START >= MAX_MINUTES * 60000) stop('limite de tempo');
    if (totalQueued === 0 && inflight === 0) {
      emptyTicks++;
      if (emptyTicks >= 10) stop('fila vazia');
    } else emptyTicks = 0;
    if (ESTADO_FILE && Date.now() - lastStateSave >= 5 * 60000) {
      lastStateSave = Date.now();
      try { salvarEstado(ESTADO_FILE); } catch (e) { log(`falha ao salvar estado: ${e?.message || e}`); }
    }
  }, 1000);

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  clearInterval(timer);
  finished = true;
  writer.close();
  if (ESTADO_FILE) { try { salvarEstado(ESTADO_FILE); } catch (e) { log(`falha ao salvar estado: ${e?.message || e}`); } }

  const secs = (Date.now() - START) / 1000;
  const report = {
    projeto: 'Rastro Web Index',
    gerado_em: new Date().toISOString(),
    duracao_segundos: Math.round(secs),
    paginas_capturadas: stats.captured,
    total_registros_no_indice: existentes.records + stats.captured,
    registros_anteriores: existentes.records,
    modo,
    tentativas: stats.attempts,
    hosts_conhecidos: hostList.length,
    hosts_com_paginas: hostList.filter((h) => h.captured > 0).length,
    urls_descobertas: seen.size,
    bloqueadas_por_robots: stats.blockedRobots,
    respostas_nao_html_ou_nao_200: stats.notHtmlStatus,
    tipos_ignorados: stats.skippedType,
    erros_de_rede: stats.netErrors,
    erros_de_parse: stats.httpErrors,
    total_bytes_jsonl: writer.totalBytes,
    total_mb_jsonl: Number((writer.totalBytes / (1024 * 1024)).toFixed(2)),
    limite_bytes_por_arquivo: FILE_LIMIT,
    arquivos: writer.files,
    campos: ['id', 'url', 'final_url', 'status', 'content_type', 'lang', 'title', 'description', 'keywords', 'canonical', 'headings', 'text', 'links', 'links_count', 'word_count', 'depth', 'fetched_at', 'elapsed_ms', 'size_bytes'],
    user_agent: UA,
  };
  fs.writeFileSync(path.join(ROOT, REPORT_NAME), JSON.stringify(report, null, 2) + '\n');
  progress(true);
  log(`fim: ${stats.captured} paginas em ${secs.toFixed(1)}s | ${writer.files.length} arquivo(s) | ${(writer.totalBytes / (1024 * 1024)).toFixed(2)} MB`);
  process.exit(0);
}

main().catch((e) => {
  log(`falha fatal: ${e?.stack || e}`);
  try { writer.close(); } catch {}
  process.exit(1);
});
