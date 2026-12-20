/* Interface de gestion de la boutique Ninin */
(function () {
  var API = '/api/admin';
  var CATS = { originaux: 'Œuvre unique', editions: 'Édition', sculptures: 'Œuvre unique' };
  var S = { token: null, demo: false, products: [], settings: null, orders: [], editing: null, photos: [] };
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function euro(n) { return n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', minimumFractionDigits: n % 1 ? 2 : 0 }); }
  function thumb(url, w) {
    var m = String(url).match(/^https:\/\/static\.wixstatic\.com\/media\/([^\/?#]+)$/);
    return m ? url + '/v1/fit/w_' + w + ',h_' + w + ',q_80,enc_auto/' + m[1] : url;
  }
  function store(k, v) {
    try { if (v === undefined) return sessionStorage.getItem(k); if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch (e) {}
    return null;
  }
  function state(p) {
    if (!p.visible) return 'masque';
    return p.available && p.stock !== 0 ? 'vente' : 'vendu';
  }
  var STATE_LABEL = { vente: 'En vente', vendu: 'Vendu', masque: 'Masqué' };

  /* ---------- Appels serveur (ou démo) ---------- */
  function api(action, data) {
    if (S.demo) return demoApi(action, data || {});
    if (S.cloud) return cloudApi(action, data || {});
    var body = Object.assign({ action: action }, data || {});
    return fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (S.token || '') },
      body: JSON.stringify(body)
    }).then(function (r) {
      var ct = r.headers.get('content-type') || '';
      if (ct.indexOf('json') < 0) { var e = new Error('offline'); e.offline = true; throw e; }
      return r.json().then(function (d) {
        if (r.status === 401 && action !== 'login') { logout(); throw new Error(d.error || 'Session expirée'); }
        if (!r.ok) throw new Error(d.error || 'Erreur');
        return d;
      });
    }, function () { var e = new Error('offline'); e.offline = true; throw e; });
  }

  /* ---------- Version en ligne (site publié sur Claude) : base de données + photos ---------- */
  var slugify = function (t) {
    return String(t).replace(/œ/gi, 'oe').replace(/æ/gi, 'ae').normalize('NFD').replace(/[̀-ͯ]/g, '')
      .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'oeuvre';
  };
  var DEFAULT_SHIP = { shipping: { FR: 10, EU: 20, WORLD: 35 }, freeFrom: null };
  function cloudErr(e) {
    var c = e && e.code;
    if (c === 'quota_exceeded') return new Error('L’espace de stockage est plein.');
    if (c === 'too_large') return new Error('Photo trop lourde (20 Mo maximum).');
    if (c === 'unsupported_type') return new Error('Format de photo non accepté (JPEG, PNG ou WebP).');
    if (c === 'rate_limited' || c === 'resource_exhausted') return new Error('Trop de modifications d’un coup, réessayez dans un instant.');
    if (c === 'invalid_argument' || c === 'not_granted') return new Error('Vous n’avez pas le droit de modifier les œuvres.');
    return new Error((e && e.message) || 'Erreur, réessayez.');
  }
  function cloudApi(action, d) {
    var db = S.cloud.db;
    var run = function () {
      switch (action) {
        case 'list':
          return Promise.all([db.collection('produits').limit(1000).get(), db.doc('reglages/livraison').get()]).then(function (r) {
            var products = r[0].docs.map(function (x) { return Object.assign({ id: x.id }, x.data()); });
            products.sort(function (a, b) { return String(b.created || '').localeCompare(String(a.created || '')); });
            var st = r[1].exists ? r[1].data() : DEFAULT_SHIP;
            return { products: products, settings: { shipping: Object.assign({}, DEFAULT_SHIP.shipping, st.shipping || {}), freeFrom: st.freeFrom == null ? null : st.freeFrom } };
          });
        case 'save': {
          var p = JSON.parse(JSON.stringify(d.product));
          p.name = String(p.name || '').trim();
          if (!p.name) return Promise.reject(new Error('Le titre est obligatoire'));
          if (!(p.price > 0)) return Promise.reject(new Error('Le prix doit être supérieur à 0'));
          p.price = Math.round(p.price * 100) / 100;
          if (!p.id) {
            var id = slugify(p.name);
            while (S.products.some(function (x) { return x.id === id; })) id += '-2';
            p.id = id; p.created = new Date().toISOString().slice(0, 10);
          }
          var body = Object.assign({}, p); delete body.id;
          return db.doc('produits/' + p.id).set(body).then(function () { return { product: p }; });
        }
        case 'delete':
          return db.doc('produits/' + d.id).delete().then(function () { return { ok: true }; });
        case 'upload':
          if (!S.cloud.assets) return Promise.reject(new Error('L’ajout de photos est réservé au propriétaire.'));
          return fetch(d.data).then(function (r) { return r.blob(); })
            .then(function (b) { return S.cloud.assets.upload(b, { type: 'image/jpeg' }); })
            .then(function (a) { return { url: '/_blob/' + a.id }; });
        case 'orders':
          return Promise.resolve({ orders: [], cloudNote: true });
        case 'order-status':
          return Promise.reject(new Error('Indisponible'));
        case 'settings': {
          var n = function (v) { return Math.max(0, Math.round(Number(v) * 100) / 100) || 0; };
          var s = d.settings;
          var st = { shipping: { FR: n(s.shipping.FR), EU: n(s.shipping.EU), WORLD: n(s.shipping.WORLD) }, freeFrom: s.freeFrom === '' || s.freeFrom == null ? null : n(s.freeFrom) };
          return db.doc('reglages/livraison').set(st).then(function () { return { settings: st }; });
        }
      }
      return Promise.reject(new Error('Action inconnue'));
    };
    return run().catch(function (e) { throw e instanceof Error && !e.code ? e : cloudErr(e); });
  }

  var demoOrders = [{
    ref: 'EXEMPLE', example: true, provider: 'stripe', status: 'payée', created: new Date().toISOString(),
    client: { name: 'Exemple de client', email: 'client@exemple.fr', phone: '+33 6 00 00 00 00' },
    address: { line1: '12 rue des Arts', postal_code: '75011', city: 'Paris', country: 'FR' },
    lines: [{ name: 'Offrandes Numériques', qty: 1, unit: 4500, option: '' }], subtotal: 4500, shipping: 1000, total: 5500
  }];
  function demoApi(action, d) {
    var ok = function (v) { return Promise.resolve(v); };
    switch (action) {
      case 'list': return fetch('produits.json').then(function (r) { return r.json(); }).then(function (list) {
        return { products: list, settings: { shipping: { FR: 10, EU: 20, WORLD: 35 }, freeFrom: null } };
      });
      case 'save': {
        var p = Object.assign({}, d.product);
        if (!p.name) return Promise.reject(new Error('Le titre est obligatoire'));
        if (!(p.price > 0)) return Promise.reject(new Error('Le prix doit être supérieur à 0'));
        if (!p.id) p.id = 'demo-' + Date.now(); return ok({ product: p });
      }
      case 'delete': return ok({ ok: true });
      case 'upload': return ok({ url: d.data });
      case 'orders': return ok({ orders: demoOrders });
      case 'order-status': { var o = demoOrders[0]; o.status = d.status; o.tracking = d.tracking; return ok({ order: o }); }
      case 'settings': return ok({ settings: d.settings });
    }
    return Promise.reject(new Error('Action inconnue'));
  }

  /* ---------- Connexion ---------- */
  $('#loginForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var err = $('.err', this); err.hidden = true;
    var btn = $('button[type=submit]', this); btn.disabled = true;
    api('login', { password: this.password.value }).then(function (d) {
      S.token = d.token; store('ninin_admin', d.token); start();
    }).catch(function (x) {
      if (x.offline) $('.demo-hint').hidden = false;
      else { err.textContent = x.message; err.hidden = false; }
    }).then(function () { btn.disabled = false; });
  });
  $('#demoBtn').addEventListener('click', function () { S.demo = true; start(); });
  $('#logout').addEventListener('click', logout);
  function logout() {
    if (S.cloud) { location.href = 'boutique.html'; return; }
    S.token = null; S.demo = false; store('ninin_admin', null);
    $('#app').hidden = true; $('#login').hidden = false; $('#demoBanner').hidden = true;
  }

  function start() {
    $('#login').hidden = true; $('#app').hidden = false;
    $('#demoBanner').hidden = !S.demo;
    $('#plist').innerHTML = '<p class="empty-o">Chargement…</p>';
    api('list').then(function (d) {
      S.products = d.products; S.settings = d.settings;
      renderProducts(); fillSettings();
    }).catch(function (x) { $('#plist').innerHTML = '<p class="empty-o">' + esc(x.message) + '</p>'; });
    loadOrders();
  }

  /* ---------- Onglets ---------- */
  $$('[data-tab]').forEach(function (t) {
    t.addEventListener('click', function () {
      $$('[data-tab]').forEach(function (x) { x.setAttribute('aria-selected', x === t); });
      $$('[data-panel]').forEach(function (p) { p.hidden = p.dataset.panel !== t.dataset.tab; });
    });
  });

  /* ---------- Liste des œuvres ---------- */
  ['#q', '#fCat', '#fState'].forEach(function (s) { $(s).addEventListener('input', renderProducts); });
  function renderProducts() {
    var q = $('#q').value.trim().toLowerCase(), c = $('#fCat').value, st = $('#fState').value;
    var list = S.products.filter(function (p) {
      return (!q || p.name.toLowerCase().indexOf(q) >= 0) && (!c || (p.category === 'editions' ? 'editions' : 'originaux') === c) && (!st || (st === 'astock' ? typeof p.stock !== 'number' : state(p) === st));
    });
    var n = { vente: 0, vendu: 0, masque: 0 };
    S.products.forEach(function (p) { n[state(p)]++; });
    var todo = S.products.filter(function (p) { return typeof p.stock !== 'number'; }).length;
    $('#stats').textContent = n.vente + ' en vente · ' + n.vendu + ' vendues · ' + n.masque + ' masquées' + (todo ? ' · ' + todo + ' stock à renseigner' : '');
    $('#plist').innerHTML = list.map(function (p) {
      var s = state(p);
      return '<button type="button" class="prow" data-id="' + esc(p.id) + '">' +
        '<span class="th">' + (p.images[0] ? '<img src="' + esc(thumb(p.images[0], 120)) + '" alt="" loading="lazy">' : '') + '</span>' +
        '<span><span class="nm">' + esc(p.name) + '</span>' + '<br><span class="ct' + (typeof p.stock === 'number' ? '' : ' warn') + '">' + (typeof p.stock === 'number' ? p.stock + (p.stock > 1 ? ' exemplaires' : ' exemplaire') : 'Stock à renseigner') + '</span>' + '</span>' +
        '<span class="ct">' + esc(CATS[p.category] || '') + '</span>' +
        '<span class="pr">' + euro(p.price) + '</span>' +
        '<span class="st"><span class="badge b-' + s + '">' + STATE_LABEL[s] + '</span></span></button>';
    }).join('') || '<p class="empty-o">Aucune œuvre ne correspond.</p>';
  }
  $('#plist').addEventListener('click', function (e) {
    var r = e.target.closest('.prow'); if (!r) return;
    openEditor(S.products.find(function (p) { return p.id === r.dataset.id; }));
  });
  $('#newBtn').addEventListener('click', function () { openEditor(null); });

  /* ---------- Fiche d'édition ---------- */
  var dlg = $('#editor'), f = $('#pform');
  function openEditor(p) {
    S.editing = p;
    $('#edTitle').textContent = p ? 'Modifier l’œuvre' : 'Nouvelle œuvre';
    f.name.value = p ? p.name : '';
    f.price.value = p ? p.price : '';
    f.category.value = p && p.category === 'editions' ? 'editions' : 'originaux';
    f.description.value = p ? p.description : '';
    f.stock.value = p && typeof p.stock === 'number' ? p.stock : '';
    f.visible.checked = p ? p.visible : true;
    var o = p && p.options && p.options[0];
    f.optName.value = o ? o.name.trim() : '';
    f.optChoices.value = o ? o.choices.join('\n') : '';
    $('.optbox').open = !!o;
    S.photos = p ? p.images.slice() : [];
    renderPhotos();
    $('#edErr').hidden = true;
    $('#delBtn').hidden = !p; $('#delConfirm').hidden = true;
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  }
  function closeEditor() { if (dlg.close) dlg.close(); else dlg.removeAttribute('open'); }
  $$('[data-close]').forEach(function (b) { b.addEventListener('click', closeEditor); });

  function renderPhotos() {
    $('#pgrid').innerHTML = S.photos.map(function (u, i) {
      return '<div class="ph"><img src="' + esc(thumb(u, 240)) + '" alt="Photo ' + (i + 1) + '">' +
        '<div class="acts"><button type="button" data-left="' + i + '" aria-label="Avancer">←</button>' +
        '<button type="button" data-rm="' + i + '" aria-label="Retirer la photo">×</button>' +
        '<button type="button" data-right="' + i + '" aria-label="Reculer">→</button></div></div>';
    }).join('');
  }
  $('#pgrid').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    var a = S.photos;
    if (b.dataset.rm != null) a.splice(+b.dataset.rm, 1);
    if (b.dataset.left != null) { var i = +b.dataset.left; if (i > 0) a.splice(i - 1, 0, a.splice(i, 1)[0]); }
    if (b.dataset.right != null) { var j = +b.dataset.right; if (j < a.length - 1) a.splice(j + 1, 0, a.splice(j, 1)[0]); }
    renderPhotos();
  });

  // Photos allégées dans le navigateur avant l'envoi (2000 px max)
  function shrink(file) {
    return new Promise(function (res, rej) {
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        var k = Math.min(1, 2000 / Math.max(img.width, img.height));
        var c = document.createElement('canvas');
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        g.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        res(c.toDataURL('image/jpeg', 0.86));
      };
      img.onerror = function () { rej(new Error('Image illisible : ' + file.name)); };
      img.src = url;
    });
  }
  $('#pfile').addEventListener('change', function () {
    var files = Array.prototype.slice.call(this.files); this.value = '';
    if (!files.length) return;
    $('#uploading').hidden = false; $('#saveBtn').disabled = true;
    files.reduce(function (pr, file) {
      return pr.then(function () { return shrink(file); })
        .then(function (data) { return api('upload', { data: data }); })
        .then(function (d) { S.photos.push(d.url); renderPhotos(); });
    }, Promise.resolve()).catch(function (x) { showErr(x.message); })
      .then(function () { $('#uploading').hidden = true; $('#saveBtn').disabled = false; });
  });

  function showErr(m) { var e = $('#edErr'); e.textContent = m; e.hidden = false; }

  f.addEventListener('submit', function (e) {
    e.preventDefault();
    var choices = f.optChoices.value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
    var prod = Object.assign({}, S.editing || {}, {
      name: f.name.value.trim(),
      price: parseFloat(f.price.value),
      category: f.category.value,
      description: f.description.value,
      stock: Math.max(0, parseInt(f.stock.value, 10) || 0),
      visible: f.visible.checked,
      images: S.photos.slice(),
      options: choices.length ? [{ name: f.optName.value.trim() || 'Option', choices: choices }] : []
    });
    prod.available = prod.stock > 0;
    $('#saveBtn').disabled = true;
    api('save', { product: prod }).then(function (d) {
      var i = S.products.findIndex(function (p) { return p.id === d.product.id; });
      if (i >= 0) S.products[i] = d.product; else S.products.unshift(d.product);
      renderProducts(); closeEditor();
    }).catch(function (x) { showErr(x.message); })
      .then(function () { $('#saveBtn').disabled = false; });
  });

  $('#delBtn').addEventListener('click', function () { this.hidden = true; $('#delConfirm').hidden = false; });
  $('#delConfirm').addEventListener('click', function () {
    var id = S.editing && S.editing.id; if (!id) return;
    api('delete', { id: id }).then(function () {
      S.products = S.products.filter(function (p) { return p.id !== id; });
      renderProducts(); closeEditor();
    }).catch(function (x) { showErr(x.message); });
  });

  /* ---------- Commandes ---------- */
  var ST = { 'payée': ['À expédier', 'b-paye'], 'expédiée': ['Expédiée', 'b-exp'], 'annulée': ['Annulée', 'b-ann'] };
  function loadOrders() {
    api('orders').then(function (d) { S.orders = d.orders; S.cloudNote = d.cloudNote; renderOrders(); })
      .catch(function (x) { $('#olist').innerHTML = '<p class="empty-o">' + esc(x.message) + '</p>'; });
  }
  $('#refreshOrd').addEventListener('click', loadOrders);
  $('#fOrd').addEventListener('input', renderOrders);
  function addr(a) {
    if (!a) return '';
    return [a.line1, a.line2, [a.postal_code, a.city].filter(Boolean).join(' '), a.state, a.country].filter(Boolean).map(esc).join('<br>');
  }
  function renderOrders() {
    var todo = S.orders.filter(function (o) { return o.status === 'payée'; }).length;
    $('#ordCount').textContent = todo || '';
    var fo = $('#fOrd').value;
    var list = S.orders.filter(function (o) { return !fo || o.status === fo; });
    $('#olist').innerHTML = list.map(function (o) {
      var pk = o.zone === 'PICKUP';
      var s = (pk && o.status === 'expédiée') ? ['Prête (retrait)', 'b-exp'] : (ST[o.status] || [o.status, '']);
      var d = new Date(o.created);
      return '<article class="order' + (o.example ? ' example' : '') + '" data-ref="' + esc(o.ref) + '">' +
        '<h3>' + (o.example ? 'Exemple de commande' : 'Commande ' + esc(o.ref)) + ' <span class="badge ' + s[1] + '">' + esc(s[0]) + '</span></h3>' +
        '<p class="date">' + d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }) + ' · ' + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) + ' · ' + (o.provider === 'paypal' ? 'PayPal' : 'Carte (Stripe)') + '</p>' +
        '<div class="who"><strong>' + esc(o.client && o.client.name) + '</strong><br>' +
          (o.client && o.client.email ? '<a href="mailto:' + esc(o.client.email) + '">' + esc(o.client.email) + '</a><br>' : '') +
          (o.client && o.client.phone ? esc(o.client.phone) + '<br>' : '') + addr(o.address) + '</div>' +
        '<ul>' + o.lines.map(function (l) {
          return '<li><span>' + esc(l.name) + (l.option ? ' – ' + esc(l.option) : '') + (l.qty > 1 ? ' × ' + l.qty : '') + '</span><span>' + euro(l.unit * l.qty / 100) + '</span></li>';
        }).join('') +
        '<li><span>Livraison</span><span>' + euro(o.shipping / 100) + '</span></li>' +
        '<li class="tot"><span>Total</span><span>' + euro(o.total / 100) + '</span></li></ul>' +
        '<div class="oact"><select aria-label="Statut"><option value="payée">' + (pk ? 'À préparer' : 'À expédier') + '</option><option value="expédiée">' + (pk ? 'Prête (retrait atelier)' : 'Expédiée') + '</option><option value="annulée">Annulée</option></select>' +
          (pk ? '' : '<input placeholder="N° de suivi (facultatif)" value="' + esc(o.tracking || '') + '" aria-label="Numéro de suivi">') +
          '<button type="button" class="btn">Mettre à jour</button></div>' +
        '<p class="date">Passer en « ' + (pk ? 'Prête' : 'Expédiée') + ' » envoie automatiquement un e-mail au client.</p>' +
      '</article>';
    }).join('') || (S.cloudNote
      ? '<p class="empty-o">Les commandes apparaissent ici sur le site en ligne (nininart.com).</p>'
      : '<p class="empty-o">Aucune commande pour l’instant. Elles apparaîtront ici dès le premier paiement.</p>');
    list.forEach(function (o) {
      var el = $('.order[data-ref="' + o.ref + '"]'); if (el) $('select', el).value = o.status;
    });
  }
  $('#olist').addEventListener('click', function (e) {
    var b = e.target.closest('.oact .btn'); if (!b) return;
    var el = b.closest('.order');
    b.disabled = true;
    api('order-status', { ref: el.dataset.ref, status: $('select', el).value, tracking: ($('input', el) || {}).value || '' })
      .then(function (d) {
        var i = S.orders.findIndex(function (o) { return o.ref === d.order.ref; });
        if (i >= 0) S.orders[i] = Object.assign(S.orders[i], d.order);
        renderOrders();
        var el2 = $('.order[data-ref="' + d.order.ref + '"]');
        if (el2 && d.order.status === 'expédiée') {
          var m = document.createElement('p'); m.className = 'date';
          m.textContent = d.mailed ? 'E-mail envoyé au client.' : 'Aucun nouvel e-mail envoyé (déjà prévenu, ou pas d’adresse e-mail).';
          $('.oact', el2).insertAdjacentElement('afterend', m);
        }
      }).catch(function (x) { alertInline(el, x.message); b.disabled = false; });
  });
  function alertInline(el, m) { var p = document.createElement('p'); p.className = 'err'; p.textContent = m; $('.oact', el).appendChild(p); }

  /* ---------- Livraison ---------- */
  function fillSettings() {
    var s = S.settings, sf = $('#shipForm');
    sf.FR.value = s.shipping.FR; sf.EU.value = s.shipping.EU; sf.WORLD.value = s.shipping.WORLD;
    sf.freeFrom.value = s.freeFrom == null ? '' : s.freeFrom;
  }
  $('#shipForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var sf = this, ok = $('.ok', sf);
    api('settings', { settings: { shipping: { FR: sf.FR.value, EU: sf.EU.value, WORLD: sf.WORLD.value }, freeFrom: sf.freeFrom.value } })
      .then(function (d) { S.settings = d.settings; ok.hidden = false; setTimeout(function () { ok.hidden = true; }, 2500); })
      .catch(function (x) { ok.hidden = false; ok.textContent = x.message; });
  });

  /* ---------- Copie des photos Wix ---------- */
  var wb = $('#wixImport');
  if (wb) wb.addEventListener('click', function () {
    var st = $('#wixStatus'), total = 0;
    wb.disabled = true; st.hidden = false; st.textContent = 'Copie en cours…';
    (function step() {
      api('wix-import').then(function (d) {
        total += d.done;
        if (d.remaining > 0 && d.done > 0) { st.textContent = total + ' photos copiées, encore ' + d.remaining + '…'; step(); }
        else {
          st.textContent = 'Terminé : ' + total + ' photos copiées' + (d.remaining ? ', ' + d.remaining + ' introuvables chez Wix.' : '.');
          wb.disabled = false;
          api('list').then(function (r) { S.products = r.products; renderProducts(); });
        }
      }).catch(function (x) { st.textContent = x.message; wb.disabled = false; });
    })();
  });

  /* Démarrage : sur le site publié sur Claude, le propriétaire entre directement ;
     une fois sur Cloudflare, connexion par mot de passe. */
  function boot() {
    var saved = store('ninin_admin');
    if (saved) { S.token = saved; start(); return; }
    $('#loginForm').hidden = false; $('#checking').hidden = true;
  }
  if (window.claude && typeof window.claude.use === 'function') {
    $('#loginForm').hidden = true; $('#checking').hidden = false;
    Promise.all([claude.use('db'), claude.use('user'), claude.use('assets')]).then(function (r) {
      var db = r[0], user = r[1];
      if (!db || !user) return boot();
      return user.canEdit().then(function (ok) {
        if (!ok) {
          $('#checking').textContent = 'Cette page est réservée au propriétaire du site.';
          return;
        }
        S.cloud = { db: db, assets: r[2] };
        $('#logout').textContent = 'Quitter';
        start();
      });
    }).catch(boot);
  } else boot();
})();
