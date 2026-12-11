/* SG Service — animations du site (version HTML/CSS/JS classique, sans dépendance).
   - Bandeau : l'animation du chantier (images/anim.webp, WebP animé dont chaque image est stockée entière)
     est lue image par image dans le <canvas> : lecture, étape précédente / suivante, « Rejouer ».
     Secours : si la lecture image par image échoue, le navigateur joue lui-même le WebP animé.
   - Section réalisations : comparateurs avant / après et rangée de fiches à défilement.
   - Section services : les 8 objets tournent sur leur socle (tw-*.webp), démarrés quand la section approche. */
(function () {
  'use strict';

  var ANIM_URL = 'images/anim.webp';
  var TW_URLS = ['gros-oeuvre', 'plomberie', 'electricite', 'isolation', 'cloisons', 'menuiseries', 'sols', 'peinture']
    .map(function (n) { return 'images/tw-' + n + '.webp'; });

  var A = { bytes: 4865880, n: 144, w: 960, h: 720, fps: 30 };
  // téléphone (moins de 768 px) : version 720 x 540, mêmes 144 images à 30 i/s ; le secours CSS (.hfbon) suit la même règle
  if (window.matchMedia && window.matchMedia('(max-width:767px)').matches) {
    ANIM_URL = 'images/anim-tel.webp';
    A = { bytes: 3839062, n: 144, w: 720, h: 540, fps: 30 };
  }
  var MARGE = 1.3;      // la lecture ne démarre que si le débit mesuré couvre le reste du fichier avec 30 % de marge
  var FENETRE = 3000;   // fenêtre glissante de mesure du débit (ms)
  var REPRISE = A.fps;  // après une pause : on reprend avec au moins 1 s d'images d'avance
  var LABELS = ['Fondations', 'Gros œuvre', 'Charpente', 'Couverture & isolation', 'Menuiseries & façade', 'Finitions'];
  var STOP_T = [0.119, 0.23, 0.4, 0.68, 0.78, 1];

  /* ---- éléments de la page ---- */
  var $ = function (id) { return document.getElementById(id); };
  var el = {
    fig: $('hfig'), cv: $('sg-chantier'), fb: $('hfb'), still: $('hstill'), load: $('hload'),
    segs: $('hsegs') ? $('hsegs').children : [], scrub: $('hscrub'),
    prev: $('hprev'), next: $('hnext'), replay: $('hreplay'), num: $('hnum'), label: $('hlabel'),
    tws: document.querySelectorAll('.tws'), twa: document.querySelectorAll('.twa'),
    form: $('devis-form'), sent: $('sent')
  };

  /* ---- état affiché ---- */
  var state = { stage: 0, stillOn: false, idle: false, fb: false, fbOn: false, tw: [0, 0, 0, 0, 0, 0, 0, 0] };
  function setState(p) { for (var k in p) state[k] = p[k]; render(); }
  function render() {
    var s = state;
    if (el.fig) el.fig.classList.toggle('hidle', !!s.idle);
    if (el.fb) el.fb.classList.toggle('hfbon', !!s.fbOn);
    if (el.still) {
      el.still.classList.toggle('is-on', !!s.stillOn); // fondu géré en CSS (#hstill)
    }
    for (var i = 0; i < el.segs.length; i++) el.segs[i].classList.toggle('on', i <= s.stage); // couleurs dans le CSS
    if (el.scrub) el.scrub.hidden = !!s.fb;
    // aria-disabled (et non disabled) : le clavier ne perd pas le focus quand le bouton devient inactif
    if (el.prev) el.prev.setAttribute('aria-disabled', s.stage <= 0 ? 'true' : 'false');
    if (el.next) el.next.setAttribute('aria-disabled', s.stage >= 5 && s.stillOn ? 'true' : 'false');
    if (el.num) el.num.textContent = String(s.stage + 1);
    if (el.label) el.label.textContent = LABELS[s.stage];
    for (var j = 0; j < el.tws.length; j++) {
      el.tws[j].style.opacity = s.tw[j] === 2 ? '0' : '1';
      if (el.twa[j]) el.twa[j].classList.toggle('tw' + (j + 1), !!s.tw[j]);
    }
  }

  /* ---- lecteur de l'animation ---- */
  var P = {
    stops: STOP_T.map(function (t) { return Math.round(t * (A.n - 1)); }),
    frames: [], bm: {}, pend: {}, badf: {}, npend: 0,
    cur: -1, target: A.n - 1, acc: 0, stride: 1, speed: A.fps,
    twS: [0, 0, 0, 0, 0, 0, 0, 0], timers: []
  };
  P.tickB = function (now) { P.tick(now); };

  P.start = function () {
    P.reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (P.reduce) { setState({ stillOn: true, stage: 5 }); return; }
    // économiseur de données ou connexion 2G/3G : pas de téléchargement imposé de 4,9 Mo ; image finale + commandes (le fichier ne part qu'au clic)
    var cn = navigator.connection;
    if (cn && (cn.saveData || /(^|-)(2g|3g)/.test(cn.effectiveType || ''))) { setState({ stillOn: true, stage: 5 }); return; }
    P.auto = true;
    P.loadBar(true);
    P.load();
    P.twWatch();
    // filets de sécurité : pas de réponse au bout de 6 s -> le navigateur joue lui-même l'animation ;
    // lecture toujours pas démarrée au bout de 15 s (connexion trop lente) -> image finale, « Rejouer » reste possible
    P.timers.push(setTimeout(function () { if (!P.started && !P.gotResp) P.fallback(); }, 6000));
    P.timers.push(setTimeout(function () { if (!P.started && !P.fb) { P.auto = false; P.finish(); } }, 15000));
  };

  /* petit indicateur de chargement (barre fine sous « Votre chantier, étape par étape ») */
  P.loadBar = function (on) {
    if (!el.load) return;
    el.load.classList.toggle('on', !!on);
    if (on) el.load.firstChild.style.width = Math.min(100, Math.round((P.len || 0) / A.bytes * 100)) + '%';
  };
  /* la lecture peut-elle démarrer ? On compare, pour chaque image à venir, l'heure d'arrivée de ses octets (débit mesuré
     divisé par la marge) à l'heure où la lecture en aura besoin. have = images déjà reçues, len = octets reçus, rate = octets/s. */
  P.canStart = function (have, len, rate) {
    if (!(rate > 0)) return false;
    var r = rate / MARGE;
    for (var k = have; k < A.n; k++) {
      var need = A.bytes * (k + 1) / A.n - len;      // octets qui manquent encore pour afficher l'image k
      if (need > 0 && need / r > k / A.fps) return false;
    }
    return true;
  };
  /* débit sur fenêtre glissante (octets/s), 0 tant que la mesure est trop courte */
  P.rate = function (now) {
    var s = P.smp;
    s.push([now, P.len]);
    while (s.length > 2 && now - s[1][0] >= FENETRE) s.shift();
    var span = now - s[0][0];
    return span >= 800 ? (P.len - s[0][1]) / span * 1000 : 0;
  };

  /* chargement progressif du fichier */
  P.load = function () {
    if (P.loading || P.eofed) return;
    P.loading = true;
    var fail = function () { P.loading = false; if (P.aborted) return; if (P.frames.length) P.eof(); else P.fallback(); };
    if (!window.fetch || !window.createImageBitmap || !window.Blob) { fail(); return; }
    P.buf = new Uint8Array(A.bytes + 64); P.len = 0; P.po = 0; P.smp = null;
    // le canvas prend la taille de la version choisie (960 x 720 ordinateur, 720 x 540 téléphone)
    if (el.cv && (el.cv.width !== A.w || el.cv.height !== A.h)) { el.cv.width = A.w; el.cv.height = A.h; }
    var req;
    // AbortController : permet d'arrêter ce téléchargement si le secours (le navigateur joue lui-même le WebP) prend le relais
    P.ac = window.AbortController ? new AbortController() : null;
    try { req = fetch(ANIM_URL, P.ac ? { signal: P.ac.signal } : undefined); } catch (e) { fail(); return; }
    req.then(function (res) {
      if (!res.ok) throw new Error('http');
      P.gotResp = true;
      if (!res.body || !res.body.getReader) return res.arrayBuffer().then(function (ab) { P.feed(new Uint8Array(ab)); P.eof(); });
      var rd = res.body.getReader();
      var pump = function () {
        return rd.read().then(function (r) {
          if (r.done) { P.eof(); return undefined; }
          P.feed(r.value);
          return pump();
        });
      };
      return pump();
    }).catch(fail);
  };
  P.feed = function (c) {
    if (P.len + c.length > P.buf.length) {
      var nb = new Uint8Array(Math.max(P.buf.length * 2, P.len + c.length));
      nb.set(P.buf.subarray(0, P.len)); P.buf = nb;
    }
    if (!P.smp) P.smp = [[performance.now(), 0]];
    P.buf.set(c, P.len); P.len += c.length;
    P.parse();
    var rate = P.rate(performance.now());
    if (!P.started) P.loadBar(P.auto);
    // on démarre seulement quand le reste du fichier arrive avant que la lecture le rattrape (plus de départ forcé après un délai)
    if (P.auto && !P.started && P.frames.length >= 24 && P.canStart(P.frames.length, P.len, rate)) P.begin();
  };
  P.eof = function () {
    if (P.eofed) return;
    P.loading = false; P.eofed = true;
    P.parse();
    if (!P.frames.length) { P.fallback(); return; }
    P.stops = STOP_T.map(function (t) { return Math.round(t * (P.frames.length - 1)); });
    if (P.target > P.frames.length - 1) P.target = P.frames.length - 1;
    if (P.auto && !P.started) P.begin();
    if (P.wantGo != null) { var k = P.wantGo; P.wantGo = null; P.go(k); }
    P.twMaybe();
  };
  /* découpe du conteneur RIFF/WebP : repère chaque image (bloc ANMF) */
  P.parse = function () {
    var b = P.buf, n = P.len, o = P.po;
    if (o < 0) return;
    if (o === 0) {
      if (n < 12) return;
      if (b[0] !== 82 || b[1] !== 73 || b[2] !== 70 || b[3] !== 70 || b[8] !== 87 || b[9] !== 69) { P.po = -1; return; }
      o = 12;
    }
    while (o + 8 <= n) {
      var size = (b[o + 4] | (b[o + 5] << 8) | (b[o + 6] << 16) | (b[o + 7] << 24)) >>> 0;
      var end = o + 8 + size;
      if (end > n) break;
      if (b[o] === 65 && b[o + 1] === 78 && b[o + 2] === 77 && b[o + 3] === 70 && size > 24) {
        var p = o + 8;
        P.frames.push({
          a: p + 16, z: end,
          w: 1 + (b[p + 6] | (b[p + 7] << 8) | (b[p + 8] << 16)),
          h: 1 + (b[p + 9] | (b[p + 10] << 8) | (b[p + 11] << 16)),
          al: b[p + 16] === 65 && b[p + 17] === 76
        });
      }
      o = end + (size & 1);
    }
    P.po = o;
  };
  /* reconstruit un petit WebP fixe à partir d'une image de l'animation */
  P.blob = function (i) {
    var f = P.frames[i], s = 22 + (f.z - f.a), w = f.w - 1, h = f.h - 1;
    var hd = new Uint8Array([82, 73, 70, 70, s & 255, (s >> 8) & 255, (s >> 16) & 255, (s >>> 24) & 255, 87, 69, 66, 80,
      86, 80, 56, 88, 10, 0, 0, 0, f.al ? 16 : 0, 0, 0, 0, w & 255, (w >> 8) & 255, (w >> 16) & 255, h & 255, (h >> 8) & 255, (h >> 16) & 255]);
    return new Blob([hd, P.buf.subarray(f.a, f.z)], { type: 'image/webp' });
  };

  /* décodage à la demande, quelques images d'avance */
  P.wanted = function (i) {
    var d = (P.goal() >= P.cur ? 1 : -1) * (i - P.cur);
    return d >= -2 && d <= P.stride * 7 + 1;
  };
  P.decode = function (i) {
    if (i < 0 || i >= P.frames.length || P.bm[i] || P.pend[i] || P.badf[i]) return;
    P.pend[i] = 1; P.npend++;
    var t0 = performance.now();
    var done = function (bmp) {
      P.npend--; delete P.pend[i];
      if (!bmp) { P.badf[i] = 1; P.nbad = (P.nbad || 0) + 1; if (!P.drawn && P.nbad >= 3) P.fallback(); return; }
      var d = performance.now() - t0;
      P.davg = P.davg ? P.davg * 0.8 + d * 0.2 : d; P.ndec = (P.ndec || 0) + 1;
      if (P.fb || !P.wanted(i)) { if (bmp.close) bmp.close(); return; }
      P.bm[i] = bmp;
    };
    var pr;
    try { pr = createImageBitmap(P.blob(i)); } catch (e) { done(null); return; }
    pr.then(done, function () { done(null); });
  };
  P.pump = function () {
    var g = P.goal(), d = g >= P.cur ? 1 : -1;
    var idx = P.cur;
    for (var j = 0; j < 6 && P.npend < 4; j++) {
      if (idx === g) break;
      idx += d * P.stride;
      if ((d > 0 && idx > g) || (d < 0 && idx < g)) idx = g;
      P.decode(idx);
    }
    var keys = Object.keys(P.bm);
    for (var k = 0; k < keys.length; k++) {
      var i = +keys[k];
      if (!P.wanted(i)) { var bb = P.bm[i]; if (bb && bb.close) bb.close(); delete P.bm[i]; }
    }
  };

  /* lecture */
  P.goal = function () { return Math.max(0, Math.min(P.target, P.frames.length - 1)); };
  P.moving = function () { return !P.intro && !!P.raf && P.cur !== P.target; };
  P.kick = function () { if (!P.raf) { P.tl = 0; P.tp = 0; P.raf = requestAnimationFrame(P.tickB); } };
  P.begin = function () {
    P.started = true; P.intro = true; P.loadBar(false);
    P.cur = -1; P.target = A.n - 1; P.stride = 1; P.speed = A.fps; P.acc = 1;
    P.timers.push(setTimeout(function () { if (!P.drawn) P.fallback(); }, 5000));
    P.kick();
  };
  P.tick = function (now) {
    P.raf = 0;
    if (P.fb) return;
    var dt = P.tl ? Math.min(0.1, (now - P.tl) / 1000) : 0; P.tl = now;
    // machine lente : on saute une image sur deux pendant l'intro
    if (P.intro && P.stride === 1 && P.ndec >= 12 && P.davg > 0 && 4000 / P.davg < 26) { P.stride = 2; P.speed = A.fps / 2; }
    var g = P.goal();
    var moved = false;
    // la lecture a rattrapé le téléchargement : pause sur l'image courante (pas de saccade image par image),
    // reprise quand au moins 1 s d'images est arrivée devant ; au-delà de 8 s sans bouger, P.finish() plus bas
    if (P.intro && !P.eofed) {
      var ahead = P.frames.length - 1 - P.cur;
      if (P.stall) { if (ahead >= REPRISE) P.stall = false; }
      else if (ahead < P.stride) P.stall = true;
    } else P.stall = false;
    if (P.cur !== g) {
      if (P.stall) P.acc = 1; else P.acc += dt * P.speed;
      while (!P.stall && P.acc >= 1) {
        var d = g >= P.cur ? 1 : -1;
        var nx = P.cur + d * P.stride;
        if ((d > 0 && nx > g) || (d < 0 && nx < g)) nx = g;
        if (!P.bm[nx] && !P.badf[nx]) { P.acc = 1; break; }
        P.cur = nx; P.acc -= 1; moved = true;
        if (nx === g) { P.acc = 0; break; }
      }
      P.pump();
    }
    if (moved) { P.paint(); P.tp = now; }
    else if (!P.tp) P.tp = now;
    else if (now - P.tp > 8000) { P.finish(); return; }
    if (P.cur === P.target || (P.eofed && P.cur === g)) { P.arrive(); return; }
    P.raf = requestAnimationFrame(P.tickB);
  };
  P.paint = function () {
    var bmp = P.bm[P.cur];
    if (bmp && el.cv) {
      if (!P.ctx) P.ctx = el.cv.getContext('2d');
      P.ctx.clearRect(0, 0, A.w, A.h);
      P.ctx.drawImage(bmp, 0, 0, A.w, A.h);
      P.drawn = true; P.rp = 1;
      if (state.stillOn) setState({ stillOn: false, idle: false }); // 1re image dessinée : l'image fixe s'efface
    }
    var st = P.stageOf(P.cur);
    if (st !== state.stage) setState({ stage: st });
  };
  P.stageOf = function (i) {
    for (var k = 0; k < P.stops.length; k++) if (i <= P.stops[k]) return k;
    return P.stops.length - 1;
  };
  P.arrive = function () {
    P.intro = false;
    var end = P.cur >= P.frames.length - 1 && P.eofed;
    P.pump();
    if (end) setState({ stillOn: true, idle: true, stage: 5 });
  };
  P.finish = function () { P.loadBar(false); setState({ stillOn: true, idle: true, stage: 5 }); P.twHero = true; P.twMaybe(); };

  /* commandes */
  P.go = function (k) {
    k = Math.max(0, Math.min(P.stops.length - 1, k));
    if (P.fb) return;
    if (!P.eofed) { P.wantGo = k; P.load(); return; }
    if (P.cur < 0 && !P.started) P.cur = P.frames.length - 1;
    P.intro = false; P.started = true;
    P.target = Math.min(P.stops[k], P.frames.length - 1);
    var dist = Math.abs(P.target - P.cur);
    if (dist === 0) { if (P.target >= P.frames.length - 1) setState({ stillOn: true, idle: true }); return; }
    P.stride = P.reduce ? dist : Math.max(1, Math.ceil(dist / 34));
    P.speed = 60; P.acc = 1;
    // si rien n'a encore été dessiné, l'image fixe reste jusqu'à la 1re image (P.paint)
    setState({ stillOn: P.drawn ? false : state.stillOn, idle: false });
    P.kick();
  };
  P.replay = function () {
    if (P.fb) return;
    if (!P.eofed) {
      // l'image fixe reste affichée tant que la 1re image de l'animation n'est pas dessinée (voir P.paint)
      P.auto = true; P.rp = 0; setState({ idle: false, stage: 0 }); P.load();
      // filet de sécurité : rien dessiné au bout de 20 s -> on remet l'image finale (« Rejouer » reste possible)
      P.timers.push(setTimeout(function () { if (!P.rp && !P.fb) { P.auto = false; setState({ stillOn: true, idle: true, stage: 5 }); } }, 20000));
      return;
    }
    P.started = true; P.intro = true;
    P.cur = -1; P.target = P.frames.length - 1; P.stride = 1; P.speed = A.fps; P.acc = 1;
    if (P.ctx) P.ctx.clearRect(0, 0, A.w, A.h);
    setState({ stillOn: false, idle: false, stage: 0 });
    P.kick();
  };

  /* les objets des corps de métier qui tournent */
  P.twWatch = function () {
    var sec = document.getElementById('services');
    var near = function () { P.twNear = true; P.twMaybe(); };
    if (sec && window.IntersectionObserver) {
      P.io = new IntersectionObserver(function (es) {
        for (var i = 0; i < es.length; i++) if (es[i].isIntersecting) { if (P.io) { P.io.disconnect(); P.io = null; } near(); return; }
      }, { rootMargin: '500px 0px' });
      P.io.observe(sec);
    } else near();
  };
  P.twMaybe = function () {
    // on attend que la section approche de l'écran et que l'animation de la maison soit entièrement chargée
    if (P.twOn || !P.twNear || P.reduce) return;
    if (!(P.eofed || P.twHero)) return;
    P.twOn = true; P.twK = 0;
    P.twLoad(); P.twLoad();
  };
  P.twLoad = function () {
    if (P.twK >= TW_URLS.length) return;
    var k = P.twK++;
    var im = new Image();
    var set = function (v) { P.twS[k] = v; setState({ tw: P.twS.slice() }); };
    im.onload = function () { set(1); P.timers.push(setTimeout(function () { set(2); }, 220)); P.twLoad(); };
    im.onerror = function () { P.twLoad(); };
    im.src = TW_URLS[k];
    (P.twIm = P.twIm || []).push(im);
  };

  /* secours : le navigateur joue lui-même le WebP animé (en image de fond) */
  P.fallback = function () {
    if (P.fb) return;
    P.fb = true; P.loadBar(false);
    // on arrête le téléchargement image par image : le secours télécharge le fichier lui-même, inutile de le faire deux fois
    if (P.ac && P.loading) { P.aborted = true; try { P.ac.abort(); } catch (e) {} P.loading = false; }
    if (P.raf) { cancelAnimationFrame(P.raf); P.raf = 0; }
    setState({ fb: true });
    P.twHero = true; P.twMaybe();
    var im = new Image();
    im.onload = function () { setState({ fbOn: true }); P.fbPlay(); };
    im.onerror = function () { P.finish(); };
    im.src = ANIM_URL;
    P.pre = im;
    P.timers.push(setTimeout(function () { if (!P.fbStarted) P.finish(); }, 25000));
  };
  P.fbPlay = function () {
    if (P.fbStarted) return; P.fbStarted = true;
    var D = (A.n / A.fps) * 1000;
    STOP_T.slice(0, -1).forEach(function (t, i) {
      P.timers.push(setTimeout(function () { setState({ stage: i + 1 }); }, t * D));
    });
    P.timers.push(setTimeout(function () { P.finish(); }, D + 150));
    P.timers.push(setTimeout(function () { setState({ fbOn: false }); }, D + 1200));
  };

  /* ---- boutons du bandeau ---- */
  var inactif = function (b) { return b.getAttribute('aria-disabled') === 'true'; };
  if (el.prev) el.prev.addEventListener('click', function () {
    if (inactif(el.prev)) return;
    P.go((P.moving() ? P.stageOf(P.target) : state.stage) - 1);
  });
  if (el.next) el.next.addEventListener('click', function () {
    if (inactif(el.next)) return;
    if (P.moving()) { P.go(P.stageOf(P.target) + 1); return; }
    var k = state.stage; P.go(P.cur >= 0 && P.cur < P.stops[k] ? k : k + 1);
  });
  // mouvement réduit : « Rejouer » revient à l'étape 1 sans lecture animée (saut direct d'image)
  if (el.replay) el.replay.addEventListener('click', function () { if (P.reduce) P.go(0); else P.replay(); });

  /* ---- réalisations : comparateurs avant / après + défilement des fiches ----
     La poignée (.grip) se déplace au pointeur (souris, doigt) ; le champ range caché fait le travail au clavier.
     Le doigt posé ailleurs que sur la poignée fait défiler la rangée (la poignée a touch-action:none, pas le reste). */
  var rail = $('real-rail');
  function reglerCmp(cmp, v) { cmp.style.setProperty('--pos', v + '%'); }
  Array.prototype.forEach.call(document.querySelectorAll('.cmp'), function (cmp) {
    var champ = cmp.querySelector('input[type="range"]'), grip = cmp.querySelector('.grip');
    if (!champ || !grip) return;
    reglerCmp(cmp, champ.value);
    champ.addEventListener('input', function () { reglerCmp(cmp, champ.value); });
    function deplacer(e) {
      var r = cmp.getBoundingClientRect();
      if (!r.width) return;
      var v = Math.max(0, Math.min(100, Math.round((e.clientX - r.left) / r.width * 100)));
      champ.value = v; reglerCmp(cmp, v);
    }
    grip.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      champ.focus({ preventScroll: true });
      try { grip.setPointerCapture(e.pointerId); } catch (x) {}
      grip.dataset.drag = '1'; deplacer(e);
    });
    grip.addEventListener('pointermove', function (e) { if (grip.dataset.drag) deplacer(e); });
    function lacher() { delete grip.dataset.drag; }
    grip.addEventListener('pointerup', lacher);
    grip.addEventListener('pointercancel', lacher);
    grip.addEventListener('lostpointercapture', lacher);
  });

  if (rail) {
    var fiches = rail.children, ctl = $('real-ctl'), segsR = $('real-segs'), numR = $('real-num');
    var bPrev = $('real-prev'), bNext = $('real-next'), nF = fiches.length, tick = 0;
    var reduit = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    for (var q = 0; q < nF; q++) segsR.appendChild(document.createElement('span'));
    function majRail() {
      tick = 0;
      var g = rail.scrollLeft, d = g + rail.clientWidth, premier = -1, dernier = -1;
      for (var i = 0; i < nF; i++) {
        var f = fiches[i], visible = f.offsetLeft >= g - 4 && f.offsetLeft + f.offsetWidth <= d + 4;
        segsR.children[i].className = visible ? 'on' : '';
        if (visible) { if (premier < 0) premier = i; dernier = i; }
      }
      if (premier < 0) premier = dernier = Math.min(nF - 1, Math.round(g / ((fiches[1] ? fiches[1].offsetLeft : rail.clientWidth) - fiches[0].offsetLeft)));
      numR.textContent = (premier === dernier ? (premier + 1) : (premier + 1) + '–' + (dernier + 1)) + ' / ' + nF;
      bPrev.setAttribute('aria-disabled', g <= 4 ? 'true' : 'false');
      bNext.setAttribute('aria-disabled', d >= rail.scrollWidth - 4 ? 'true' : 'false');
    }
    function pas(sens) {
      var pasPx = fiches[1] ? fiches[1].offsetLeft - fiches[0].offsetLeft : rail.clientWidth;
      rail.scrollBy({ left: sens * pasPx, behavior: reduit ? 'auto' : 'smooth' });
    }
    bPrev.addEventListener('click', function () { if (bPrev.getAttribute('aria-disabled') !== 'true') pas(-1); });
    bNext.addEventListener('click', function () { if (bNext.getAttribute('aria-disabled') !== 'true') pas(1); });
    rail.addEventListener('scroll', function () { if (!tick) tick = requestAnimationFrame(majRail); }, { passive: true });
    window.addEventListener('resize', majRail);
    if (ctl) ctl.hidden = false;
    majRail();
  }
  /* ---- formulaire de devis ----
     TODO (décision du patron) : brancher un vrai envoi. Tant que ce n'est pas fait, le formulaire
     n'envoie RIEN et le dit honnêtement (message #sent) ; ne jamais afficher « Merci, c'est envoyé » sans envoi réel. */
  var champs = [
    { id: 'f-nom', err: 'e-nom', msg: 'Erreur : indiquez votre nom.', ok: function (v) { return v.trim().length > 0; } },
    { id: 'f-tel', err: 'e-tel', msg: 'Erreur : indiquez un numéro de téléphone valide.', ok: function (v) {
      return /^[0-9 +().\-]+$/.test(v.trim()) && v.replace(/\D/g, '').length >= 8; } }
  ];
  function montrer(c, mauvais) {
    var i = $(c.id), e = $(c.err);
    if (!i || !e) return;
    if (mauvais) i.setAttribute('aria-invalid', 'true'); else i.removeAttribute('aria-invalid');
    e.textContent = mauvais ? c.msg : '';
    e.hidden = !mauvais;
  }
  champs.forEach(function (c) {
    var i = $(c.id);
    if (i) i.addEventListener('input', function () { if (i.getAttribute('aria-invalid')) montrer(c, !c.ok(i.value)); });
  });
  if (el.form) el.form.addEventListener('submit', function (e) {
    e.preventDefault();
    var premier = null;
    champs.forEach(function (c) {
      var i = $(c.id), mauvais = !!i && !c.ok(i.value);
      montrer(c, mauvais);
      if (mauvais && !premier) premier = i;
    });
    if (premier) { if (el.sent) el.sent.hidden = true; premier.focus(); return; }
    if (el.sent) { el.sent.hidden = false; el.sent.focus(); }
  });

  render();
  P.start();
})();
