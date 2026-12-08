/*
  Sections shared by Home and About: the scroll line and the recommendations deck.
  No libraries. The FAQ is plain <details>, so it needs nothing here.
*/
(function () {
  'use strict';
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var NS = 'http://www.w3.org/2000/svg';
  document.documentElement.classList.add('tm-js');

  /* ---------- Scroll line ----------
     A brush stroke through an anchor in each step, drawn as you scroll from when the map's
     top reaches 75% of the screen to when its bottom reaches 60%. A white copy of the steps
     shows through a mask shaped like the drawn part, so text reads white over the orange. */
  function initMap(map) {
    var svg = map.querySelector('.tm-map__line');
    var draw = map.querySelector('.tm-map__path');
    var list = map.querySelector('.tm-map__list');
    if (!svg || !draw || !list) return;
    var nodes = Array.prototype.slice.call(list.querySelectorAll('.tm-map__node'));

    var id = 'tm-brush-' + Math.random().toString(36).slice(2, 8);
    var defs = document.createElementNS(NS, 'defs');
    defs.innerHTML = '<filter id="' + id + '" x="-5%" y="-5%" width="110%" height="110%"><feTurbulence type="fractalNoise" baseFrequency="0.03 0.08" numOctaves="2" seed="7" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="10" xChannelSelector="R" yChannelSelector="G"/></filter>';
    svg.insertBefore(defs, svg.firstChild);
    draw.setAttribute('filter', 'url(#' + id + ')');

    var light = list.cloneNode(true);
    light.classList.add('tm-map__list--light');
    light.setAttribute('aria-hidden', 'true');
    Array.prototype.forEach.call(light.querySelectorAll('[id]'), function (e) { e.removeAttribute('id'); });
    Array.prototype.forEach.call(light.querySelectorAll('[data-map-dot]'), function (e) { e.removeAttribute('data-map-dot'); });
    map.appendChild(light);
    var lightNodes = Array.prototype.slice.call(light.querySelectorAll('.tm-map__node'));

    var len = 0, marks = [], maskD = '', maskW = 0, maskH = 0, lastDrawn = -1;

    function setMask(drawn) {
      if (!maskD) return;
      var sw = parseFloat(getComputedStyle(draw).strokeWidth) || 68;
      var m = '<svg xmlns="' + NS + '" width="' + maskW + '" height="' + maskH + '" viewBox="0 0 ' + maskW + ' ' + maskH + '"><path d="' + maskD + '" fill="none" stroke="#fff" stroke-width="' + sw + '" stroke-dasharray="' + len + '" stroke-dashoffset="' + Math.max(0, len - drawn) + '"/></svg>';
      var url = 'url("data:image/svg+xml,' + encodeURIComponent(m) + '")';
      light.style.maskImage = url;
      light.style.webkitMaskImage = url;
      light.style.maskSize = light.style.webkitMaskSize = maskW + 'px ' + maskH + 'px';
    }

    function render(drawn) {
      if (Math.abs(drawn - lastDrawn) < .5) return;
      lastDrawn = drawn;
      draw.style.strokeDashoffset = String(Math.max(0, len - drawn));
      nodes.forEach(function (n, i) { n.classList.toggle('is-reached', drawn > 0 && drawn >= (marks[i] || 0) - 2); });
      setMask(drawn);
    }

    function progress() {
      var r = map.getBoundingClientRect();
      var vh = window.innerHeight;
      var p = (vh * .75 - r.top) / (vh * .15 + r.height);
      return Math.min(1, Math.max(0, p));
    }

    function build() {
      var box = map.getBoundingClientRect();
      var pts = Array.prototype.map.call(list.querySelectorAll('[data-map-dot]'), function (d) {
        var r = d.getBoundingClientRect();
        return { x: r.left - box.left + r.width / 2, y: r.top - box.top + r.height / 2 };
      });
      if (pts.length < 2) return;
      svg.setAttribute('viewBox', '0 0 ' + box.width + ' ' + box.height);
      var probe = document.createElementNS(NS, 'path');
      svg.appendChild(probe);
      var d = 'M ' + pts[0].x + ' ' + pts[0].y;
      marks = [0];
      for (var i = 1; i < pts.length; i++) {
        var a = pts[i - 1], b = pts[i], bend = (b.y - a.y) * .5;
        d += ' C ' + a.x + ' ' + (a.y + bend) + ', ' + b.x + ' ' + (b.y - bend) + ', ' + b.x + ' ' + b.y;
        probe.setAttribute('d', d);
        marks.push(probe.getTotalLength());
      }
      probe.remove();
      // After the last step the line sweeps out off the nearer side of the screen.
      var last = pts[pts.length - 1];
      var toLeft = last.x < box.width / 2;
      var exitX = toLeft ? -box.left - 60 : window.innerWidth - box.left + 60;
      d += ' C ' + last.x + ' ' + (last.y + 120) + ', ' + (toLeft ? last.x * .4 : last.x + (box.width - last.x) * .6) + ' ' + (last.y + 170) + ', ' + exitX + ' ' + (last.y + 170);
      draw.setAttribute('d', d);
      maskD = d; maskW = box.width; maskH = box.height;
      len = draw.getTotalLength();
      draw.style.strokeDasharray = String(len);
      lastDrawn = -1;
      render(reduce ? len : len * progress());
    }

    build();
    var raf = 0;
    function onScroll() {
      if (reduce || raf) return;
      raf = requestAnimationFrame(function () { raf = 0; render(len * progress()); });
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    var rt = 0;
    new ResizeObserver(function () {
      cancelAnimationFrame(rt);
      rt = requestAnimationFrame(build);
    }).observe(map);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(build);

    // Each step's text rises in as you reach it (the white copy follows).
    if (reduce || !('IntersectionObserver' in window)) {
      nodes.concat(lightNodes).forEach(function (n) { n.classList.add('is-in'); });
      return;
    }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        var i = nodes.indexOf(e.target);
        e.target.classList.add('is-in');
        if (lightNodes[i]) lightNodes[i].classList.add('is-in');
        io.unobserve(e.target);
      });
    }, { rootMargin: '0px 0px -25% 0px' });
    nodes.forEach(function (n) { io.observe(n); });
  }

  /* ---------- Recommendations deck ----------
     The front card flies off and goes to the back. Buttons, arrow keys and a swipe all move it. */
  function initDeck(deck) {
    var order = Array.prototype.slice.call(deck.querySelectorAll('[data-card]'));
    var all = order.slice();
    var dots = Array.prototype.slice.call(deck.querySelectorAll('.tm-deck__dots li'));
    var rots = [0, 3.5, -4];
    var status = deck.querySelector('[data-deck-status]');
    var busy = false, moved = false;

    function layout() {
      order.forEach(function (card, i) {
        var p = Math.min(i, 2);
        card.style.setProperty('--pos', String(p));
        card.style.setProperty('--rot', rots[p] + 'deg');
        card.style.zIndex = String(10 - i);
        if (i > 0) card.setAttribute('inert', ''); else card.removeAttribute('inert');
        card.setAttribute('aria-hidden', i > 0 ? 'true' : 'false');
      });
      var front = all.indexOf(order[0]);
      dots.forEach(function (d, i) { d.classList.toggle('is-on', i === front); });
      if (status && moved) {
        var c = order[0].querySelector('cite');
        status.textContent = 'Recommendation ' + (front + 1) + ' of ' + all.length + ': ' + (c ? c.textContent : '');
      }
    }
    function next() {
      if (busy) return;
      busy = true;
      var top = order[0];
      top.classList.add('is-out');
      setTimeout(function () {
        order = order.slice(1).concat(top);
        top.classList.remove('is-out');
        moved = true;
        layout();
        busy = false;
      }, reduce ? 0 : 380);
    }
    function prev() {
      if (busy) return;
      var last = order[order.length - 1];
      last.classList.add('is-in');
      order = [last].concat(order.slice(0, -1));
      moved = true;
      layout();
      requestAnimationFrame(function () { requestAnimationFrame(function () { last.classList.remove('is-in'); }); });
    }
    var nb = deck.querySelector('[data-deck-next]'), pb = deck.querySelector('[data-deck-prev]');
    if (nb) nb.addEventListener('click', next);
    if (pb) pb.addEventListener('click', prev);
    deck.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); next(); }
      if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); prev(); }
    });
    var sx = 0, sy = 0, dragging = false;
    deck.addEventListener('pointerdown', function (e) {
      if (e.target.closest('button')) return;
      dragging = true; sx = e.clientX; sy = e.clientY;
    });
    window.addEventListener('pointerup', function (e) {
      if (!dragging) return;
      dragging = false;
      // On touch only a sideways swipe counts: a vertical one is the page scrolling.
      var dx = Math.abs(e.clientX - sx), dy = Math.abs(e.clientY - sy);
      if (dx > 60 || (e.pointerType === 'mouse' && dy > 60)) next();
    });
    // When the browser takes over a touch to scroll, it sends pointercancel instead of pointerup.
    window.addEventListener('pointercancel', function () { dragging = false; });
    layout();
  }

  function init() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-map]'), initMap);
    Array.prototype.forEach.call(document.querySelectorAll('[data-deck]'), initDeck);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
