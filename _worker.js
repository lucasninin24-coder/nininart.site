/*
 * Serveur du site Ninin sur Cloudflare Pages (mode « _worker.js »).
 * - Les pages et les fichiers du site sont servis tels quels (env.ASSETS).
 * - /api/products   : catalogue de la boutique (base KV, sinon produits.json)
 * - /api/checkout   : crée le paiement Stripe ou PayPal (prix recalculés ici)
 * - /api/stripe-return, /api/paypal-return : enregistrent la commande au retour du paiement
 * - /api/stripe-webhook : (facultatif) confirmation de paiement envoyée par Stripe
 * - /api/admin      : page « Gestion » (connexion par mot de passe)
 * - /api/form       : formulaires contact et newsletter (via Brevo)
 * - /media/...      : photos ajoutées depuis la page Gestion ou importées de Wix
 *
 * Réglages à faire dans Cloudflare (Settings) :
 *   Liaison KV nommée « KV »
 *   Secrets : ADMIN_PASSWORD, STRIPE_SECRET_KEY, PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET,
 *             BREVO_API_KEY, CONTACT_EMAIL, BREVO_SENDER, (facultatifs) BREVO_LIST_ID,
 *             PAYPAL_ENV=sandbox pour tester, STRIPE_WEBHOOK_SECRET
 */

const DEFAULT_SETTINGS = { shipping: { FR: 10, EU: 20, WORLD: 35 }, freeFrom: null };
const EU = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'];
const WORLD = ['GB', 'CH', 'NO', 'IS', 'LI', 'MC', 'AD', 'US', 'CA', 'MX', 'AR', 'BR', 'CL', 'CO', 'PE', 'BO', 'EC', 'UY', 'PY', 'CR', 'GT', 'PA', 'DO', 'AU', 'NZ', 'JP', 'KR', 'SG', 'HK', 'TW', 'IL', 'AE', 'MA', 'TN', 'ZA', 'TR', 'IN', 'TH', 'MY', 'ID', 'PH', 'VN'];
const ZONES = { FR: ['FR', 'MC'], EU: EU, WORLD: WORLD, PICKUP: [] };
const ZONE_LABEL = { FR: 'France', EU: 'Union européenne', WORLD: 'International', PICKUP: 'Retrait à l’atelier (Montrouge)' };
const ADMIN_TTL = 7 * 24 * 3600;

export default {
  async fetch(request, env, ctx) {
    env = Object.assign({}, env, { __request: request });
    const url = new URL(request.url);
    const p = url.pathname;
    try {
      if (p.startsWith('/api/')) return await api(request, env, url, ctx);
      if (p.startsWith('/media/')) return await serveMedia(request, env, decodeURIComponent(p.slice(7)));
      if (url.hostname.startsWith('gestion.') && (p === '/' || p === '/index.html')) {
        return await env.ASSETS.fetch(new Request(new URL('/admin.html', url), request));
      }
      if ((url.hostname.startsWith('streetart.') || url.hostname.startsWith('peintureurbaine.') || url.hostname.startsWith('peinture-urbaine.')) && (p === '/' || p === '/index.html')) {
        return await env.ASSETS.fetch(new Request(new URL('/carte-street-art.html', url), request));
      }
      const res = await env.ASSETS.fetch(request);
      if (res.status === 404 && env.KV && (p.startsWith('/img/') || p.startsWith('/video/'))) {
        const m = await serveMedia(request, env, decodeURIComponent(p.slice(1)));
        if (m.status !== 404) return m;
      }
      return res;
    } catch (e) {
      if (p.startsWith('/api/')) return json({ error: 'Erreur du serveur : ' + (e && e.message || e) }, 500);
      throw e;
    }
  }
};

/* ---------------- Outils ---------------- */
function json(d, status = 200, extra = {}) {
  return new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra } });
}
function redirect(to, status = 303) { return new Response(null, { status, headers: { location: to } }); }
function cents(n) { return Math.round(Number(n) * 100); }
function money(c) { return (c / 100).toFixed(2); }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function newRef() {
  const a = new Uint8Array(4); crypto.getRandomValues(a);
  const d = new Date().toISOString().slice(2, 10).replace(/-/g, '');
  return 'N' + d + '-' + [...a].map(x => x.toString(16).padStart(2, '0')).join('').toUpperCase();
}
function need(env, ...keys) {
  const miss = keys.filter(k => !env[k]);
  if (miss.length) throw new Error('Réglage manquant dans Cloudflare : ' + miss.join(', '));
}

/* ---------------- Données ---------------- */
async function getProducts(env, request) {
  if (env.KV) {
    const v = await env.KV.get('products', 'json');
    if (v) {
      /* Œuvres ajoutées depuis le dépôt : insérées une seule fois dans la base (ensuite modifiables dans la gestion) */
      try {
        const done = (await env.KV.get('extras_done', 'json')) || [];
        const r = await env.ASSETS.fetch(new Request(new URL('/produits-extra.json', request.url)));
        const extra = r.ok ? await r.json() : [];
        const fresh = extra.filter(p => !done.includes(p.id) && !v.some(x => x.id === p.id));
        if (fresh.length || extra.some(p => !done.includes(p.id))) {
          const out = fresh.length ? v.concat(fresh) : v;
          if (fresh.length) await env.KV.put('products', JSON.stringify(out));
          await env.KV.put('extras_done', JSON.stringify(extra.map(p => p.id)));
          return out;
        }
      } catch (e) {}
      /* Retouches ponctuelles venues du dépôt : appliquées une seule fois (ensuite modifiables dans la gestion) */
      try {
        const doneP = (await env.KV.get('patches_done', 'json')) || [];
        const rp = await env.ASSETS.fetch(new Request(new URL('/produits-patches.json', request.url)));
        const patches = rp.ok ? await rp.json() : [];
        const todo = patches.filter(x => !doneP.includes(x.key));
        if (todo.length) {
          todo.forEach(x => { const p = v.find(q => q.id === x.id); if (p) Object.assign(p, x.set); });
          await env.KV.put('products', JSON.stringify(v));
          await env.KV.put('patches_done', JSON.stringify(doneP.concat(todo.map(x => x.key))));
        }
      } catch (e) {}
      return v;
    }
  }
  const r = await env.ASSETS.fetch(new Request(new URL('/produits.json', request.url)));
  const list = await r.json();
  return list.map(p => { const q = { ...p }; delete q.wixId; return q; });
}
async function saveProducts(env, list) {
  need(env, 'KV');
  await env.KV.put('products', JSON.stringify(list));
}
async function getSettings(env) {
  const v = env.KV ? await env.KV.get('settings', 'json') : null;
  return v ? { shipping: { ...DEFAULT_SETTINGS.shipping, ...(v.shipping || {}) }, freeFrom: v.freeFrom == null ? null : v.freeFrom } : DEFAULT_SETTINGS;
}
function maxQty(p) { return typeof p.stock === 'number' ? p.stock : (p.category === 'originaux' ? 1 : 10); }

/* Calcule le panier côté serveur : prix et stock viennent de la base, jamais du navigateur */
async function priceCart(env, request, items, zone) {
  if (!Array.isArray(items) || !items.length) throw new Error('Votre panier est vide.');
  if (!ZONES[zone]) throw new Error('Pays de livraison inconnu.');
  const products = await getProducts(env, request);
  const lines = [];
  for (const it of items.slice(0, 50)) {
    const p = products.find(x => x.id === it.id);
    const qty = Math.floor(Number(it.qty));
    if (!p || !p.visible) throw new Error('Une œuvre de votre panier n’existe plus. Retirez-la puis réessayez.');
    if (!p.available || maxQty(p) < 1) throw new Error('« ' + p.name + ' » n’est plus disponible.');
    if (!(qty >= 1) || qty > maxQty(p)) throw new Error('Quantité indisponible pour « ' + p.name + ' ».');
    const opts = p.options && p.options[0];
    let option = String(it.option || '');
    if (opts && opts.choices && opts.choices.length) {
      if (!opts.choices.includes(option)) throw new Error('Choisissez une option pour « ' + p.name + ' ».');
    } else option = '';
    lines.push({ id: p.id, name: p.name, option, qty, unit: cents(p.price) });
  }
  const settings = await getSettings(env);
  const subtotal = lines.reduce((s, l) => s + l.unit * l.qty, 0);
  /* Supplément selon l'œuvre la plus chère du panier : jusqu'à 70 € rien, de 70 à 300 € +5 €, au-delà +15 € */
  const top = Math.max(...lines.map(l => l.unit));
  const extra = top > cents(300) ? cents(15) : top > cents(70) ? cents(5) : 0;
  let shipping = cents(settings.shipping[zone] || 0) + extra;
  if (zone === 'PICKUP' || (settings.freeFrom != null && subtotal >= cents(settings.freeFrom))) shipping = 0;
  return { lines, subtotal, shipping, total: subtotal + shipping, zone };
}

/* ---------------- Routes /api ---------------- */
async function api(request, env, url, ctx) {
  const p = url.pathname, m = request.method;
  if (p === '/api/products' && m === 'GET') {
    const [list, s] = await Promise.all([getProducts(env, request), getSettings(env)]);
    return json({ products: list.filter(x => x.visible), shipping: s.shipping, freeFrom: s.freeFrom });
  }
  if (p === '/api/checkout' && m === 'POST') return checkout(request, env, url);
  if (p === '/api/stripe-return' && m === 'GET') return stripeReturn(request, env, url);
  if (p === '/api/paypal-return' && m === 'GET') return paypalReturn(request, env, url);
  if (p === '/api/stripe-webhook' && m === 'POST') return stripeWebhook(request, env);
  if (p === '/api/admin' && m === 'POST') return admin(request, env, url, ctx);
  if (p === '/api/form' && m === 'POST') return form(request, env, url);
  if (p === '/api/health' && m === 'GET') {
    const keys = ['KV', 'ADMIN_PASSWORD', 'STRIPE_SECRET_KEY', 'PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET', 'BREVO_API_KEY', 'CONTACT_EMAIL', 'BREVO_SENDER', 'BREVO_LIST_ID'];
    const out = {}; keys.forEach(k => { out[k] = !!env[k]; });
    out.PAYPAL_ENV = env.PAYPAL_ENV === 'sandbox' ? 'sandbox' : 'live';
    return json(out);
  }
  return json({ error: 'Introuvable' }, 404);
}

/* ---------------- Paiement ---------------- */
async function checkout(request, env, url) {
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: 'Requête invalide' }, 400); }
  let cart;
  try { cart = await priceCart(env, request, body.items, body.zone); }
  catch (e) { return json({ error: e.message }, 400); }
  need(env, 'KV');
  cart.lang = ['es', 'en'].includes(body.lang) ? body.lang : 'fr';
  const ref = newRef();
  const origin = url.origin;
  const pending = { ref, ...cart, lang: ['es', 'en'].includes(body.lang) ? body.lang : 'fr', created: new Date().toISOString() };
  if (body.provider === 'paypal') {
    const order = await paypalCreate(env, cart, ref, origin);
    pending.provider = 'paypal'; pending.paypalId = order.id;
    await env.KV.put('pending:' + ref, JSON.stringify(pending), { expirationTtl: 3 * 86400 });
    const link = (order.links || []).find(l => l.rel === 'payer-action' || l.rel === 'approve');
    if (!link) throw new Error('PayPal n’a pas renvoyé de lien de paiement.');
    return json({ url: link.href, ref });
  }
  const session = await stripeCreate(env, cart, ref, origin);
  pending.provider = 'stripe'; pending.stripeId = session.id;
  await env.KV.put('pending:' + ref, JSON.stringify(pending), { expirationTtl: 3 * 86400 });
  return json({ url: session.url, ref });
}

function form_encode(obj, prefix, out = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? prefix + '[' + k + ']' : k;
    if (typeof v === 'object') form_encode(v, key, out);
    else out.push(encodeURIComponent(key) + '=' + encodeURIComponent(v));
  }
  return out.join('&');
}
async function stripe(env, path, method = 'GET', params) {
  need(env, 'STRIPE_SECRET_KEY');
  const r = await fetch('https://api.stripe.com/v1/' + path, {
    method,
    headers: { authorization: 'Bearer ' + env.STRIPE_SECRET_KEY, 'content-type': 'application/x-www-form-urlencoded' },
    body: params ? form_encode(params) : undefined
  });
  const d = await r.json();
  if (!r.ok) throw new Error('Stripe : ' + ((d.error && d.error.message) || r.status));
  return d;
}
async function stripeCreate(env, cart, ref, origin) {
  const line_items = {};
  cart.lines.forEach((l, i) => {
    line_items[i] = {
      quantity: l.qty,
      price_data: { currency: 'eur', unit_amount: l.unit, product_data: { name: l.option ? l.name + ' – ' + l.option : l.name } }
    };
  });
  const countries = {}; ZONES[cart.zone].forEach((c, i) => { countries[i] = c; });
  return stripe(env, 'checkout/sessions', 'POST', {
    mode: 'payment',
    locale: (cart.lang || 'fr'),
    line_items,
    ...(cart.zone === 'PICKUP' ? {} : {
      shipping_address_collection: { allowed_countries: countries },
      shipping_options: { 0: { shipping_rate_data: { type: 'fixed_amount', display_name: (cart.lang === 'es' ? 'Envío ' : cart.lang === 'en' ? 'Delivery ' : 'Livraison ') + ZONE_LABEL[cart.zone], fixed_amount: { amount: cart.shipping, currency: 'eur' } } } }
    }),
    ...(cart.zone === 'PICKUP' ? { custom_fields: { 0: { key: 'nom', label: { type: 'custom', custom: cart.lang === 'es' ? 'Nombre y apellido' : cart.lang === 'en' ? 'First and last name' : 'Nom et prénom' }, type: 'text', text: { minimum_length: 2, maximum_length: 100 } } } } : {}),
    phone_number_collection: { enabled: 'true' },
    allow_promotion_codes: 'true',
    client_reference_id: ref,
    metadata: { ref },
    payment_intent_data: { metadata: { ref }, description: 'Commande ' + ref + ' – Ninin' },
    success_url: origin + '/api/stripe-return?ref=' + ref + '&session_id={CHECKOUT_SESSION_ID}',
    cancel_url: origin + '/panier.html'
  });
}
async function stripeReturn(request, env, url) {
  const ref = url.searchParams.get('ref') || '';
  const sid = url.searchParams.get('session_id') || '';
  if (!/^[\w-]+$/.test(ref) || !/^cs_[\w]+$/.test(sid)) return redirect('/panier.html');
  const s = await stripe(env, 'checkout/sessions/' + encodeURIComponent(sid));
  if (s.client_reference_id !== ref) return redirect('/panier.html');
  if (s.payment_status === 'paid') await recordStripe(env, s);
  return redirect('/commande-ok.html?ref=' + encodeURIComponent(ref));
}
async function recordStripe(env, s) {
  const ref = s.client_reference_id || (s.metadata && s.metadata.ref);
  const cd = s.customer_details || {};
  const sh = (s.collected_information && s.collected_information.shipping_details) || s.shipping_details || {};
  const a = sh.address || cd.address || {};
  const cf = (s.custom_fields || []).find(f => f.key === 'nom');
  const customName = cf && cf.text && cf.text.value || '';
  await recordOrder(env, ref, {
    provider: 'stripe', payment: s.payment_intent,
    client: { name: sh.name || cd.name || customName || '', email: cd.email || '', phone: cd.phone || '' },
    address: { line1: a.line1, line2: a.line2, postal_code: a.postal_code, city: a.city, state: a.state, country: a.country },
    paid: s.amount_total
  });
}
async function stripeWebhook(request, env) {
  if (!env.STRIPE_WEBHOOK_SECRET) return json({ error: 'Webhook non configuré' }, 400);
  const raw = await request.text();
  const sig = request.headers.get('stripe-signature') || '';
  const parts = Object.fromEntries(sig.split(',').map(x => x.split('=')).filter(x => x.length === 2).map(([k, v]) => [k.trim(), v]));
  const v1s = sig.split(',').filter(x => x.trim().startsWith('v1=')).map(x => x.trim().slice(3));
  if (!parts.t || !v1s.length) return json({ error: 'Signature absente' }, 400);
  if (Math.abs(Date.now() / 1000 - Number(parts.t)) > 600) return json({ error: 'Signature expirée' }, 400);
  const expected = await hmacHex(env.STRIPE_WEBHOOK_SECRET, parts.t + '.' + raw);
  if (!v1s.some(v => timingSafeEqual(v, expected))) return json({ error: 'Signature invalide' }, 400);
  const ev = JSON.parse(raw);
  if (ev.type === 'checkout.session.completed' || ev.type === 'checkout.session.async_payment_succeeded') {
    const s = ev.data.object;
    if (s.payment_status === 'paid') await recordStripe(env, s);
  }
  return json({ received: true });
}

function paypalBase(env) { return env.PAYPAL_ENV === 'sandbox' ? 'https://api-m.sandbox.paypal.com' : 'https://api-m.paypal.com'; }
async function paypal(env, path, method = 'GET', body) {
  need(env, 'PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET');
  const t = await fetch(paypalBase(env) + '/v1/oauth2/token', {
    method: 'POST',
    headers: { authorization: 'Basic ' + btoa(env.PAYPAL_CLIENT_ID + ':' + env.PAYPAL_CLIENT_SECRET), 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials'
  });
  const tok = await t.json();
  if (!t.ok) throw new Error('PayPal : identifiants refusés (' + (tok.error_description || t.status) + ')');
  const r = await fetch(paypalBase(env) + path, {
    method,
    headers: { authorization: 'Bearer ' + tok.access_token, 'content-type': 'application/json', prefer: 'return=representation' },
    body: body ? JSON.stringify(body) : undefined
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const issue = d.details && d.details[0] && (d.details[0].issue || d.details[0].description);
    const e = new Error('PayPal : ' + (issue || d.message || r.status)); e.issue = issue; throw e;
  }
  return d;
}
async function paypalCreate(env, cart, ref, origin) {
  return paypal(env, '/v2/checkout/orders', 'POST', {
    intent: 'CAPTURE',
    purchase_units: [{
      reference_id: ref, custom_id: ref, invoice_id: ref, description: 'Œuvres Ninin',
      amount: {
        currency_code: 'EUR', value: money(cart.total),
        breakdown: { item_total: { currency_code: 'EUR', value: money(cart.subtotal) }, shipping: { currency_code: 'EUR', value: money(cart.shipping) } }
      },
      items: cart.lines.map(l => ({
        name: (l.option ? l.name + ' – ' + l.option : l.name).slice(0, 127),
        quantity: String(l.qty), category: 'PHYSICAL_GOODS',
        unit_amount: { currency_code: 'EUR', value: money(l.unit) }
      }))
    }],
    payment_source: {
      paypal: {
        experience_context: {
          brand_name: 'Ninin', locale: cart.lang === 'es' ? 'es-ES' : cart.lang === 'en' ? 'en-US' : 'fr-FR', shipping_preference: cart.zone === 'PICKUP' ? 'NO_SHIPPING' : 'GET_FROM_FILE', user_action: 'PAY_NOW',
          return_url: origin + '/api/paypal-return?ref=' + ref, cancel_url: origin + '/panier.html'
        }
      }
    }
  });
}
async function paypalReturn(request, env, url) {
  const ref = url.searchParams.get('ref') || '';
  const token = url.searchParams.get('token') || '';
  if (!/^[\w-]+$/.test(ref) || !/^[\w-]+$/.test(token)) return redirect('/panier.html');
  if (await env.KV.get('order:' + ref)) return redirect('/commande-ok.html?ref=' + ref);
  const pending = await env.KV.get('pending:' + ref, 'json');
  if (!pending || pending.paypalId !== token) return redirect('/panier.html');
  let o;
  try { o = await paypal(env, '/v2/checkout/orders/' + token + '/capture', 'POST', {}); }
  catch (e) {
    if (e.issue === 'ORDER_ALREADY_CAPTURED') o = await paypal(env, '/v2/checkout/orders/' + token);
    else if (e.issue === 'INSTRUMENT_DECLINED') return redirect(paypalBase(env).replace('api-m.', 'www.') + '/checkoutnow?token=' + token);
    else return errorPage('Le paiement PayPal n’a pas abouti. Aucun montant n’a été prélevé. (' + e.message + ')');
  }
  if (o.status !== 'COMPLETED') return errorPage('Le paiement PayPal n’est pas terminé (statut : ' + o.status + ').');
  const pu = (o.purchase_units || [])[0] || {};
  const sh = pu.shipping || {};
  const a = sh.address || {};
  const payer = o.payer || {};
  const cap = pu.payments && pu.payments.captures && pu.payments.captures[0];
  await recordOrder(env, ref, {
    provider: 'paypal', payment: cap && cap.id,
    client: { name: (sh.name && sh.name.full_name) || [payer.name && payer.name.given_name, payer.name && payer.name.surname].filter(Boolean).join(' '), email: payer.email_address || '', phone: (payer.phone && payer.phone.phone_number && payer.phone.phone_number.national_number) || '' },
    address: { line1: a.address_line_1, line2: a.address_line_2, postal_code: a.postal_code, city: a.admin_area_2, state: a.admin_area_1, country: a.country_code },
    paid: cap ? cents(cap.amount.value) : null
  });
  return redirect('/commande-ok.html?ref=' + encodeURIComponent(ref));
}

/* Enregistre la commande une seule fois, met le stock à jour et prévient l'artiste */
async function recordOrder(env, ref, info) {
  if (!ref || await env.KV.get('order:' + ref)) return;
  const pending = await env.KV.get('pending:' + ref, 'json');
  if (!pending) return;
  const order = {
    ref, provider: info.provider, payment: info.payment || null, status: 'payée', created: new Date().toISOString(),
    client: info.client, address: info.address, zone: pending.zone, lang: pending.lang || 'fr',
    lines: pending.lines, subtotal: pending.subtotal, shipping: pending.shipping, total: pending.total
  };
  if (pending.zone === 'PICKUP') order.note = 'RETRAIT À L’ATELIER (Montrouge) : pas de livraison, à convenir avec le client.';
  else if (info.address && info.address.country && !ZONES[pending.zone].includes(info.address.country)) {
    order.note = 'Attention : adresse hors de la zone de livraison payée (' + ZONE_LABEL[pending.zone] + ').';
  }
  if (info.paid != null && info.paid !== pending.total) order.note = (order.note ? order.note + ' ' : '') + 'Montant payé : ' + money(info.paid) + ' €.';
  await env.KV.put('order:' + ref, JSON.stringify(order));
  // Stock
  const products = await getProducts(env, env.__request);
  for (const l of order.lines) {
    const p = products.find(x => x.id === l.id);
    if (p && typeof p.stock === 'number') { p.stock = Math.max(0, p.stock - l.qty); p.available = p.stock > 0; }
  }
  await saveProducts(env, products);
  await env.KV.delete('pending:' + ref);
  try { await notifyOrder(env, order); } catch (e) { /* l'e-mail est un plus, la commande est enregistrée */ }
  try { await confirmCustomer(env, order, products); } catch (e) { /* idem */ }
}
const MAILS = {
  fr: { conf: 'Commande confirmée', num: 'Numéro de commande : ', thanks: 'Merci pour votre achat ! Votre paiement a bien été reçu. ',
    prepPick: 'Je prépare votre commande avec soin et vous écris dès qu’elle est prête, à l’atelier.', prepShip: 'Je prépare votre envoi avec soin et vous écris dès qu’il part.',
    pick: 'Retrait à l’atelier', ship: 'Livraison', free: 'offert', total: 'Total : ', q: 'Pour toute question, répondez simplement à ce message.',
    subj: 'Votre commande ', ready: 'Votre commande est prête', gone: 'Votre commande est partie',
    readyBody: 'Pour prendre rendez-vous à l’atelier, répondez à ce mail avec vos disponibilités : les jours et les heures qui vous conviennent pour le retrait.',
    track: 'Numéro de suivi : ', more: 'Nous restons à disposition pour tout renseignement complémentaire : répondez simplement à ce mail.' },
  es: { conf: 'Pedido confirmado', num: 'Número de pedido: ', thanks: '¡Gracias por su compra! Su pago se ha recibido correctamente. ',
    prepPick: 'Preparo su pedido con esmero y le escribo en cuanto esté listo, en el taller.', prepShip: 'Preparo su envío con esmero y le escribo en cuanto salga.',
    pick: 'Retiro en el taller', ship: 'Envío', free: 'gratis', total: 'Total: ', q: 'Para cualquier pregunta, responda simplemente a este mensaje.',
    subj: 'Su pedido ', ready: 'Su pedido está listo', gone: 'Su pedido ha salido',
    readyBody: 'Para concertar una cita en el taller, responda a este correo con su disponibilidad: los días y las horas que le convengan para el retiro.',
    track: 'Número de seguimiento: ', more: 'Quedamos a su disposición para cualquier información adicional: responda simplemente a este correo.' },
  en: { conf: 'Order confirmed', num: 'Order number: ', thanks: 'Thank you for your purchase! Your payment has been received. ',
    prepPick: 'I am preparing your order with care and will write to you as soon as it is ready, at the studio.', prepShip: 'I am preparing your shipment with care and will write to you as soon as it leaves.',
    pick: 'Pick-up at the studio', ship: 'Delivery', free: 'free', total: 'Total: ', q: 'If you have any questions, simply reply to this message.',
    subj: 'Your order ', ready: 'Your order is ready', gone: 'Your order has shipped',
    readyBody: 'To arrange a time at the studio, reply to this email with your availability: the days and hours that suit you for pick-up.',
    track: 'Tracking number: ', more: 'We remain at your disposal for any further information: simply reply to this email.' }
};
function orderRows(o, products, origin, e) {
  return o.lines.map(l => {
    const p = products.find(x => x.id === l.id);
    let u = p && p.images && p.images[0] || '';
    if (u.startsWith('/')) u = origin + u;
    return '<tr><td style="padding:8px 12px 8px 0;vertical-align:top">' +
      (u ? '<img src="' + esc(u) + '" alt="" width="96" style="display:block;width:96px;height:auto;border:0">' : '') + '</td>' +
      '<td style="padding:8px 0;vertical-align:top"><strong>' + esc(l.name) + '</strong>' + (l.option ? '<br>' + esc(l.option) : '') +
      '<br>' + (l.qty > 1 ? l.qty + ' × ' : '') + e(l.unit * l.qty) + '</td></tr>';
  }).join('');
}
/* E-mail de confirmation envoyé à l'acheteur (copie cachée à l'artiste) */
async function confirmCustomer(env, o, products) {
  if (!env.BREVO_API_KEY || !env.CONTACT_EMAIL || !env.BREVO_SENDER) return;
  const to = o.client && o.client.email;
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return;
  const origin = env.__request ? new URL(env.__request.url).origin : 'https://nininart-site.pages.dev';
  const e = x => (x / 100).toFixed(2).replace('.', ',') + ' €';
  const pickup = o.zone === 'PICKUP';
  const m = MAILS[o.lang] || MAILS.fr;
  const rows = orderRows(o, products, origin, e);
  const html = '<div style="font-family:Arial,Helvetica,sans-serif;color:#1c1c1c;max-width:560px">' +
    '<h2 style="font-weight:600">' + m.conf + '</h2>' +
    '<p>' + m.num + '<strong>' + esc(o.ref) + '</strong></p>' +
    '<p>' + m.thanks +
    (pickup ? m.prepPick : m.prepShip) + '</p>' +
    '<table role="presentation" style="border-collapse:collapse;width:100%">' + rows + '</table>' +
    '<p style="border-top:1px solid #ddd;padding-top:10px">' + (pickup ? m.pick : m.ship) + ' : ' + (o.shipping ? e(o.shipping) : m.free) +
    '<br><strong>' + m.total + e(o.total) + '</strong></p>' +
    '<p>' + m.q + '</p><p>NININ<br><a href="https://nininart.com">nininart.com</a></p></div>';
  await brevoMail(env, { to, subject: m.subj + o.ref + ' – NININ', html, replyTo: { email: env.CONTACT_EMAIL, name: 'NININ' }, bcc: env.CONTACT_EMAIL });
}
/* E-mail « commande partie » (envoi) ou « commande prête » (retrait atelier) */
async function statusMail(env, request, o) {
  if (!env.BREVO_API_KEY || !env.CONTACT_EMAIL || !env.BREVO_SENDER) return false;
  const to = o.client && o.client.email;
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return false;
  const products = await getProducts(env, request);
  const origin = new URL(request.url).origin;
  const e = x => (x / 100).toFixed(2).replace('.', ',') + ' €';
  const pickup = o.zone === 'PICKUP';
  const m = MAILS[o.lang] || MAILS.fr;
  const rows = orderRows(o, products, origin, e);
  const body = pickup
    ? '<p>' + m.ready + '.</p><p>' + m.readyBody + '</p>'
    : '<p>' + m.gone + '.</p>' + (o.tracking ? '<p>' + m.track + '<strong>' + esc(o.tracking) + '</strong></p>' : '') +
      '<p>' + m.more + '</p>';
  const html = '<div style="font-family:Arial,Helvetica,sans-serif;color:#1c1c1c;max-width:560px">' +
    '<h2 style="font-weight:600">' + (pickup ? m.ready : m.gone) + '</h2>' +
    '<p>' + m.num + '<strong>' + esc(o.ref) + '</strong></p>' + body +
    '<table role="presentation" style="border-collapse:collapse;width:100%">' + rows + '</table>' +
    '<p>NININ<br><a href="https://nininart.com">nininart.com</a></p></div>';
  await brevoMail(env, { to, subject: (pickup ? m.ready : m.gone) + ' – ' + o.ref, html, replyTo: { email: env.CONTACT_EMAIL, name: 'NININ' }, bcc: env.CONTACT_EMAIL });
  return true;
}

async function notifyOrder(env, o) {
  if (!env.BREVO_API_KEY || !env.CONTACT_EMAIL || !env.BREVO_SENDER) return;
  const e = x => (x / 100).toFixed(2).replace('.', ',') + ' €';
  const a = o.address || {};
  const html = '<h2>Nouvelle commande ' + esc(o.ref) + '</h2>' +
    '<p>Paiement : ' + (o.provider === 'paypal' ? 'PayPal' : 'Carte (Stripe)') + '</p>' +
    '<p><strong>' + esc(o.client.name) + '</strong><br>' + esc(o.client.email) + '<br>' + esc(o.client.phone) + '</p>' +
    (o.zone === 'PICKUP' ? '<p><strong>Retrait à l’atelier (Montrouge)</strong></p>' : '<p>' + [a.line1, a.line2, [a.postal_code, a.city].filter(Boolean).join(' '), a.state, a.country].filter(Boolean).map(esc).join('<br>') + '</p>') +
    '<ul>' + o.lines.map(l => '<li>' + esc(l.name) + (l.option ? ' – ' + esc(l.option) : '') + ' × ' + l.qty + ' : ' + e(l.unit * l.qty) + '</li>').join('') + '</ul>' +
    '<p>' + (o.zone === 'PICKUP' ? 'Retrait à l’atelier' : 'Livraison') + ' : ' + e(o.shipping) + '<br><strong>Total : ' + e(o.total) + '</strong></p>' +
    (o.note ? '<p style="color:#b00">' + esc(o.note) + '</p>' : '') +
    '<p>Détails et suivi : page « Gestion » du site, onglet Commandes.</p>';
  await brevoMail(env, { to: env.CONTACT_EMAIL, subject: 'Nouvelle commande ' + o.ref + ' – ' + e(o.total), html });
}

/* ---------------- Formulaires (Brevo) ---------------- */
async function brevo(env, path, body) {
  need(env, 'BREVO_API_KEY');
  const r = await fetch('https://api.brevo.com/v3/' + path, {
    method: 'POST', headers: { 'api-key': env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body)
  });
  if (!r.ok) {
    const d = await r.json().catch(() => ({}));
    if (d.code === 'duplicate_parameter') return d;
    throw new Error('Brevo : ' + (d.message || r.status));
  }
  return r.status === 204 ? {} : r.json().catch(() => ({}));
}
async function brevoMail(env, { to, subject, html, replyTo, bcc }) {
  need(env, 'BREVO_SENDER', 'CONTACT_EMAIL');
  return brevo(env, 'smtp/email', {
    sender: { name: 'NININ', email: env.BREVO_SENDER },
    to: [{ email: to }], subject, htmlContent: html,
    ...(replyTo ? { replyTo } : {}),
    ...(bcc ? { bcc: [{ email: bcc }] } : {})
  });
}
async function form(request, env, url) {
  const f = await request.formData();
  const kind = String(f.get('form-name') || '');
  if (f.get('bot-field')) return redirect('/merci.html');
  const nom = String(f.get('nom') || '').trim().slice(0, 100);
  const prenom = String(f.get('prenom') || '').trim().slice(0, 100);
  const email = String(f.get('email') || '').trim().slice(0, 200);
  const message = String(f.get('message') || '').trim().slice(0, 5000);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return errorPage('Adresse e-mail invalide.');
  try {
    if (kind === 'newsletter') {
      if (env.BREVO_LIST_ID) {
        await brevo(env, 'contacts', { email, updateEnabled: true, listIds: [Number(env.BREVO_LIST_ID)], attributes: { NOM: nom, PRENOM: prenom } });
      }
      if (env.SHEET_WEBAPP_URL) {
        try {
          await fetch(env.SHEET_WEBAPP_URL, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, prenom, nom }) });
        } catch (e) { /* l'inscription ne doit pas échouer à cause du tableau */ }
      }
      await brevoMail(env, {
        to: env.CONTACT_EMAIL, subject: 'Nouvelle inscription à la newsletter : ' + prenom + ' ' + nom,
        html: '<p><strong>' + esc(prenom + ' ' + nom) + '</strong> &lt;' + esc(email) + '&gt; s’est inscrit(e) à la newsletter.</p>' + (message ? '<p>' + esc(message).replace(/\n/g, '<br>') + '</p>' : ''),
        replyTo: { email, name: (prenom + ' ' + nom).trim() || email }
      });
    } else if (kind === 'contact') {
      if (!message) return errorPage('Le message est vide.');
      await brevoMail(env, {
        to: env.CONTACT_EMAIL, subject: 'Message du site : ' + prenom + ' ' + nom,
        html: '<p><strong>' + esc(prenom + ' ' + nom) + '</strong> &lt;' + esc(email) + '&gt; vous écrit :</p><p>' + esc(message).replace(/\n/g, '<br>') + '</p><p>Répondez simplement à cet e-mail.</p>',
        replyTo: { email, name: (prenom + ' ' + nom).trim() || email }
      });
    } else return errorPage('Formulaire inconnu.');
  } catch (e) {
    return errorPage('Le message n’a pas pu être envoyé. Réessayez plus tard ou écrivez sur Instagram (@ninin_art).');
  }
  return redirect('/merci.html');
}
function errorPage(msg) {
  const html = '<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Oups – Ninin</title><link rel="stylesheet" href="/style.css"></head>' +
    '<body class="inner"><main class="contact"><p class="meta">Oups</p><h1>Un problème est survenu</h1><p>' + esc(msg) + '</p><p><a href="javascript:history.back()">← Revenir en arrière</a></p></main></body></html>';
  return new Response(html, { status: 400, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

/* ---------------- Gestion ---------------- */
function b64url(buf) { return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
async function hmacRaw(secret, msg) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, new TextEncoder().encode(msg));
}
async function hmacHex(secret, msg) { return [...new Uint8Array(await hmacRaw(secret, msg))].map(x => x.toString(16).padStart(2, '0')).join(''); }
function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0;
}
async function makeToken(env) {
  const exp = String(Math.floor(Date.now() / 1000) + ADMIN_TTL);
  return exp + '.' + b64url(await hmacRaw('ninin-admin:' + env.ADMIN_PASSWORD, exp));
}
async function checkToken(env, tok) {
  const [exp, sig] = String(tok || '').split('.');
  if (!exp || !sig || Number(exp) < Date.now() / 1000) return false;
  return timingSafeEqual(sig, b64url(await hmacRaw('ninin-admin:' + env.ADMIN_PASSWORD, exp)));
}
function slugify(t) {
  return String(t).replace(/œ/gi, 'oe').replace(/æ/gi, 'ae').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'oeuvre';
}
async function admin(request, env, url, ctx) {
  if (!env.ADMIN_PASSWORD) return json({ error: 'Le mot de passe de gestion n’est pas encore réglé dans Cloudflare (ADMIN_PASSWORD).' }, 500);
  let d;
  try { d = await request.json(); } catch (e) { return json({ error: 'Requête invalide' }, 400); }
  if (d.action === 'login') {
    const ip = request.headers.get('cf-connecting-ip') || 'x';
    const tries = env.KV ? Number(await env.KV.get('login:' + ip) || 0) : 0;
    if (tries >= 10) return json({ error: 'Trop d’essais. Réessayez dans 15 minutes.' }, 429);
    const ok = timingSafeEqual(await hmacHex('cmp', String(d.password || '')), await hmacHex('cmp', env.ADMIN_PASSWORD));
    if (!ok) {
      if (env.KV) await env.KV.put('login:' + ip, String(tries + 1), { expirationTtl: 900 });
      return json({ error: 'Mot de passe incorrect' }, 401);
    }
    return json({ token: await makeToken(env) });
  }
  const auth = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!await checkToken(env, auth)) return json({ error: 'Session expirée, reconnectez-vous.' }, 401);
  need(env, 'KV');
  switch (d.action) {
    case 'list': {
      const [products, settings] = await Promise.all([getProducts(env, request), getSettings(env)]);
      products.sort((a, b) => String(b.created || '').localeCompare(String(a.created || '')));
      return json({ products, settings });
    }
    case 'save': {
      const p = d.product || {};
      p.name = String(p.name || '').trim();
      if (!p.name) return json({ error: 'Le titre est obligatoire' }, 400);
      p.price = Math.round(Number(p.price) * 100) / 100;
      if (!(p.price > 0)) return json({ error: 'Le prix doit être supérieur à 0' }, 400);
      const list = await getProducts(env, request);
      const clean = {
        id: p.id, name: p.name, price: p.price, category: p.category === 'editions' ? 'editions' : 'originaux',
        description: String(p.description || ''), stock: p.stock == null ? null : Math.max(0, parseInt(p.stock, 10) || 0),
        visible: !!p.visible, images: (p.images || []).map(String).slice(0, 20),
        options: Array.isArray(p.options) ? p.options.slice(0, 1) : [], created: p.created
      };
      clean.available = clean.stock == null ? true : clean.stock > 0;
      const i = list.findIndex(x => x.id === clean.id);
      if (i < 0) {
        let id = slugify(clean.name);
        while (list.some(x => x.id === id)) id += '-2';
        clean.id = id; clean.created = new Date().toISOString().slice(0, 10);
        list.push(clean);
      } else {
        clean.created = list[i].created || clean.created;
        list[i] = clean;
      }
      await saveProducts(env, list);
      return json({ product: clean });
    }
    case 'delete': {
      const list = await getProducts(env, request);
      await saveProducts(env, list.filter(x => x.id !== d.id));
      return json({ ok: true });
    }
    case 'upload': {
      const m = String(d.data || '').match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
      if (!m) return json({ error: 'Format de photo non accepté (JPEG, PNG ou WebP).' }, 400);
      const bin = Uint8Array.from(atob(m[2]), c => c.charCodeAt(0));
      if (bin.length > 20 * 1024 * 1024) return json({ error: 'Photo trop lourde (20 Mo maximum).' }, 400);
      const id = 'uploads/' + Date.now().toString(36) + '-' + b64url(crypto.getRandomValues(new Uint8Array(6))) + (m[1] === 'image/png' ? '.png' : m[1] === 'image/webp' ? '.webp' : '.jpg');
      await env.KV.put('media:' + id, bin, { metadata: { type: m[1] } });
      return json({ url: '/media/' + id });
    }
    case 'orders': {
      const out = []; let cursor;
      do {
        const r = await env.KV.list({ prefix: 'order:', cursor });
        const vals = await Promise.all(r.keys.map(k => env.KV.get(k.name, 'json')));
        out.push(...vals.filter(Boolean)); cursor = r.list_complete ? null : r.cursor;
      } while (cursor);
      out.sort((a, b) => String(b.created).localeCompare(String(a.created)));
      return json({ orders: out });
    }
    case 'order-status': {
      const o = await env.KV.get('order:' + d.ref, 'json');
      if (!o) return json({ error: 'Commande introuvable' }, 404);
      const before = o.status;
      if (['payée', 'expédiée', 'annulée'].includes(d.status)) o.status = d.status;
      o.tracking = String(d.tracking || '').slice(0, 200);
      await env.KV.put('order:' + d.ref, JSON.stringify(o));
      let mailed = false;
      if (o.status === 'expédiée' && before !== 'expédiée') {
        try { mailed = await statusMail(env, request, o); } catch (e) { mailed = false; }
      }
      return json({ order: o, mailed });
    }
    case 'settings': {
      const n = v => Math.max(0, Math.round(Number(v) * 100) / 100) || 0;
      const s = d.settings || {};
      const st = { shipping: { FR: n(s.shipping && s.shipping.FR), EU: n(s.shipping && s.shipping.EU), WORLD: n(s.shipping && s.shipping.WORLD) }, freeFrom: s.freeFrom === '' || s.freeFrom == null ? null : n(s.freeFrom) };
      await env.KV.put('settings', JSON.stringify(st));
      return json({ settings: st });
    }
    case 'wix-import': {
      // Copie les photos de la boutique hébergées chez Wix dans le stockage du site, par lots
      const list = await getProducts(env, request);
      const todo = [];
      list.forEach(p => (p.images || []).forEach(u => { if (/^https:\/\/static\.wixstatic\.com\/media\//.test(u)) todo.push(u); }));
      const uniq = [...new Set(todo)];
      const batch = uniq.slice(0, 20);
      const map = {};
      for (const u of batch) {
        const name = u.split('/media/')[1].replace(/[^\w.~-]/g, '_');
        const r = await fetch(u);
        if (!r.ok) { map[u] = null; continue; }
        await env.KV.put('media:shop/' + name, await r.arrayBuffer(), { metadata: { type: r.headers.get('content-type') || 'image/jpeg' } });
        map[u] = '/media/shop/' + name;
      }
      let failed = 0;
      list.forEach(p => { p.images = (p.images || []).map(u => map[u] || u); });
      Object.values(map).forEach(v => { if (!v) failed++; });
      await saveProducts(env, list);
      return json({ done: batch.length - failed, failed, remaining: uniq.length - batch.length });
    }
    case 'media-put': {
      // Ajout d'un fichier du site (photo ou vidéo) : { path, data(base64) }
      const path = String(d.path || '');
      if (!/^(img|video)\/[\w\/.-]+$/.test(path)) return json({ error: 'Chemin invalide' }, 400);
      const bin = Uint8Array.from(atob(String(d.data || '')), c => c.charCodeAt(0));
      await env.KV.put('media:' + path, bin, { metadata: { type: d.type || 'application/octet-stream' } });
      return json({ ok: true, size: bin.length });
    }
  }
  return json({ error: 'Action inconnue' }, 400);
}

/* ---------------- Photos stockées dans KV ---------------- */
async function serveMedia(request, env, key) {
  if (!env.KV) return new Response('Introuvable', { status: 404 });
  const cache = caches.default;
  const range = request.headers.get('range');
  if (!range) {
    const hit = await cache.match(request);
    if (hit) return hit;
  }
  const { value, metadata } = await env.KV.getWithMetadata('media:' + key, 'arrayBuffer');
  if (!value) return new Response('Introuvable', { status: 404 });
  const type = (metadata && metadata.type) || guessType(key);
  const headers = { 'content-type': type, 'cache-control': 'public, max-age=31536000, immutable', 'accept-ranges': 'bytes' };
  const total = value.byteLength;
  if (range) {
    const m = range.match(/bytes=(\d*)-(\d*)/);
    if (m) {
      let start = m[1] === '' ? Math.max(0, total - Number(m[2])) : Number(m[1]);
      let end = m[1] !== '' && m[2] !== '' ? Math.min(Number(m[2]), total - 1) : total - 1;
      if (start >= total || start > end) return new Response(null, { status: 416, headers: { 'content-range': 'bytes */' + total } });
      return new Response(value.slice(start, end + 1), { status: 206, headers: { ...headers, 'content-range': `bytes ${start}-${end}/${total}`, 'content-length': String(end - start + 1) } });
    }
  }
  const res = new Response(value, { headers: { ...headers, 'content-length': String(total) } });
  if (request.method === 'GET') { try { await cache.put(request, res.clone()); } catch (e) { } }
  return res;
}
function guessType(k) {
  const e = k.split('.').pop().toLowerCase();
  return { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4' }[e] || 'application/octet-stream';
}
