// RiskPredict landing page (/welcome/). A classic deferred script: the Content-Security-Policy
// allows no inline script. Everything here is progressive: without it the page reads fine,
// the hero shows its last frame and every panel is reachable.
/* global document, window, IntersectionObserver, requestAnimationFrame */
(function () {
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Header border once the page scrolls, and the small-screen menu
  var top = document.querySelector('.top');
  var onScroll = function () { top.classList.toggle('is-stuck', window.scrollY > 8); };
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  var menu = document.querySelector('.menu');
  var nav = document.getElementById('nav');
  var setMenu = function (open) {
    menu.setAttribute('aria-expanded', String(open));
    nav.classList.toggle('is-open', open);
  };
  menu.addEventListener('click', function () { setMenu(menu.getAttribute('aria-expanded') !== 'true'); });
  nav.addEventListener('click', function (e) { if (e.target.closest('a')) setMenu(false); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') setMenu(false); });

  // Hero story: the headline is typed, the second line is corrected, the risk card arrives
  var story = document.querySelector('.story');
  var typed = story ? story.querySelectorAll('.typed') : [];
  var timers = [];
  var wait = function (ms) { return new Promise(function (r) { timers.push(setTimeout(r, ms)); }); };
  var type = function (el, speed) {
    var text = el.getAttribute('data-text');
    var i = 0;
    return new Promise(function (done) {
      var step = function () {
        el.textContent = text.slice(0, ++i);
        if (i < text.length) timers.push(setTimeout(step, speed + Math.random() * speed * 0.6));
        else done();
      };
      step();
    });
  };
  var byClass = function (c) { return story.querySelector('.' + c); };
  var finalFrame = function () {
    typed.forEach(function (el) { el.textContent = el.getAttribute('data-text'); });
    byClass('old').style.display = 'none';
    story.classList.add('is-storm', 'is-hit', 'is-card');
  };
  var reset = function () {
    typed.forEach(function (el) { el.textContent = ''; });
    byClass('old').style.display = '';
    story.classList.remove('is-storm', 'is-hit', 'is-struck', 'is-card');
  };
  var running = false;
  var play = async function () {
    if (running) return;
    running = true;
    while (running) {
      reset();
      await wait(500);
      story.classList.add('is-storm');
      await type(byClass('l1').querySelector('.typed'), 34);
      await wait(700);
      await type(byClass('old'), 38);
      await type(byClass('rest'), 30);
      await wait(900);
      story.classList.add('is-struck');
      await wait(900);
      byClass('old').style.display = 'none';
      await type(byClass('new'), 42);
      story.classList.add('is-hit');
      await wait(700);
      story.classList.add('is-card');
      await wait(6500);
    }
  };
  var stop = function () {
    running = false;
    timers.forEach(clearTimeout);
    timers = [];
  };
  if (story) {
    if (reduced || !('IntersectionObserver' in window)) finalFrame();
    else {
      new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting) play();
          else { stop(); finalFrame(); }
        });
      }, { threshold: 0.25 }).observe(story);
    }
  }

  // Source marquee: a second copy of the list makes the loop seamless
  document.querySelectorAll('[data-marquee] .marquee-track').forEach(function (track) {
    Array.prototype.slice.call(track.children).forEach(function (li) {
      var copy = li.cloneNode(true);
      copy.setAttribute('aria-hidden', 'true');
      track.appendChild(copy);
    });
  });

  // Numbers count up once, when the band comes into view
  var nums = document.querySelectorAll('[data-count]');
  if (nums.length && !reduced && 'IntersectionObserver' in window) {
    var countUp = function (el) {
      var end = Number(el.getAttribute('data-count'));
      var t0 = null;
      var tick = function (t) {
        if (t0 === null) t0 = t;
        var p = Math.min(1, (t - t0) / 1400);
        el.textContent = String(Math.round(end * (1 - Math.pow(1 - p, 3))));
        if (p < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    };
    var seen = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        seen.unobserve(en.target);
        countUp(en.target);
      });
    }, { threshold: 0.6 });
    nums.forEach(function (el) { el.textContent = '0'; seen.observe(el); });
  }

  // Roles: the highlighted card follows the pointer and keyboard focus
  document.querySelectorAll('[data-roles]').forEach(function (group) {
    var roles = group.querySelectorAll('.role');
    var activate = function (r) { roles.forEach(function (x) { x.classList.toggle('is-active', x === r); }); };
    roles.forEach(function (r) {
      r.addEventListener('mouseenter', function () { activate(r); });
      r.addEventListener('focus', function () { activate(r); });
    });
  });

  // Industry tabs (arrow keys move between tabs, as the ARIA tabs pattern expects)
  document.querySelectorAll('[data-tabs]').forEach(function (box) {
    var tabs = Array.prototype.slice.call(box.querySelectorAll('[role="tab"]'));
    var select = function (tab, focus) {
      tabs.forEach(function (t) {
        var on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        var panel = document.getElementById(t.getAttribute('aria-controls'));
        panel.hidden = !on;
        panel.classList.toggle('is-in', on && !reduced);
      });
      if (focus) tab.focus();
    };
    tabs.forEach(function (t, i) {
      t.addEventListener('click', function () { select(t, false); });
      t.addEventListener('keydown', function (e) {
        var n = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
        if (!n) return;
        e.preventDefault();
        select(tabs[(i + n + tabs.length) % tabs.length], true);
      });
    });
  });

  // Capability slider: arrows and dots scroll the track one card at a time
  var track = document.querySelector('[data-slider] .slides');
  var dotsBox = document.querySelector('[data-dots]');
  if (track && dotsBox) {
    var slides = track.querySelectorAll('.slide');
    var stepWidth = function () { return slides[0].getBoundingClientRect().width + 20; };
    var dots = [];
    slides.forEach(function (s, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('aria-label', 'Go to ' + s.querySelector('h3').textContent);
      b.addEventListener('click', function () { track.scrollTo({ left: i * stepWidth(), behavior: reduced ? 'auto' : 'smooth' }); });
      dotsBox.appendChild(b);
      dots.push(b);
    });
    var prev = document.querySelector('[data-slide="-1"]');
    var next = document.querySelector('[data-slide="1"]');
    var sync = function () {
      var i = Math.round(track.scrollLeft / stepWidth());
      dots.forEach(function (d, k) { d.setAttribute('aria-current', String(k === i)); });
      prev.disabled = track.scrollLeft < 4;
      next.disabled = track.scrollLeft + track.clientWidth >= track.scrollWidth - 4;
    };
    [prev, next].forEach(function (b) {
      b.addEventListener('click', function () {
        track.scrollBy({ left: Number(b.getAttribute('data-slide')) * stepWidth(), behavior: reduced ? 'auto' : 'smooth' });
      });
    });
    track.addEventListener('scroll', function () { requestAnimationFrame(sync); }, { passive: true });
    window.addEventListener('resize', sync);
    sync();
  }
})();
