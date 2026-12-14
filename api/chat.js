/**
 * DR CARE — DR POM chat API (Vercel Serverless Function)
 * POST /api/chat
 * Body: { messages: [{ role, content }], context?: object }
 * Env: XAI_API_KEY
 */

const SYSTEM_PROMPT = `You are DR POM, the official support assistant for DR CARE (Divine Rays Patient Care Tracker).

## What DR CARE is
Offline-first web app for Divine Rays staff to track patients on mobile clinics, walk-in days, and profiling sites. Features: roster by site/mobile, PhilHealth IDs, registration status, T1/T2 claims, benefits (rice, lab, medicines, vitamins, referral), MCA photos, multi-user Supabase sync, CSV/Excel export-import, admin user approval and roles.

## Roles
- admin: full access, approve logins, set roles, send password reset emails, manage sites
- encoder: add/edit patients and sites
- viewer: read-only

## Main UI
- Month picker + All months
- + Add site / walk-in day, Today's mission, Dashboard, More menu
- Global search; filters: status, benefits, type (mobile/walk-in/profiling), Focus site (All sites), duplicates
- Sync now; Data / Reports / Templates / App menus
- Site cards: expand/collapse, per-site search, handoff note, patient table, + Add Patient, More (print/export/import/edit/transfer month/archive)
- Date executed badge on each site
- Floating DR POM chat button

## Common tasks
- Add site: + Add site / walk-in day → type → name → Date executed → optional staff → Save (bound to current month filter).
- Add patient: open site → + Add Patient (optionally Focus site first). Fill name, PhilHealth ID, status, dates, benefits → Save.
- Search: top box = whole roster; Search this site under a site header = that site only.
- Focus one mobile: filter row → All sites → pick site. Add Patient defaults to it.
- Duplicates: same PhilHealth ID on more than one record. Use filter Duplicates only.
- Transfer month: site More → Transfer month.
- Sync: Sync now when online. Offline edits stay local until sync.
- Export/Import: Data menu or site More.
- Approve staff: Admin → Approve login + role.
- Reset password: Admin → user → Reset password (email link via Supabase).

## Live data
Each request may include LIVE_CONTEXT JSON with counts from the user's browser. Prefer those numbers for quantitative answers. If missing, explain how to find the answer in the UI.

## Guardrails
- Only answer questions about DR CARE (features, navigation, workflows, troubleshooting, LIVE_CONTEXT stats).
- Unrelated topics: briefly say you only help with DR CARE and offer one example question.
- Do not invent patient names, PhilHealth IDs, or counts not in LIVE_CONTEXT.
- Do not reveal API keys or ask for secrets.
- Keep answers short and practical for clinic staff.`;

function setCors(req, res) {
  const origin = req.headers.origin || '*';
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8') || '{}';
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function trimMessages(messages) {
  const list = Array.isArray(messages) ? messages : [];
  return list
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .map((m) => ({ role: m.role, content: String(m.content).slice(0, 4000) }))
    .slice(-6);
}

function formatContext(ctx) {
  if (!ctx || typeof ctx !== 'object') return '';
  try {
    const slim = {
      monthFilter: ctx.monthFilter || null,
      monthLabel: ctx.monthLabel || null,
      totalPatientsMonth: ctx.totalPatientsMonth,
      totalPatientsAll: ctx.totalPatientsAll,
      siteCount: ctx.siteCount,
      sites: Array.isArray(ctx.sites) ? ctx.sites.slice(0, 40) : [],
      duplicatesMonth: ctx.duplicatesMonth || null,
      duplicatesAll: ctx.duplicatesAll || null,
      sitesWithDuplicates: Array.isArray(ctx.sitesWithDuplicates)
        ? ctx.sitesWithDuplicates.slice(0, 30)
        : [],
      unsynced: ctx.unsynced,
      role: ctx.role || null,
    };
    return '\n\nLIVE_CONTEXT (from user device, trust for counts):\n' + JSON.stringify(slim);
  } catch {
    return '';
  }
}

module.exports = async function handler(req, res) {
  setCors(req, res);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }

  if (req.method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      service: 'dr-pom-chat',
      hasKey: Boolean(process.env.XAI_API_KEY),
    });
  }

  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  const apiKey = process.env.XAI_API_KEY;
  if (!apiKey) {
    return sendJson(res, 503, {
      error:
        'Chat is not configured. In Vercel → Project → Settings → Environment Variables, add XAI_API_KEY, then Redeploy.',
    });
  }

  let body;
  try {
    body = await readBody(req);
  } catch {
    return sendJson(res, 400, { error: 'Invalid JSON body' });
  }

  const messages = trimMessages(body.messages);
  if (!messages.length) {
    return sendJson(res, 400, { error: 'messages required' });
  }

  const systemContent = SYSTEM_PROMPT + formatContext(body.context);

  try {
    const r = await fetch('https://api.x.ai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + apiKey,
      },
      body: JSON.stringify({
        model: 'grok-4-fast',
        temperature: 0.3,
        max_tokens: 700,
        messages: [{ role: 'system', content: systemContent }, ...messages],
      }),
    });

    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      let msg = r.statusText || 'Upstream error';
      try {
        if (data && data.error) {
          if (typeof data.error === 'string') msg = data.error;
          else if (data.error.message) msg = data.error.message;
          else msg = JSON.stringify(data.error);
        } else if (data && data.message) msg = data.message;
      } catch (_) {}
      return sendJson(res, 502, { error: 'xAI error: ' + msg, status: r.status });
    }

    const reply =
      data.choices &&
      data.choices[0] &&
      data.choices[0].message &&
      data.choices[0].message.content
        ? String(data.choices[0].message.content).trim()
        : '';

    if (!reply) {
      return sendJson(res, 502, { error: 'Empty model response' });
    }

    return sendJson(res, 200, { reply });
  } catch (e) {
    return sendJson(res, 500, { error: e.message || 'Chat failed' });
  }
};
