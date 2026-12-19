(function(){
  var lb=document.getElementById('lb');
  if(!lb||!lb.showModal) return;
  var img=lb.querySelector('img');
  var SEL='.chap-img img,.expo-grid img,.book-row img,.sq-grid img,.mosaic img,.jrow img,.thumbs img,.gallery img,figure.wide img,figure.poster img,.vb .side img,.press-pages img,.press-spreads img';
  var list=[], idx=0;
  function mk(cls,label,txt){var b=document.createElement('button');b.type='button';b.className='lb-nav '+cls;b.setAttribute('aria-label',label);b.textContent=txt;lb.appendChild(b);return b;}
  var prev=mk('lb-prev','Photo précédente','‹'), next=mk('lb-next','Photo suivante','›');
  var vid=document.createElement('video'); vid.setAttribute('playsinline',''); vid.controls=true; vid.className='lb-video'; vid.style.display='none'; lb.insertBefore(vid,img.nextSibling);
  function show(i){idx=(i+list.length)%list.length;var it=list[idx];
    if(it.video){ img.style.display='none'; vid.style.display=''; vid.poster=it.src||''; if(vid.getAttribute('src')!==it.video) vid.src=it.video; try{vid.play();}catch(_){} }
    else { try{vid.pause();}catch(_){} vid.style.display='none'; img.style.display=''; img.src=it.src; img.alt=it.alt||''; }
  }
  function step(d){if(list.length>1) show(idx+d);}
  prev.addEventListener('click',function(){step(-1)});
  next.addEventListener('click',function(){step(1)});
  document.addEventListener('click',function(e){
    var t=e.target.closest&&e.target.closest(SEL); if(!t) return;
    list=Array.prototype.slice.call(document.querySelectorAll(SEL));
    show(Math.max(0,list.indexOf(t)));
    lb.showModal();
  });
  window.openLightbox=function(items,start){ if(!items||!items.length) return; list=items; show(start||0); lb.showModal(); };
  lb.addEventListener('click',function(e){ if(e.target.closest('.lb-nav')||e.target===vid) return; lb.close(); });
  lb.addEventListener('close',function(){ try{vid.pause();}catch(_){} });
  var tx=null;
  lb.addEventListener('touchstart',function(e){tx=e.touches[0].clientX;},{passive:true});
  lb.addEventListener('touchend',function(e){
    if(tx===null) return; var dx=e.changedTouches[0].clientX-tx; tx=null;
    if(Math.abs(dx)>40) step(dx<0?1:-1);
  });
  document.addEventListener('keydown',function(e){
    if(!lb.open) return;
    if(e.key==='ArrowLeft') step(-1);
    if(e.key==='ArrowRight') step(1);
  });
})();
(function(){
  document.querySelectorAll('.slides').forEach(function(sl,n){
    var im=sl.querySelectorAll('img');if(im.length<2)return;var i=0;
    var pj=!!sl.closest('.projets'),dk=function(){return window.matchMedia&&matchMedia('(min-width:761px)').matches};
    function tick(){
      im[i].classList.remove('on');i=(i+1)%im.length;im[i].classList.add('on');
      setTimeout(tick,pj?(dk()?18000:10000):3500);
    }
    setTimeout(function(){setTimeout(tick,pj?(dk()?18000:10000):3500)},pj?n*3000:n*900);
  });
})();
(function(){
  try{var c=JSON.parse(localStorage.getItem('ninin_panier')||'[]');var n=c.reduce(function(a,i){return a+i.qty},0);
  if(n)document.querySelectorAll('[data-cart-count]').forEach(function(e){e.textContent=String(n)});}catch(e){}
})();
/* Newsletter : chaque inscription est aussi ajoutée au fichier contact Google Sheets */
(function(){
  var f=document.querySelector('form[name=newsletter]');
  if(!f||!f.dataset.sheetUrl)return;
  f.addEventListener('submit',function(e){
    if(f.dataset.sent)return;
    e.preventDefault();
    var b=f.querySelector('button[type=submit]');if(b)b.disabled=true;
    var done=function(){f.dataset.sent='1';f.submit();};
    try{
      fetch(f.dataset.sheetUrl,{method:'POST',mode:'no-cors',body:new URLSearchParams(new FormData(f))}).then(done,done);
      setTimeout(done,4000);
    }catch(x){done();}
  });
})();
/* Accueil : un projet à la fois, qui change tout seul */
(function(){
  var root=document.querySelector('[data-projshow]');if(!root)return;
  var panels=root.querySelectorAll('.ps-panel'),dots=root.querySelectorAll('.ps-dot'),i=0,timer;
  var still=window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches;
  function show(n){
    i=(n+panels.length)%panels.length;
    panels.forEach(function(p,k){var on=k===i;p.classList.toggle('on',on);p.setAttribute('aria-hidden',on?'false':'true');if(on)p.removeAttribute('tabindex');else p.setAttribute('tabindex','-1');});
    dots.forEach(function(d,k){d.classList.toggle('on',k===i);d.setAttribute('aria-pressed',k===i?'true':'false');});
  }
  function start(){if(still)return;clearInterval(timer);timer=setInterval(function(){show(i+1)},7000);}
  dots.forEach(function(d,k){d.addEventListener('click',function(){show(k);start();});});
  /* Glisser du doigt : à gauche = projet suivant, à droite = projet précédent */
  var tx=0,ty=0,swiped=false,tracking=false;
  root.addEventListener('touchstart',function(e){if(e.touches.length!==1){tracking=false;return;}tracking=true;swiped=false;tx=e.touches[0].clientX;ty=e.touches[0].clientY;clearInterval(timer);},{passive:true});
  root.addEventListener('touchend',function(e){
    if(!tracking)return;tracking=false;var c=e.changedTouches[0],dx=c.clientX-tx,dy=c.clientY-ty;
    if(Math.abs(dx)>40&&Math.abs(dx)>Math.abs(dy)*1.3){swiped=true;show(dx<0?i+1:i-1);}
    start();
  },{passive:true});
  root.addEventListener('click',function(e){if(swiped){e.preventDefault();e.stopPropagation();swiped=false;}},true);
  root.addEventListener('mouseenter',function(){clearInterval(timer)});
  root.addEventListener('mouseleave',start);
  start();
})();

(function(){
  var hs=document.querySelector('[data-hero]'); if(!hs) return;
  var sl=hs.querySelectorAll('.hs-slide'); if(sl.length<2) return; var i=0;
  setInterval(function(){ sl[i].classList.remove('on'); i=(i+1)%sl.length; sl[i].classList.add('on'); },4500);
})();
/* Téléphone : un seul toucher sur l'image d'un projet ouvre directement le projet */
(function(){
  var sx=0,sy=0,t0=0,el=null;
  document.addEventListener('touchstart',function(e){
    el=e.target.closest&&e.target.closest('a.card,a.ps-panel');
    if(!el||e.touches.length>1){el=null;return;}
    sx=e.touches[0].clientX; sy=e.touches[0].clientY; t0=Date.now();
  },{passive:true});
  document.addEventListener('touchend',function(e){
    if(!el) return; var a=el; el=null;
    var c=e.changedTouches[0];
    if(Math.abs(c.clientX-sx)>10||Math.abs(c.clientY-sy)>10||Date.now()-t0>600) return;
    var href=a.getAttribute('href'); if(!href) return;
    e.preventDefault(); window.location.href=href;
  },{passive:false});
})();

/* Vidéo d'accueil : lecture automatique (muette, en boucle), y compris sur iPhone */
(function(){
  var v=document.querySelector('.hero-vid video'); if(!v) return;
  v.muted=true; v.defaultMuted=true; v.loop=true; v.setAttribute('muted',''); v.setAttribute('playsinline','');
  function go(){ if(!v.paused) return; var p; try{ p=v.play(); }catch(_){} if(p&&p.catch) p.catch(function(){}); }
  go();
  ['loadedmetadata','loadeddata','canplay'].forEach(function(e){ v.addEventListener(e,go); });
  v.addEventListener('pause',function(){ if(!document.hidden && !v.ended) setTimeout(go,150); });
  document.addEventListener('visibilitychange',function(){ if(!document.hidden) go(); });
  window.addEventListener('pageshow',go);
  ['touchstart','touchend','click','scroll','pointerdown'].forEach(function(e){ window.addEventListener(e,go,{passive:true}); });
})();

/* Si l'iPhone bloque vraiment la lecture auto (mode économie d'énergie...), on affiche la vidéo en image animée.
   On ne le fait jamais pendant que la vidéo charge : seulement si elle est prête mais refuse de démarrer. */
(function(){
  var v=document.querySelector('.hero-vid video'); if(!v) return;
  var img=null, tries=0;
  function show(){
    if(img) return;
    var im=new Image(); im.alt=''; im.setAttribute('aria-hidden','true'); im.className='hero-anim';
    im.onload=function(){ if(v.paused){ img=im; v.parentNode.appendChild(im); v.style.visibility='hidden'; } };
    im.src='video/accueil-anim.webp';
  }
  function hide(){ if(img){ img.remove(); img=null; } v.style.visibility=''; }
  v.addEventListener('playing',hide);
  function check(){
    tries++;
    if(!v.paused) return;
    if(v.readyState>=3 || tries>=6) show();   // prête (ou très longue attente) mais à l'arrêt
  }
  setInterval(function(){ if(tries<8) check(); },1500);
})();

/* Accueil (ordinateur) : la photo défile plus lentement que la page */
(function(){
  var sec=document.querySelector('.hero-photo'); if(!sec) return;
  var img=sec.querySelector('img'); if(!img) return;
  var mq=window.matchMedia('(min-width:761px)'), ticking=false;
  function update(){
    ticking=false;
    if(!mq.matches){ img.style.transform=''; return; }
    var h=sec.offsetHeight, max=h*0.35;
    var y=Math.min(Math.max(window.scrollY,0),h);
    img.style.transform='translate3d(0,'+(-(y/h)*max).toFixed(1)+'px,0)';
  }
  function onScroll(){ if(!ticking){ ticking=true; requestAnimationFrame(update); } }
  window.addEventListener('scroll',onScroll,{passive:true});
  window.addEventListener('resize',onScroll);
  update();
})();
