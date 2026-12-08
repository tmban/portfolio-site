/* Footer: CONTACT grows with scroll, capped so it fits the screen. Same as Home and About. */
(function () {
  var body = document.getElementById('footerBody');
  var el = document.querySelector('.footer__contact');
  if (!body || !el) return;
  var MIN_VW = 5, MAX_VW = 26, max = 9999;
  function measure() {
    var prev = el.style.fontSize, w = 0;
    el.style.fontSize = '200px';
    try { var r = document.createRange(); r.selectNodeContents(el); w = r.getBoundingClientRect().width; } catch (e) {}
    el.style.fontSize = prev;
    var ratio = (w / 200) || 4.2;
    max = (innerWidth - innerWidth * 0.08) / ratio;
  }
  function update() {
    var p = Math.max(0, Math.min(1, 1 - body.getBoundingClientRect().top / innerHeight));
    var eased = p * p * (3 - 2 * p);
    el.style.fontSize = Math.min((MIN_VW + eased * (MAX_VW - MIN_VW)) / 100 * innerWidth, max) + 'px';
  }
  var ticking = false;
  addEventListener('scroll', function () { if (!ticking) { ticking = true; requestAnimationFrame(function () { update(); ticking = false; }); } }, { passive: true });
  addEventListener('resize', function () { measure(); update(); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { measure(); update(); });
  measure(); update();
})();
