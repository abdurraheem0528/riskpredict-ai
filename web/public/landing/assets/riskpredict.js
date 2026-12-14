(() => {
  'use strict';
  const $ = (s, root = document) => root.querySelector(s);
  const all = (s, root = document) => [...root.querySelectorAll(s)];
  const html = document.documentElement;
  const es = html.lang === 'es';
  const reduced = matchMedia('(prefers-reduced-motion:reduce)');
  const bar = $('#masthead'),
    menuButton = $('#menu-toggle'),
    mobile = $('#mobile-menu');
  const brandZones = all('[data-nav-on-dark]');
  let dropdown = null,
    timer;
  const desktop = matchMedia('(min-width:768px)');
  const expanders = all('.expanded-actions', bar);
  const wordmark = $('.wordmark', bar),
    shortcut = $('.compact-action', bar);
  function syncHeader() {
    const offset = desktop.matches ? Math.max(0, scrollY) : 0;
    const opacity = Math.max(0, 1 - offset / 30);
    const colored = brandZones.some((el) => {
      const box = el.getBoundingClientRect();
      return box.top <= 36 && box.bottom > 36;
    });
    wordmark.style.opacity = opacity;
    expanders.forEach((el) => {
      el.style.opacity = opacity;
      el.style.transform = 'translateY(-' + Math.min(80, offset) + 'px)';
      el.inert = !opacity;
    });
    const compact = offset > innerHeight;
    bar.classList.toggle('compact', compact);
    bar.classList.toggle('on-color', colored);
    shortcut.inert = !compact;
    if (!opacity) hideDropdown();
    else if (dropdown) placeDropdown();
  }
  function hideDropdown() {
    clearTimeout(timer);
    if (!dropdown) return;
    dropdown.button.setAttribute('aria-expanded', 'false');
    dropdown.panel.hidden = true;
    dropdown = null;
  }
  function placeDropdown() {
    if (!dropdown) return;
    const { button, panel } = dropdown,
      box = button.getBoundingClientRect();
    panel.style.top = box.bottom + 8 + 'px';
    panel.style.left =
      Math.max(
        10,
        Math.min(
          html.clientWidth - panel.offsetWidth - 10,
          box.left + box.width / 2 - panel.offsetWidth / 2,
        ),
      ) + 'px';
  }
  function openDropdown(button) {
    hideDropdown();
    const panel = $('#' + button.getAttribute('aria-controls'));
    button.setAttribute('aria-expanded', 'true');
    panel.hidden = false;
    dropdown = { button, panel };
    placeDropdown();
  }
  function deferHide() {
    clearTimeout(timer);
    timer = setTimeout(hideDropdown, 140);
  }
  all('[data-dropdown]', bar).forEach((button) => {
    const panel = $('#' + button.getAttribute('aria-controls'));
    button.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'mouse') {
        clearTimeout(timer);
        timer = setTimeout(() => openDropdown(button), dropdown ? 20 : 150);
      }
    });
    button.addEventListener('click', (event) => {
      if (dropdown?.button === button && dropdown.pinned) hideDropdown();
      else {
        openDropdown(button);
        dropdown.pinned = true;
        if (event.detail === 0) $('a', panel)?.focus();
      }
    });
    button.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        openDropdown(button);
        $('a', panel).focus();
      }
    });
    button.addEventListener('pointerleave', deferHide);
    panel.addEventListener('pointerenter', () => clearTimeout(timer));
    panel.addEventListener('pointerleave', deferHide);
    panel.addEventListener('keydown', (e) => {
      if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
      e.preventDefault();
      const links = all('a', panel);
      links[
        (links.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1) + links.length) %
          links.length
      ].focus();
    });
  });
  $('#mode-toggle').addEventListener('click', () => {
    const mode = html.dataset.mode === 'dark' ? 'light' : 'dark';
    html.dataset.mode = html.style.colorScheme = mode;
    try {
      localStorage.setItem('riskpredict-mode', mode);
    } catch {
      // The current theme still works when browser storage is unavailable.
    }
  });
  const mobileMain = $('#mobile-main');
  function mobileView(which) {
    mobileMain.inert = !!which;
    all('.mobile-sheet').forEach((el) => (el.hidden = el.id !== 'mobile-' + which));
  }
  function toggleMobile(open) {
    mobile.hidden = !open;
    mobileView(null);
    document.body.classList.toggle('menu-open', open);
    menuButton.setAttribute('aria-expanded', String(open));
    menuButton.setAttribute('aria-label', open ? (es ? 'Cerrar' : 'Close') : es ? 'Menú' : 'Menu');
    $('main').inert = open;
    $('footer').inert = open;
    if (!open) menuButton.focus({ preventScroll: true });
  }
  menuButton.addEventListener('click', () => toggleMobile(mobile.hidden));
  all('[data-next]').forEach((button) =>
    button.addEventListener('click', () => mobileView(button.dataset.next)),
  );
  all('.mobile-sheet button').forEach((button) =>
    button.addEventListener('click', () => mobileView(null)),
  );
  const langMenu = $('#language-menu'),
    langButton = $('#language-toggle');
  function toggleLang(visible) {
    langMenu.hidden = !visible;
    langButton.setAttribute('aria-expanded', String(visible));
    if (!visible) return;
    const box = langButton.getBoundingClientRect();
    langMenu.style.left = Math.max(8, box.right - langMenu.offsetWidth) + 'px';
    langMenu.style.top =
      (box.top > langMenu.offsetHeight + 8 ? box.top - 8 - langMenu.offsetHeight : box.bottom + 8) +
      'px';
    $('[aria-checked=true]', langMenu)?.focus({ preventScroll: true });
  }
  langButton.addEventListener('click', () => toggleLang(langMenu.hidden));
  all('[role=menuitemradio]', langMenu).forEach((el) => {
    el.addEventListener('click', () => {
      if (el.dataset.href !== '#')
        location.assign(el.dataset.href + location.search + location.hash);
      toggleLang(false);
    });
    el.addEventListener('keydown', (e) => {
      if (['Enter', ' '].includes(e.key)) {
        e.preventDefault();
        el.click();
      }
      if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
        e.preventDefault();
        (el.nextElementSibling || el.previousElementSibling)?.focus();
      }
    });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (dropdown) {
      dropdown.button.focus();
      hideDropdown();
    }
    if (!mobile.hidden) toggleMobile(false);
    if (!langMenu.hidden) {
      toggleLang(false);
      langButton.focus();
    }
  });
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('.nav-popover,[data-dropdown]')) hideDropdown();
    if (!e.target.closest('#language-toggle,#language-menu')) toggleLang(false);
  });
  window.addEventListener(
    'scroll',
    () => {
      syncHeader();
      if (!langMenu.hidden) toggleLang(false);
    },
    { passive: true },
  );
  window.addEventListener('resize', () => {
    if (innerWidth >= 768 && !mobile.hidden) toggleMobile(false);
    placeDropdown();
    syncHeader();
  });
  syncHeader();

  // Select the example to show in the carousel.
  const topics = all('#examples nav button');
  if (topics.length) {
    const scroller = $('#examples nav');
    const states = topics.slice(0, 2).map((b) => [b.className, b.firstElementChild.className]);
    const story = $('.story');
    let selected = 0,
      interval;
    function select(index) {
      selected = index;
      topics.forEach((button, i) => {
        const active = index === i;
        button.setAttribute('aria-pressed', String(active));
        [button.className, button.firstElementChild.className] = states[active ? 0 : 1];
      });
      const button = topics[index];
      const x = button.getBoundingClientRect().left - scroller.getBoundingClientRect().left;
      scroller.scrollTo({
        left: scroller.scrollLeft + x - 24,
        behavior: reduced.matches ? 'instant' : 'smooth',
      });
      story.replaceChildren($('#story-' + index).content.cloneNode(true));
      if (!reduced.matches) story.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320 });
    }
    function pause() {
      clearInterval(interval);
    }
    function play() {
      pause();
      if (!reduced.matches && !document.hidden)
        interval = setInterval(() => select((selected + 1) % topics.length), 5000);
    }
    topics.forEach((b, i) =>
      b.addEventListener('click', () => {
        select(i);
        play();
      }),
    );
    story.addEventListener('pointerenter', pause);
    story.addEventListener('pointerleave', play);
    scroller.addEventListener('pointerenter', pause);
    scroller.addEventListener('pointerleave', play);
    document.addEventListener('visibilitychange', play);
    reduced.addEventListener('change', play);
    play();

    const note = $('.release-note');
    const messages = JSON.parse(note.dataset.messages);
    let current = 0;
    setInterval(() => {
      if (document.hidden || reduced.matches) return;
      current = (current + 1) % messages.length;
      note.textContent = messages[current];
      note.animate(
        [
          { opacity: 0, filter: 'blur(5px)', transform: 'translateY(10px)' },
          { opacity: 1, filter: 'blur(0)', transform: 'translateY(0)' },
        ],
        { duration: 350 },
      );
    }, 3000);
  }

  const tabs = all('#sources [role=tab]');
  if (tabs.length) {
    const indicator = $('#sources [role=tablist] > [role=presentation]');
    function choose(index) {
      tabs.forEach((tab, i) => {
        tab.setAttribute('aria-selected', String(i === index));
        tab.toggleAttribute('data-active', i === index);
        tab.tabIndex = i === index ? 0 : -1;
      });
      all('[data-method]').forEach((el) => (el.hidden = Number(el.dataset.method) !== index));
      indicator.hidden = false;
      const tab = tabs[index];
      for (const [name, value] of Object.entries({
        left: tab.offsetLeft,
        top: tab.offsetTop,
        width: tab.getBoundingClientRect().width,
        height: tab.offsetHeight,
      })) {
        indicator.style.setProperty('--active-tab-' + name, value + 'px');
      }
    }
    tabs.forEach((tab, i) => {
      tab.addEventListener('click', () => choose(i));
      tab.addEventListener('keydown', (e) => {
        if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
          e.preventDefault();
          choose(1 - i);
          tabs[1 - i].focus();
        }
      });
    });
    choose(0);
    const update = () => choose(tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true'));
    document.fonts.ready.then(update);
    new ResizeObserver(update).observe(tabs[0].parentElement);
  }
  all('#faq button').forEach((b) => {
    const panel = document.getElementById(b.getAttribute('aria-controls'));
    b.addEventListener('click', () => {
      const opening = b.getAttribute('aria-expanded') !== 'true';
      b.setAttribute('aria-expanded', String(opening));
      b.toggleAttribute('data-panel-open', opening);
      panel.getAnimations().forEach((anim) => anim.cancel());
      panel.hidden = false;
      const steps = [
        { height: '0px', opacity: 0 },
        { height: panel.scrollHeight + 'px', opacity: 1 },
      ];
      const anim = panel.animate(opening ? steps : steps.reverse(), {
        duration: reduced.matches ? 0 : 150,
        easing: 'ease-out',
      });
      anim.onfinish = () => (panel.hidden = !opening);
    });
  });

  all('a[href^="#"]').forEach((a) =>
    a.addEventListener('click', () => {
      if (!mobile.hidden) toggleMobile(false);
      hideDropdown();
      if (a.dataset.import !== undefined) tabs[Number(a.dataset.import)].click();
      if (a.dataset.question !== undefined) {
        const q = $('#question-' + a.dataset.question);
        if (q.getAttribute('aria-expanded') !== 'true') q.click();
      }
    }),
  );
})();
