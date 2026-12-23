#!/usr/bin/env node
/**
 * Regenera o layout dinâmico do README do perfil:
 *  - assets/stats.svg      -> números públicos do GitHub
 *  - assets/languages.svg  -> linguagens por bytes de código
 *  - assets/activity.svg   -> últimos eventos públicos
 *  - assets/snake.svg      -> cobrinha de contribuições com fundo dark navy
 *  - README.md             -> bloco entre <!-- AUTO:START --> e <!-- AUTO:END -->
 *
 * Uso local: node scripts/update-profile.mjs
 * Variáveis opcionais: GITHUB_TOKEN, PROFILE_USER
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USER = process.env.PROFILE_USER || 'allanlealluz';
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
const API = 'https://api.github.com';

const HEADERS = {
  'User-Agent': `${USER}-profile-readme`,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
};

const FONT_DISPLAY = "'Segoe UI', -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif";
const FONT_MONO = "ui-monospace, 'Cascadia Code', 'SFMono-Regular', Consolas, 'Liberation Mono', monospace";

const C = {
  bg0: '#070c15',
  bg1: '#0b1220',
  panel: '#0e1728',
  panel2: '#111d31',
  line: '#22324e',
  lineSoft: '#1a2942',
  track: '#0b1322',
  text: '#e9eef7',
  muted: '#9aacc8',
  dim: '#7286a3',
  faint: '#566b8a',
  accent: '#7aa7ff',
  mint: '#7ff0c4',
  warm: '#ffcf8a',
  purple: '#b48cff',
  sky: '#6fd3ff',
  pink: '#ff9db5',
};

const LANG_COLORS = [C.accent, C.mint, C.warm, C.purple, C.sky, C.pink];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ────────────────────────────── API ────────────────────────────── */

async function api(url, { optional = false } = {}) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(25000) });
      if (res.ok) return await res.json();
      if (res.status === 404 && optional) return null;

      const retryable = res.status === 403 || res.status === 429 || res.status >= 500;
      const error = new Error(`GitHub API ${res.status} em ${url}`);
      if (!retryable) throw error;
      lastError = error;
    } catch (error) {
      if (error.message?.startsWith('GitHub API') && !/ (403|429|5\d\d) /.test(`${error.message} `)) {
        throw error;
      }
      lastError = error;
    }
    await sleep(1000 * (attempt + 1));
  }
  throw lastError;
}

async function fetchProfileData() {
  const user = await api(`${API}/users/${USER}`);

  const repos = [];
  for (let page = 1; page <= 5; page++) {
    const batch = await api(`${API}/users/${USER}/repos?per_page=100&page=${page}&sort=pushed`);
    if (!Array.isArray(batch) || batch.length === 0) break;
    repos.push(...batch);
    if (batch.length < 100) break;
  }

  const ownRepos = repos.filter((repo) => !repo.fork);
  const totalStars = ownRepos.reduce((sum, repo) => sum + (repo.stargazers_count || 0), 0);
  const candidates = ownRepos
    .filter((repo) => !repo.archived && repo.size > 0)
    .sort((a, b) => new Date(b.pushed_at) - new Date(a.pushed_at))
    .slice(0, 30);

  const languageBytes = new Map();
  for (const repo of candidates) {
    try {
      const langs = await api(`${API}/repos/${USER}/${repo.name}/languages`, { optional: true });
      if (!langs) continue;
      for (const [name, bytes] of Object.entries(langs)) {
        languageBytes.set(name, (languageBytes.get(name) || 0) + bytes);
      }
    } catch (error) {
      console.warn(`aviso: não foi possível ler linguagens de ${repo.name}: ${error.message}`);
    }
  }

  let languages = [...languageBytes.entries()]
    .map(([name, bytes]) => ({ name, bytes }))
    .sort((a, b) => b.bytes - a.bytes);
  let languageTotal = languages.reduce((sum, lang) => sum + lang.bytes, 0);

  if (languages.length === 0) {
    const counts = new Map();
    for (const repo of candidates) {
      if (repo.language) counts.set(repo.language, (counts.get(repo.language) || 0) + 1);
    }
    languages = [...counts.entries()].map(([name, count]) => ({ name, bytes: count }));
    languageTotal = languages.reduce((sum, lang) => sum + lang.bytes, 0);
  }

  const topLanguages = languages.slice(0, 6).map((lang, index) => ({
    name: lang.name,
    pct: languageTotal > 0 ? (lang.bytes / languageTotal) * 100 : 0,
    color: LANG_COLORS[index % LANG_COLORS.length],
  }));

  let events = [];
  try {
    events = (await api(`${API}/users/${USER}/events/public?per_page=100`, { optional: true })) || [];
  } catch (error) {
    console.warn(`aviso: não foi possível ler a atividade pública: ${error.message}`);
  }

  return {
    user,
    repos,
    ownCount: ownRepos.length,
    totalStars,
    languageCount: languages.length,
    languagesFetched: candidates.length,
    topLanguages,
    events,
  };
}

/* ─────────────────────────── formatação ────────────────────────── */

function esc(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function truncate(text, max) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

const numberFmt = new Intl.NumberFormat('pt-BR');

function spDateParts(date) {
  const parts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value ?? '';
  return {
    day: get('day'),
    month: get('month'),
    year: get('year'),
    hour: get('hour'),
    minute: get('minute'),
  };
}

function relativeTime(isoDate, now) {
  const then = new Date(isoDate);
  const diffMs = Math.max(0, now.getTime() - then.getTime());
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 1) return 'agora mesmo';
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `há ${hours} h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `há ${days} ${days === 1 ? 'dia' : 'dias'}`;
  const months = Math.floor(days / 30);
  if (months < 12) return `há ${months} ${months === 1 ? 'mês' : 'meses'}`;
  const years = Math.floor(days / 365);
  return `há ${years} ${years === 1 ? 'ano' : 'anos'}`;
}

function mapEvent(event, now) {
  const fullName = event.repo?.name || '';
  const [owner, ...rest] = fullName.split('/');
  const name = rest.join('/') || fullName;
  const own = owner === USER;
  const payload = event.payload || {};
  const base = {
    type: event.type,
    own,
    fullName,
    repo: own ? name : fullName,
    time: relativeTime(event.created_at, now),
    createdAt: event.created_at,
    color: C.accent,
  };

  switch (event.type) {
    case 'PushEvent': {
      const commits = payload.commits || [];
      const count = payload.size || commits.length || 1;
      const message = commits[0]?.message?.split('\n')[0] || '';
      return {
        ...base,
        detail: `${count} commit${count === 1 ? '' : 's'}${message ? ` · ${message}` : ''}`,
      };
    }
    case 'CreateEvent': {
      const refType = payload.ref_type || '';
      const ref = payload.ref ? ` ${payload.ref}` : '';
      return {
        ...base,
        color: C.mint,
        detail: refType === 'repository' ? 'criou um novo repositório' : `criou ${refType}${ref}`.trim(),
      };
    }
    case 'DeleteEvent': {
      const refType = payload.ref_type || 'ref';
      const ref = payload.ref ? ` ${payload.ref}` : '';
      return { ...base, color: C.pink, detail: `removeu ${refType}${ref}`.trim() };
    }
    case 'PullRequestEvent': {
      const actions = {
        opened: 'abriu',
        closed: payload.pull_request?.merged ? 'mergeou' : 'fechou',
        reopened: 'reabriu',
        synchronize: 'atualizou',
      };
      const action = actions[payload.action] || 'atualizou';
      const num = payload.number ? ` #${payload.number}` : '';
      const title = payload.pull_request?.title ? ` · ${payload.pull_request.title}` : '';
      return { ...base, color: C.warm, detail: `${action} o pull request${num}${title}` };
    }
    case 'PullRequestReviewEvent': {
      const num = payload.pull_request?.number ? ` #${payload.pull_request.number}` : '';
      return { ...base, color: C.warm, detail: `revisou o pull request${num}` };
    }
    case 'IssuesEvent': {
      const actions = { opened: 'abriu', closed: 'fechou', reopened: 'reabriu', edited: 'editou' };
      const action = actions[payload.action] || 'atualizou';
      const num = payload.issue?.number ? ` #${payload.issue.number}` : '';
      return { ...base, color: C.warm, detail: `${action} a issue${num}` };
    }
    case 'IssueCommentEvent': {
      const isPr = Boolean(payload.issue?.pull_request);
      const num = payload.issue?.number ? ` #${payload.issue.number}` : '';
      return {
        ...base,
        color: C.warm,
        detail: `comentou no ${isPr ? 'pull request' : 'issue'}${num}`,
      };
    }
    case 'ReleaseEvent': {
      const release = payload.release?.name || payload.release?.tag_name || '';
      return { ...base, color: C.mint, detail: `publicou a release ${release}`.trim() };
    }
    case 'WatchEvent':
      return { ...base, color: C.purple, detail: 'marcou o repositório com estrela' };
    case 'ForkEvent':
      return { ...base, color: C.purple, detail: 'fez fork do repositório' };
    case 'PublicEvent':
      return { ...base, color: C.mint, detail: 'tornou o repositório público' };
    case 'CommitCommentEvent':
      return { ...base, detail: 'comentou em um commit' };
    default:
      return { ...base, detail: 'atividade recente no repositório' };
  }
}

function pickRecentActivity(events, now, limit = 5) {
  const mapped = events.map((event) => mapEvent(event, now)).filter((item) => item.fullName);
  const ordered = [...mapped.filter((item) => item.own), ...mapped.filter((item) => !item.own)];
  const seen = new Set();
  const picked = [];
  for (const item of ordered) {
    if (seen.has(item.fullName)) continue;
    seen.add(item.fullName);
    picked.push(item);
    if (picked.length >= limit) break;
  }
  // A seleção prioriza repositórios próprios, mas a exibição segue a ordem cronológica.
  return picked.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

/* ───────────────────────────── SVGs ────────────────────────────── */

function cardDefs(id, height, width = 1200) {
  return `
    <defs>
      <linearGradient id="bg-${id}" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="${C.panel}"/>
        <stop offset="1" stop-color="#0a1120"/>
      </linearGradient>
      <radialGradient id="glowA-${id}" cx="0.5" cy="0.5" r="0.5">
        <stop offset="0" stop-color="${C.accent}" stop-opacity="0.13"/>
        <stop offset="1" stop-color="${C.accent}" stop-opacity="0"/>
      </radialGradient>
      <radialGradient id="glowB-${id}" cx="0.5" cy="0.5" r="0.5">
        <stop offset="0" stop-color="${C.mint}" stop-opacity="0.07"/>
        <stop offset="1" stop-color="${C.mint}" stop-opacity="0"/>
      </radialGradient>
      <clipPath id="clip-${id}">
        <rect x="0" y="0" width="${width}" height="${height}" rx="20"/>
      </clipPath>
    </defs>`;
}

function cardShell(id, title, desc, width, height, kicker, rightLabel, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-labelledby="t-${id} d-${id}">
  <title id="t-${id}">${esc(title)}</title>
  <desc id="d-${id}">${esc(desc)}</desc>
  ${cardDefs(id, height, width)}
  <g clip-path="url(#clip-${id})">
    <rect x="0" y="0" width="${width}" height="${height}" fill="url(#bg-${id})"/>
    <circle cx="90" cy="0" r="330" fill="url(#glowA-${id})"/>
    <circle cx="${width - 70}" cy="${height}" r="300" fill="url(#glowB-${id})"/>
    <text x="40" y="45" font-family="${FONT_MONO}" font-size="15.5" font-weight="600" letter-spacing="2.2" fill="${C.mint}">${esc(kicker)}</text>
    <text x="${width - 40}" y="45" text-anchor="end" font-family="${FONT_MONO}" font-size="13.5" letter-spacing="0.8" fill="${C.dim}">${esc(rightLabel)}</text>
    <line x1="40" y1="64" x2="${width - 40}" y2="64" stroke="${C.line}" stroke-width="1"/>
    ${body}
  </g>
  <rect x="0.75" y="0.75" width="${width - 1.5}" height="${height - 1.5}" rx="20" fill="none" stroke="${C.line}" stroke-width="1.5"/>
</svg>
`;
}

function buildStatsSvg(data, updatedShort) {
  const items = [
    { value: data.user.public_repos, label: 'REPOSITÓRIOS PÚBLICOS', color: C.text },
    { value: data.ownCount, label: 'PROJETOS PRÓPRIOS', color: C.accent },
    { value: data.totalStars, label: 'ESTRELAS RECEBIDAS', color: C.warm },
    { value: data.user.followers, label: 'SEGUIDORES', color: C.mint },
  ];

  const body = items
    .map((item, index) => {
      const centerX = 40 + index * 280 + 140;
      const divider =
        index > 0
          ? `<line x1="${40 + index * 280}" y1="88" x2="${40 + index * 280}" y2="170" stroke="${C.lineSoft}" stroke-width="1"/>`
          : '';
      return `${divider}
    <text x="${centerX}" y="136" text-anchor="middle" font-family="${FONT_DISPLAY}" font-size="50" font-weight="800" letter-spacing="-1.5" fill="${item.color}">${esc(numberFmt.format(item.value))}</text>
    <text x="${centerX}" y="166" text-anchor="middle" font-family="${FONT_MONO}" font-size="13.5" letter-spacing="1.4" fill="${C.muted}">${esc(item.label)}</text>`;
    })
    .join('\n');

  const alt = `Estatísticas do GitHub de ${USER}: ${items.map((item) => `${numberFmt.format(item.value)} ${item.label.toLowerCase()}`).join(', ')}`;
  return cardShell(
    'stats',
    'Estatísticas do GitHub',
    alt,
    1200,
    200,
    'GITHUB / NÚMEROS',
    `ATUALIZADO EM ${updatedShort}`,
    body
  );
}

function buildLanguagesSvg(data, updatedShort) {
  const langs = data.topLanguages.length > 0 ? data.topLanguages : [];
  const rowHeight = 50;
  const firstRowY = 104;
  const height = 152 + Math.max(0, langs.length - 1) * rowHeight;

  const rows = langs
    .map((lang, index) => {
      const y = firstRowY + index * rowHeight;
      const pct = lang.pct;
      const pctLabel = pct >= 10 ? `${pct.toFixed(0)}%` : `${pct.toFixed(1)}%`;
      const barWidth = Math.max(6, Math.round(1082 * (pct / 100)));
      const separator =
        index < langs.length - 1
          ? `<line x1="78" y1="${y + 30}" x2="1160" y2="${y + 30}" stroke="${C.lineSoft}" stroke-width="1" stroke-dasharray="3 6"/>`
          : '';
      return `
    <text x="40" y="${y}" font-family="${FONT_MONO}" font-size="13.5" fill="${C.faint}">${String(index + 1).padStart(2, '0')}</text>
    <text x="78" y="${y}" font-family="${FONT_DISPLAY}" font-size="18" font-weight="600" fill="${C.text}">${esc(lang.name)}</text>
    <text x="1160" y="${y}" text-anchor="end" font-family="${FONT_MONO}" font-size="15" fill="${C.muted}">${esc(pctLabel)}</text>
    <rect x="78" y="${y + 12}" width="1082" height="8" rx="4" fill="${C.track}"/>
    <rect x="78" y="${y + 12}" width="${barWidth}" height="8" rx="4" fill="${lang.color}"/>
    ${separator}`;
    })
    .join('\n');

  const fallback = langs.length
    ? rows
    : `<text x="40" y="112" font-family="${FONT_DISPLAY}" font-size="18" fill="${C.muted}">Sem dados de linguagens disponíveis no momento.</text>`;

  const alt = langs.length
    ? `Linguagens mais usadas nos repositórios públicos de ${USER}: ${langs.map((lang) => `${lang.name} ${lang.pct.toFixed(1)}%`).join(', ')}`
    : 'Linguagens mais usadas nos repositórios públicos';

  return cardShell(
    'langs',
    'Linguagens mais usadas',
    alt,
    1200,
    height,
    'GITHUB / LINGUAGENS',
    `POR BYTES DE CÓDIGO · ${data.languagesFetched} REPOS`,
    fallback
  );
}

function buildActivitySvg(items, updatedShort) {
  const rowHeight = 58;
  const firstRowY = 108;
  const height = 156 + Math.max(0, items.length - 1) * rowHeight;

  const rows = items
    .map((item, index) => {
      const y = firstRowY + index * rowHeight;
      const detail = truncate(item.detail, 92);
      const separator =
        index < items.length - 1
          ? `<line x1="78" y1="${y + 38}" x2="1160" y2="${y + 38}" stroke="${C.lineSoft}" stroke-width="1" stroke-dasharray="3 6"/>`
          : '';
      return `
    <circle cx="52" cy="${y - 6}" r="4" fill="${item.color}"/>
    <text x="78" y="${y}" font-family="${FONT_MONO}" font-size="16.5" font-weight="600" fill="${C.text}">${esc(truncate(item.repo, 46))}</text>
    <text x="1160" y="${y}" text-anchor="end" font-family="${FONT_MONO}" font-size="14" fill="${C.dim}">${esc(item.time)}</text>
    <text x="78" y="${y + 24}" font-family="${FONT_DISPLAY}" font-size="16" fill="${C.muted}">${esc(detail)}</text>
    ${separator}`;
    })
    .join('\n');

  const fallback = items.length
    ? rows
    : `<text x="40" y="112" font-family="${FONT_DISPLAY}" font-size="18" fill="${C.muted}">Nenhuma atividade pública recente para mostrar.</text>`;

  const alt = items.length
    ? `Atividade pública recente de ${USER}: ${items
        .map((item) => `${item.repo} — ${item.detail} (${item.time})`)
        .join('; ')}`
    : 'Atividade pública recente';

  return cardShell(
    'activity',
    'Atividade recente no GitHub',
    alt,
    1200,
    height,
    'GITHUB / ATIVIDADE RECENTE',
    `ATUALIZADO EM ${updatedShort}`,
    fallback
  );
}

/* ───────────────────────────── snake ───────────────────────────── */

function restyleSnake(svg) {
  const styled = svg
    .replace(/--cb:[^;}]+/, '--cb:#16243c')
    .replace(/--cs:[^;}]+/, '--cs:#7ff0c4')
    .replace(/--ce:[^;}]+/, `--ce:#111d31`)
    .replace(/--c0:[^;}]+/, '--c0:#16243c')
    .replace(/--c1:[^;}]+/, '--c1:#1b3355')
    .replace(/--c2:[^;}]+/, '--c2:#274a7e')
    .replace(/--c3:[^;}]+/, '--c3:#4a79bf')
    .replace(/--c4:[^;}]+/, '--c4:#7aa7ff');

  const viewBox = styled.match(/viewBox="([^"]+)"/);
  let rect = '';
  if (viewBox) {
    const [x, y, w, h] = viewBox[1].trim().split(/[\s,]+/).map(Number);
    if ([x, y, w, h].every(Number.isFinite)) {
      rect = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="18" fill="${C.bg1}" stroke="${C.line}" stroke-width="1"/>`;
    }
  }
  if (!rect) {
    rect = `<rect x="0" y="0" width="100%" height="100%" rx="18" fill="${C.bg1}" stroke="${C.line}" stroke-width="1"/>`;
  }
  return styled.replace(/(<svg\b[^>]*>)/, `$1${rect}`);
}

/* ───────────────────────────── main ────────────────────────────── */

async function main() {
  const now = new Date();
  const parts = spDateParts(now);
  const updatedShort = `${parts.day}/${parts.month}/${parts.year}`;
  const updatedLong = `${parts.day}/${parts.month}/${parts.year} às ${parts.hour}:${parts.minute} (BRT)`;
  const version = `${parts.year}${parts.month}${parts.day}${parts.hour}${parts.minute}`;

  console.log(`Buscando dados públicos de ${USER}...`);
  const data = await fetchProfileData();
  const activity = pickRecentActivity(data.events, now);

  await mkdir(path.join(ROOT, 'assets'), { recursive: true });

  const statsSvg = buildStatsSvg(data, updatedShort);
  const languagesSvg = buildLanguagesSvg(data, updatedShort);
  const activitySvg = buildActivitySvg(activity, updatedShort);

  await writeFile(path.join(ROOT, 'assets', 'stats.svg'), statsSvg);
  await writeFile(path.join(ROOT, 'assets', 'languages.svg'), languagesSvg);
  await writeFile(path.join(ROOT, 'assets', 'activity.svg'), activitySvg);

  const distSnake = path.join(ROOT, 'dist', 'snake.svg');
  if (existsSync(distSnake)) {
    const snake = await readFile(distSnake, 'utf8');
    await writeFile(path.join(ROOT, 'assets', 'snake.svg'), restyleSnake(snake));
    console.log('assets/snake.svg atualizada');
  } else {
    console.log('dist/snake.svg ausente — mantendo assets/snake.svg atual');
  }

  const statsAlt = `Estatísticas públicas do GitHub de ${USER}: ${numberFmt.format(data.user.public_repos)} repositórios públicos, ${numberFmt.format(data.ownCount)} projetos próprios, ${numberFmt.format(data.totalStars)} estrelas recebidas e ${numberFmt.format(data.user.followers)} seguidores.`;
  const langsAlt = data.topLanguages.length
    ? `Linguagens mais usadas por ${USER}, por bytes de código: ${data.topLanguages.map((lang) => `${lang.name} ${lang.pct.toFixed(1)}%`).join(', ')}.`
    : 'Linguagens mais usadas nos repositórios públicos.';
  const activityAlt = activity.length
    ? `Atividade pública recente de ${USER}: ${activity.map((item) => `${item.repo} — ${item.detail}`).join('; ')}.`
    : 'Atividade pública recente.';

  const autoBlock = `<!-- AUTO:START -->
## 07 · GitHub em movimento

<div align="center">

<a href="https://github.com/${USER}?tab=repositories">
  <img src="assets/stats.svg?v=${version}" width="100%" alt="${esc(statsAlt)}" />
</a>

<img src="assets/languages.svg?v=${version}" width="100%" alt="${esc(langsAlt)}" />

<img src="assets/activity.svg?v=${version}" width="100%" alt="${esc(activityAlt)}" />

<img src="assets/snake.svg?v=${version}" width="100%" alt="Gráfico de contribuições de ${USER} com a cobrinha" />

<sub>Layout atualizado automaticamente em ${updatedLong} pela GitHub Action <a href="https://github.com/${USER}/${USER}/actions/workflows/readme.yml"><code>readme.yml</code></a>.</sub>

</div>
<!-- AUTO:END -->`;

  const readmePath = path.join(ROOT, 'README.md');
  const readme = await readFile(readmePath, 'utf8');
  if (!readme.includes('<!-- AUTO:START -->') || !readme.includes('<!-- AUTO:END -->')) {
    throw new Error('README.md precisa conter os marcadores <!-- AUTO:START --> e <!-- AUTO:END -->');
  }
  const nextReadme = readme.replace(
    /<!-- AUTO:START -->[\s\S]*?<!-- AUTO:END -->/,
    () => autoBlock
  );
  await writeFile(readmePath, nextReadme);

  console.log(
    `OK — ${data.user.public_repos} repos públicos, ${data.ownCount} próprios, ${data.totalStars} estrelas, ${data.user.followers} seguidores, ${data.topLanguages.length} linguagens no card, ${activity.length} eventos na atividade.`
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
