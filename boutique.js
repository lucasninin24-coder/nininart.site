/* Boutique Ninin : catalogue, fiche article, panier */
(function () {
  var CART_KEY = 'ninin_panier';
  var memCart = [];
  function soldLabel(p) { return p.category === 'editions' ? 'Sold out' : 'Collection privée'; }
  var CATS = { originaux: 'Œuvre unique', editions: 'Édition', sculptures: 'Œuvre unique' };
  /* Séries, dans l'ordre du catalogue (décembre 2026) */
  var SERIES = [
    ['ceremonia', 'CEREMONIA', ['chakana-la-collection','chakana-le-support','septembre-kulla-raymi','offrandes-numeriques']],
    ['chroniques', 'Chroniques de Résistances', ['la-chola','l-eau','les-racines','fragment-02','fragment-03','fragment-05','fragment-06','fragment-08','01','02','03','04','05','06','07','08','09','affiche-chroniques-de-resistances','chroniques-de-resistances','01-mexico','02-la-resistance-oaxaca','03-desir-de-liberte-i-cuba','04-desir-de-liberte-ii-cuba','03-04-reve-de-liberte-cuba','05-apus-cusco','06-titicaca','07-chola','miroir-du-passe-i','09-miroir-du-passe-ii','08-09-miroir-du-passe-i-ii','10-memoire-collective','coffret-cartes-post-coloni-ales','coffret-premium-cartes-post-coloni-ales']],
    ['creatures', 'Créatures', ['nino-01-10','nino-02-10','nino-03-10','nino-04-10','nino-05-10','nino-06-10','nino-07-10','nino-08-10','nino-09-10','nino-10-10','sortir','symbiose-i','symbiose-ii','el-viaje-de-tlaloc-iii','el-viaje-de-tlaloc-ii','el-viaje-de-tlaloc-i','contrastes','contraste-ii','condor','le-conte-des-reveurs','briser-le-mur','ouvrir','permis-de-construir','permis-de-construire','la-espera','le-silence','vestigios-de-modernidad','fantasma','el-refugio','el-encierro','el-nido','el-juego','la-derniere','la-camazotza-deesse-chauve-souris','carnaval']],
    ['contracolonia', 'Contracolonia', ['jesus','la-mariana','gotico-latino-americano','la-joconda','argentine','guatemala','mexique','carnet-de-voyage','perou','equateur','el-chichicastenango','el-planton','la-hija-del-mais','el-hijo-del-oro','las-senoritas-de-chiapas','el-grito-maya','retable-contracolonia','colgados','la-guerra-del-agua']]
  ];
  var SERIE_OF = {}, RANK = {}, SERIE_NAME = {}, rk = 0;
  SERIES.forEach(function (s) { SERIE_NAME[s[0]] = s[1]; s[2].forEach(function (id) { SERIE_OF[id] = s[0]; RANK[id] = rk++; }); });
  function rankOf(p) { return RANK.hasOwnProperty(p.id) ? RANK[p.id] : 10000; }


  function readCart() {
    try { var v = localStorage.getItem(CART_KEY); return v ? JSON.parse(v) : memCart; }
    catch (e) { return memCart; }
  }
  function writeCart(c) {
    memCart = c;
    try { localStorage.setItem(CART_KEY, JSON.stringify(c)); } catch (e) {}
    updateBadge();
  }
  function cartCount() { return readCart().reduce(function (n, i) { return n + i.qty; }, 0); }
  function updateBadge() {
    document.querySelectorAll('[data-cart-count]').forEach(function (el) {
      var n = cartCount(); el.textContent = n ? String(n) : '';
    });
  }

  function euro(n) {
    return n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', minimumFractionDigits: n % 1 ? 2 : 0 });
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }
  /* Images Wix redimensionnées (plus légères) ; repli sur l'original si besoin */
  function img(url, w) {
    var m = url.match(/\/media\/([^\/?#]+)$/);
    if (!m) return url;
    return url + '/v1/fit/w_' + w + ',h_' + w + ',q_85,enc_auto/' + m[1];
  }
  window.ninImgFallback = function (el) {
    if (el.dataset.full && el.src !== el.dataset.full) el.src = el.dataset.full;
  };
  function imgTag(url, w, alt, extra) {
    if (!url) return '<div class="noimg" style="aspect-ratio:1;background:#eee"></div>';
    return '<img src="' + esc(img(url, w)) + '" data-full="' + esc(url) + '" onerror="ninImgFallback(this)" alt="' + esc(alt || '') + '" ' + (extra || '') + '>';
  }

  /* Catalogue : servi par le serveur une fois en ligne (à jour avec l'interface de gestion),
     sinon le fichier produits.json (aperçu) */
  var productsP = null, shopSettings = null;
  function loadProducts() {
    if (!productsP) {
      productsP = fetch('/api/products').then(function (r) {
        if (!r.ok || (r.headers.get('content-type') || '').indexOf('json') < 0) throw 0;
        return r.json();
      }).then(function (d) {
        shopSettings = { shipping: d.shipping, freeFrom: d.freeFrom };
        return d.products;
      }).catch(function () {
        // Site publié sur Claude : catalogue tenu à jour depuis l'interface de gestion
        var fromJson = function () {
          return fetch('produits.json').then(function (r) { return r.json(); })
            .then(function (list) { return list.filter(function (p) { return p.visible; }); });
        };
        if (!(window.claude && typeof window.claude.use === 'function')) return fromJson();
        return claude.use('db').then(function (db) {
          if (!db) return fromJson();
          return Promise.all([db.collection('produits').limit(1000).get(), db.doc('reglages/livraison').get()]).then(function (r) {
            if (r[0].empty) return fromJson();
            if (r[1].exists) { var st = r[1].data(); shopSettings = { shipping: st.shipping, freeFrom: st.freeFrom }; }
            return r[0].docs.map(function (x) { return Object.assign({ id: x.id }, x.data()); })
              .filter(function (p) { return p.visible; });
          });
        }).catch(fromJson);
      });
    }
    return productsP.then(function (list) {
      list.forEach(function (p) { if (/^0[1-9]$/.test(p.id)) p.name = 'Fragment ' + p.id; });
      return list;
    });
  }
  function maxQty(p) { return typeof p.stock === 'number' ? Math.min(10, p.stock) : (p.category === 'originaux' ? 1 : 10); }

  /* ---------- Catalogue ---------- */
  function initShop(root) {
    var state = { cat: 'tout', serie: 'tout', dispo: false };
    var grid = root.querySelector('.shop-grid');
    var count = root.querySelector('.shop-count');
    loadProducts().then(function (all) {
      all.sort(function (a, b) { return (b.available - a.available) || (rankOf(a) - rankOf(b)) || String(b.created || '').localeCompare(String(a.created || '')); });
      function render() {
        var list = all.filter(function (p) {
          var cat = p.category === 'editions' ? 'editions' : 'originaux';
          return (state.cat === 'tout' || cat === state.cat) && (state.serie === 'tout' || SERIE_OF[p.id] === state.serie) && (!state.dispo || p.available);
        });
        count.textContent = list.length + (list.length > 1 ? ' œuvres' : ' œuvre');
        grid.innerHTML = list.map(function (p) {
          return '<a class="item' + (p.available ? '' : ' sold') + '" href="produit.html?id=' + encodeURIComponent(p.id) + '">' +
            '<div class="frame">' + imgTag(p.images[0], 700, p.name, 'loading="lazy"') +
            (p.available ? '' : '<span class="tag">' + soldLabel(p) + '</span>') + '</div>' +
            '<h2>' + esc(p.name) + '</h2>' +
            '<p class="price">' + (p.available ? euro(p.price) : soldLabel(p)) + '</p></a>';
        }).join('') || '<p class="empty">Aucune œuvre dans cette sélection.</p>';
      }
      root.querySelectorAll('[data-cat]').forEach(function (b) {
        b.addEventListener('click', function () {
          state.cat = b.dataset.cat;
          root.querySelectorAll('[data-cat]').forEach(function (x) { x.setAttribute('aria-pressed', x === b); });
          render();
        });
      });
      root.querySelectorAll('[data-serie]').forEach(function (b) {
        b.addEventListener('click', function () {
          state.serie = b.dataset.serie;
          root.querySelectorAll('[data-serie]').forEach(function (x) { x.setAttribute('aria-pressed', x === b); });
          render();
        });
      });
      var t = root.querySelector('#dispo');
      t.addEventListener('change', function () { state.dispo = t.checked; render(); });
      render();
    }).catch(function () {
      grid.innerHTML = '<p class="empty">Les œuvres n’ont pas pu se charger. Réessayez dans un instant.</p>';
    });
  }

  /* ---------- Fiche article ---------- */
  function initProduct(root) {
    var id = new URLSearchParams(location.search).get('id');
    loadProducts().then(function (all) {
      var p = all.find(function (x) { return x.id === id; });
      if (!p) {
        root.innerHTML = '<p class="meta">Boutique</p><h1>Œuvre introuvable</h1><p><a href="boutique.html">← Retour à la boutique</a></p>';
        return;
      }
      document.title = p.name + ' – Œuvres Ninin';
      var opts = p.options && p.options[0];
      var max = maxQty(p);
      var unique = max === 1;
      root.innerHTML =
        '<p class="back"><a href="boutique.html">← Boutique</a></p>' +
        '<div class="product">' +
          '<div class="pgallery"><div class="pmain">' + imgTag(p.images[0], 1400, p.name) + '</div>' +
          (p.images.length > 1 ? '<div class="pthumbs">' + p.images.map(function (u, i) {
            return '<button type="button" data-i="' + i + '" aria-label="Image ' + (i + 1) + '"' + (i ? '' : ' aria-current="true"') + '>' + imgTag(u, 200, '') + '</button>';
          }).join('') + '</div>' : '') + '</div>' +
          '<div class="pinfo">' +
            '<p class="meta">' + esc(CATS[p.category] || 'Œuvre') + (SERIE_OF[p.id] ? ' · Série ' + esc(SERIE_NAME[SERIE_OF[p.id]]) : '') + '</p>' +
            '<h1>' + esc(p.name) + '</h1>' +
            '<p class="pprice">' + (p.available ? euro(p.price) : soldLabel(p)) + '</p>' +
            '<div class="pdesc">' + esc(p.description).replace(/\n/g, '<br>') + '</div>' +
            (p.available ?
              '<form class="addform">' +
                (opts ? '<label>' + esc(opts.name.trim() || 'Option') + '<select name="opt" required>' +
                  opts.choices.map(function (c) { return '<option>' + esc(c) + '</option>'; }).join('') + '</select></label>' : '') +
                (unique ? '' : '<label>Quantité<input type="number" name="qty" value="1" min="1" max="' + max + '"></label>') +
                '<button class="btn" type="submit">Ajouter au panier</button>' +
                '<p class="added" role="status" hidden>Ajouté au panier · <a href="panier.html">Voir le panier</a></p>' +
              '</form>'
            : '<p class="soldnote">Cette œuvre a trouvé preneur. Pour une commande ou une pièce similaire, <a href="contact.html">écrivez-moi</a>.</p>') +
          '</div>' +
        '</div>';
      var main = root.querySelector('.pmain img');
      var thumbs = root.querySelectorAll('.pthumbs button');
      var cur = 0, swiped = false;
      function setImg(i) {
        var n = p.images.length; if (!main || n < 2) return;
        cur = (i + n) % n;
        var u = p.images[cur];
        main.dataset.full = u; main.src = img(u, 1400);
        thumbs.forEach(function (x, k) { if (k === cur) x.setAttribute('aria-current', 'true'); else x.removeAttribute('aria-current'); });
      }
      thumbs.forEach(function (b) { b.addEventListener('click', function () { setImg(+b.dataset.i); }); });
      if (main) {
        var pm = main.parentNode, tx = 0, ty = 0, tr = false;
        pm.addEventListener('touchstart', function (e) { if (e.touches.length !== 1) { tr = false; return; } tr = true; swiped = false; tx = e.touches[0].clientX; ty = e.touches[0].clientY; }, { passive: true });
        pm.addEventListener('touchend', function (e) {
          if (!tr) return; tr = false;
          var dx = e.changedTouches[0].clientX - tx, dy = e.changedTouches[0].clientY - ty;
          if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.3) { swiped = true; setImg(dx < 0 ? cur + 1 : cur - 1); }
        });
        main.addEventListener('click', function () {
          if (swiped) { swiped = false; return; }
          if (window.openLightbox) window.openLightbox(p.images.map(function (u) { return { src: img(u, 1800), alt: p.name }; }), cur);
        });
      }
      var f = root.querySelector('.addform');
      if (f) f.addEventListener('submit', function (e) {
        e.preventDefault();
        var opt = f.opt ? f.opt.value : '';
        var qty = f.qty ? Math.max(1, Math.min(max, parseInt(f.qty.value, 10) || 1)) : 1;
        var cart = readCart();
        var line = cart.find(function (l) { return l.id === p.id && (l.option || '') === opt; });
        if (line) line.qty = Math.min(max, line.qty + qty);
        else cart.push({ id: p.id, option: opt, qty: qty });
        writeCart(cart);
        f.querySelector('.added').hidden = false;
      });
    });
  }

  /* ---------- Panier ---------- */
  function initCart(root) {
    var list = root.querySelector('.cart-lines');
    var box = root.querySelector('.cart-box');
    var form = root.querySelector('.ship');
    var note = root.querySelector('.paynote');
    if (/paiement=echec/.test(location.search)) {
      note.hidden = false;
      note.textContent = 'Le paiement n’a pas abouti et vous n’avez pas été débité. Vous pouvez réessayer.';
    }
    loadProducts().then(function (all) {
      function find(id) { return all.find(function (p) { return p.id === id; }); }
      function render() {
        var cart = readCart().filter(function (l) { var p = find(l.id); return p && p.available; });
        cart.forEach(function (l) { l.qty = Math.min(l.qty, maxQty(find(l.id))); });
        writeCart(cart);
        if (!cart.length) {
          box.hidden = true;
          list.innerHTML = '<p class="empty">Votre panier est vide. <a href="boutique.html">Découvrir la boutique →</a></p>';
          return;
        }
        box.hidden = false;
        var total = 0;
        list.innerHTML = cart.map(function (l, i) {
          var p = find(l.id); var sub = p.price * l.qty; total += sub;
          var max = maxQty(p);
          return '<div class="line">' +
            '<a href="produit.html?id=' + encodeURIComponent(p.id) + '" class="lthumb">' + imgTag(p.images[0], 240, p.name) + '</a>' +
            '<div class="linfo"><h2>' + esc(p.name) + '</h2>' +
              (l.option ? '<p class="lopt">' + esc(l.option) + '</p>' : '') +
              '<p class="lopt">' + euro(p.price) + '</p></div>' +
            '<div class="lqty">' + (max === 1 ? '<span>1</span>' :
              '<button type="button" data-dec="' + i + '" aria-label="Retirer un">−</button><span>' + l.qty + '</span><button type="button" data-inc="' + i + '" aria-label="Ajouter un"' + (l.qty >= max ? ' disabled' : '') + '>+</button>') + '</div>' +
            '<p class="lsub">' + euro(sub) + '</p>' +
            '<button type="button" class="lrm" data-rm="' + i + '" aria-label="Supprimer ' + esc(p.name) + '">×</button>' +
          '</div>';
        }).join('');
        root.querySelector('.cart-total').textContent = euro(total);
        var shipRow = root.querySelector('.cart-ship'), grand = root.querySelector('.cart-grand');
        if (shopSettings) {
          var top = cart.reduce(function (m, l) { var q = find(l.id); return Math.max(m, q ? q.price : 0); }, 0);
          var extra = top > 300 ? 15 : top > 70 ? 5 : 0;
          var ship = (shopSettings.shipping[form.pays.value] || 0) + (form.pays.value === 'PICKUP' ? 0 : extra);
          if (shopSettings.freeFrom && total >= shopSettings.freeFrom) ship = 0;
          shipRow.hidden = false; grand.hidden = false;
          shipRow.querySelector('span').textContent = form.pays.value === 'PICKUP' ? 'Retrait à l’atelier' : 'Livraison';
          shipRow.querySelector('strong').textContent = ship ? euro(ship) : (form.pays.value === 'PICKUP' ? 'Offert' : 'Offerte');
          grand.querySelector('strong').textContent = euro(total + ship);
          root.querySelector('.small-ship').hidden = true;
        }
      }
      form.pays.addEventListener('change', render);
      list.addEventListener('click', function (e) {
        var b = e.target.closest('button'); if (!b) return;
        var cart = readCart();
        if (b.dataset.rm != null) cart.splice(+b.dataset.rm, 1);
        if (b.dataset.inc != null) { var li = cart[+b.dataset.inc]; li.qty = Math.min(maxQty(find(li.id)), li.qty + 1); }
        if (b.dataset.dec != null) { var l = cart[+b.dataset.dec]; l.qty--; if (l.qty < 1) cart.splice(+b.dataset.dec, 1); }
        writeCart(cart); render();
      });
      /* Paiement : le serveur recalcule les prix et crée la session Stripe ou PayPal */
      root.querySelectorAll('[data-pay]').forEach(function (b) {
        b.addEventListener('click', function () {
          var btns = root.querySelectorAll('[data-pay]');
          btns.forEach(function (x) { x.disabled = true; });
          note.hidden = true;
          try { localStorage.setItem('nin_pickup', form.pays.value === 'PICKUP' ? '1' : '0'); } catch (e) {}
          fetch('/api/checkout', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ provider: b.dataset.pay, items: readCart(), zone: form.pays.value, lang: (function () { try { return localStorage.getItem('nin_lang') || 'fr'; } catch (e) { return 'fr'; } })() })
          }).then(function (r) {
            if ((r.headers.get('content-type') || '').indexOf('json') < 0) throw new Error('offline');
            return r.json().then(function (d) { if (!r.ok || !d.url) throw new Error(d.error || 'Erreur'); return d; });
          }).then(function (d) { location.href = d.url; })
            .catch(function (x) {
              note.hidden = false;
              note.textContent = x.message === 'offline'
                ? 'Le paiement en ligne est momentanément indisponible. Réessayez dans un instant.'
                : x.message;
              btns.forEach(function (y) { y.disabled = false; });
            });
        });
      });
      render();
    });
  }


  /* ---------- Accueil : œuvres qui défilent ---------- */
  function initHomeShop(root) {
    var track = root.querySelector('.strip-track');
    loadProducts().then(function (all) {
      var list = all.filter(function (p) { return p.available && p.images && p.images.length; })
        .sort(function (a, b) { return (b.created || '').localeCompare(a.created || ''); }).slice(0, 16);
      if (!list.length) { root.hidden = true; return; }
      track.innerHTML = list.map(function (p) {
        return '<a class="item" href="boutique.html">' +
          '<div class="frame">' + imgTag(p.images[0], 600, p.name, 'loading="lazy"') + '</div>' +
          '<h2>' + esc(p.name) + '</h2><p class="price">' + euro(p.price) + '</p></a>';
      }).join('');
      if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      var paused = false, timer;
      function step() {
        if (paused) return;
        var first = track.querySelector('.item'); if (!first) return;
        var w = first.getBoundingClientRect().width + parseFloat(getComputedStyle(track).columnGap || 24);
        if (track.scrollLeft + track.clientWidth >= track.scrollWidth - 4) track.scrollTo({ left: 0, behavior: 'smooth' });
        else track.scrollBy({ left: w, behavior: 'smooth' });
      }
      timer = setInterval(step, 3200);
      ['mouseenter', 'touchstart', 'focusin'].forEach(function (e) { track.addEventListener(e, function () { paused = true; }, { passive: true }); });
      track.addEventListener('mouseleave', function () { paused = false; });
      track.addEventListener('touchend', function () { setTimeout(function () { paused = false; }, 4000); });
    }).catch(function () { root.hidden = true; });
  }

  /* ---------- Confirmation de commande ---------- */
  var ok = document.querySelector('[data-order-ok]');
  if (ok) {
    writeCart([]);
    var ref = new URLSearchParams(location.search).get('ref');
    if (ref && /^[\w-]+$/.test(ref)) ok.querySelector('.oref').textContent = 'Numéro de commande : ' + ref;
    var pk = false; try { pk = localStorage.getItem('nin_pickup') === '1'; } catch (e) {}
    var np = ok.querySelector('.okmsg');
    if (np) np.textContent = 'Merci pour votre achat ! Vous allez recevoir un e-mail de confirmation du paiement. ' + (pk ? 'Je prépare votre commande avec soin et vous écris dès qu’elle est prête, à l’atelier.' : 'Je prépare votre envoi avec soin et vous écris dès qu’il part.');
  }

  updateBadge();
  var s = document.querySelector('[data-shop]'); if (s) initShop(s);
  var pr = document.querySelector('[data-product]'); if (pr) initProduct(pr);
  var c = document.querySelector('[data-cart]'); if (c) initCart(c);
  var hs = document.querySelector('[data-home-shop]'); if (hs) initHomeShop(hs);
})();
