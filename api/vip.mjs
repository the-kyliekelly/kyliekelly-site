// VIP list sign-up for the Inner Circle (/vip). Same spam checks as api/subscribe.mjs (honeypot, timing,
// Cloudflare Turnstile), plus it keeps the extra answers, which the older sign-up form cannot do.
//
//   1. The person is added to the Flodesk segment "Inner Circle VIP".
//   2. Every answer is emailed to the business inbox through the contact form's Zapier workflow.
//      The subject line says "YES to a research call" or "no research call", and says so if step 1 failed.
//
// Uses environment variables that already exist in Vercel: TURNSTILE_SECRET_KEY, FLODESK_API_KEY, CONTACT_WEBHOOK_URL.

// The Flodesk segment "Inner Circle VIP" (it was "Inner Circle Waitlist"; the waitlist form on /services feeds it too).
const VIP_SEGMENT_ID = '6ae968ef06fd210ed1e3dac0';

const ALLOWED_HOSTS = new Set([
  'kyliekelly.com',
  'www.kyliekelly.com',
  'kyliekelly-site.vercel.app',
  'localhost',
  '127.0.0.1',
]);

const clip = (value, max) => String(value ?? '').slice(0, max).trim();

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'method-not-allowed' });
  }

  const origin = hostOf(req.headers.origin || req.headers.referer || '');
  if (!ALLOWED_HOSTS.has(origin)) {
    return res.status(403).json({ ok: false, error: 'forbidden' });
  }

  const turnstileSecret = clip(process.env.TURNSTILE_SECRET_KEY, 500);
  const flodeskKey = clip(process.env.FLODESK_API_KEY, 500);
  const hook = process.env.CONTACT_WEBHOOK_URL;
  if (!turnstileSecret || !flodeskKey || !hook || !VIP_SEGMENT_ID) {
    return res.status(500).json({ ok: false, error: 'not-configured' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      body = {};
    }
  }
  body = body && typeof body === 'object' ? body : {};

  // Bots fill in the hidden field, or post the instant the page loads. Pretend it worked and keep nothing.
  // The time is measured in their browser, so a wrong clock on their device can't drop a real sign-up.
  const elapsed = Number(body.elapsed);
  if (clip(body.website, 200) || (Number.isFinite(elapsed) && elapsed < 2500)) {
    return res.status(200).json({ ok: true });
  }

  const firstName = clip(body.firstName, 120);
  const email = clip(body.email, 200).toLowerCase();
  const business = clip(body.business, 200);
  const revenue = clip(body.revenue, 40);
  const goal = clip(body.goal, 40);
  const obstacle = clip(body.obstacle, 2000);
  const call = body.call === 'yes' ? 'yes' : body.call === 'no' ? 'no' : '';
  const token = clip(body.token, 2100);

  if (!firstName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !business || !revenue || !goal || !call) {
    return res.status(400).json({ ok: false, error: 'missing-fields' });
  }
  if (!token) {
    return res.status(400).json({ ok: false, error: 'captcha' });
  }

  const ip = clip(String(req.headers['x-forwarded-for'] || '').split(',')[0], 64);
  try {
    const verify = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret: turnstileSecret, response: token, ...(ip ? { remoteip: ip } : {}) }),
      signal: AbortSignal.timeout(10000),
    });
    const result = await verify.json();
    if (!result || result.success !== true) {
      return res.status(400).json({ ok: false, error: 'captcha' });
    }
  } catch {
    return res.status(502).json({ ok: false, error: 'captcha-unavailable' });
  }

  // Add them to Flodesk first, so the email below can say if that didn't work.
  let inFlodesk = false;
  try {
    const response = await fetch('https://api.flodesk.com/v1/subscribers', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${flodeskKey}:`).toString('base64')}`,
        'User-Agent': 'kyliekelly.com (https://kyliekelly.com)',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email, first_name: firstName, segment_ids: [VIP_SEGMENT_ID] }),
      signal: AbortSignal.timeout(10000),
    });
    inFlodesk = response.ok;
    if (!response.ok) console.error('Flodesk API refused the VIP sign-up', response.status);
  } catch (error) {
    console.error('Flodesk API call failed', String(error).slice(0, 300));
  }

  // Every answer goes to the business inbox, using the same fields the contact form sends.
  const flag = call === 'yes' ? 'YES to a research call' : 'no research call';
  const message = [
    ...(inFlodesk ? [] : ['NOT ADDED TO FLODESK. Please add this person to "Inner Circle VIP" by hand.']),
    `Research call: ${call.toUpperCase()}`,
    `First name: ${firstName}`,
    `Email: ${email}`,
    `Business: ${business}`,
    `Monthly revenue now: ${revenue}`,
    `Monthly revenue wanted in 12 months: ${goal}`,
    `Main thing in the way: ${obstacle || '(left blank)'}`,
  ].join('\n');
  try {
    const saved = await fetch(hook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: firstName,
        email,
        subject: `VIP list: ${flag}${inFlodesk ? '' : ' (ADD TO FLODESK BY HAND)'}`,
        found: 'VIP list page',
        message,
        website: '',
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!saved.ok) {
      return res.status(502).json({ ok: false, error: 'delivery-failed' });
    }
  } catch {
    return res.status(502).json({ ok: false, error: 'delivery-failed' });
  }

  return res.status(200).json({ ok: true });
}
