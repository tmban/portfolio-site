/* Halden, view-only homepage for the Vault: the scroll reveals, the mega menus and the
   mobile menu, rebuilt without the app. Links go nowhere on purpose. */
(function () {
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  var swap = function (el, off, on, show) {
    off.forEach(function (c) { el.classList.toggle(c, !show); });
    on.forEach(function (c) { el.classList.toggle(c, show); });
  };

  // Sections fade up as they come into view
  var reveals = $$('.reveal');
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) { e.target.classList.add('is-visible'); io.unobserve(e.target); }
      });
    }, { threshold: 0.12 });
    reveals.forEach(function (el) { io.observe(el); });
  } else {
    reveals.forEach(function (el) { el.classList.add('is-visible'); });
  }

  // Desktop mega menus: open on hover or click, close when the pointer leaves the header
  var header = document.querySelector('[data-hl-header]');
  if (header) {
    var buttons = $$('nav > button', header);
    var panels = $$(':scope > div.absolute', header);
    var dim = $$('div.fixed').filter(function (d) { return d.className.indexOf('bg-charcoal/50') > -1; })[0];
    var open = -1;
    var set = function (i) {
      open = i;
      panels.forEach(function (p, j) {
        swap(p, ['invisible', '-translate-y-2', 'opacity-0'], ['visible', 'translate-y-0', 'opacity-100'], j === i);
      });
      buttons.forEach(function (b, j) {
        b.setAttribute('aria-expanded', String(j === i));
        swap(b, ['text-cream'], ['text-accent-text'], j === i);
      });
      if (dim) swap(dim, ['pointer-events-none', 'opacity-0'], ['opacity-100'], i > -1);
    };
    buttons.forEach(function (b, i) {
      b.addEventListener('mouseenter', function () { set(i); });
      b.addEventListener('click', function () { set(open === i ? -1 : i); });
    });
    $$('nav > a', header).concat($$('[data-hl-close]', header)).forEach(function (a) {
      a.addEventListener('mouseenter', function () { set(-1); });
    });
    header.addEventListener('mouseleave', function () { set(-1); });
    if (dim) dim.addEventListener('mouseenter', function () { set(-1); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') set(-1); });
  }

  // Mobile menu and its accordions
  var mobile = document.querySelector('[data-hl-mobile]');
  var burger = header && header.querySelector('button[aria-label="Open menu"]');
  if (mobile && burger) {
    var show = function (on) {
      swap(mobile, ['invisible', 'opacity-0'], ['visible', 'opacity-100'], on);
      document.body.style.overflow = on ? 'hidden' : '';
    };
    burger.addEventListener('click', function () { show(true); });
    var close = mobile.querySelector('button[aria-label="Close menu"]');
    if (close) close.addEventListener('click', function () { show(false); });
    $$('div.border-b > button', mobile).forEach(function (b) {
      b.addEventListener('click', function () {
        var body = b.nextElementSibling;
        var on = b.getAttribute('aria-expanded') !== 'true';
        $$('div.border-b > button', mobile).forEach(function (o) {
          o.setAttribute('aria-expanded', 'false');
          swap(o.nextElementSibling, ['grid-rows-[1fr]', 'pb-5'], ['grid-rows-[0fr]'], true);
        });
        b.setAttribute('aria-expanded', String(on));
        swap(body, ['grid-rows-[0fr]'], ['grid-rows-[1fr]', 'pb-5'], on);
      });
    });
  }

  // "Explore Collection" scrolls to the collections
  $$('[data-scroll]').forEach(function (a) {
    a.addEventListener('click', function () {
      var t = document.querySelector(a.getAttribute('data-scroll'));
      if (t) t.scrollIntoView({ behavior: 'smooth' });
    });
  });
})();
