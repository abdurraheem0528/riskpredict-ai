// Mobile menu toggle
const mobileToggle = document.getElementById('mobileToggle');
const mobileMenu = document.getElementById('mobileMenu');

if (mobileToggle && mobileMenu) {
  mobileToggle.addEventListener('click', () => {
    const open = mobileMenu.hidden;
    mobileMenu.hidden = !open;
    mobileToggle.setAttribute('aria-expanded', String(open));
  });
}

// Interactive map risk pins -> update white Supplier Risk Score card
const pins = document.querySelectorAll('.map-pin');
const cardSupplier = document.getElementById('cardSupplier');
const cardMeta = document.getElementById('cardMeta');
const cardScore = document.getElementById('cardScore');
const cardLevel = document.getElementById('cardLevel');
const cardDot = document.getElementById('cardDot');
const cardBar = document.getElementById('cardBar');

function attachPulse(pin, color) {
  document.querySelectorAll('.pulse-ring').forEach((el) => el.remove());
  ['', 'delay-1', 'delay-2'].forEach((delay) => {
    const ring = document.createElement('span');
    ring.className = delay ? `pulse-ring ${delay}` : 'pulse-ring';
    ring.style.borderColor = color;
    pin.prepend(ring);
  });
}

pins.forEach((pin) => {
  pin.addEventListener('click', () => {
    pins.forEach((p) => p.classList.remove('active'));
    pin.classList.add('active');

    const score = Number(pin.dataset.score);
    const color = pin.dataset.color || '#F25430';
    attachPulse(pin, color);

    if (cardSupplier) cardSupplier.textContent = pin.dataset.supplier || '';
    if (cardMeta) cardMeta.textContent = pin.dataset.meta || '';
    if (cardScore) cardScore.textContent = String(score);
    if (cardLevel) cardLevel.textContent = pin.dataset.level || '';
    if (cardDot) cardDot.style.backgroundColor = color;
    if (cardBar) {
      cardBar.style.width = `${score}%`;
      cardBar.style.backgroundColor = color;
    }
  });
});

// Lightweight modal for demo / video / status previews
const modal = document.getElementById('modal');
const modalTitle = document.getElementById('modalTitle');
const modalBody = document.getElementById('modalBody');
const closeModalBtn = document.getElementById('closeModal');
const dismissModalBtn = document.getElementById('dismissModal');

const MODAL_COPY = {
  demo: {
    title: 'Book a demo',
    body: 'Connect this button to your booking link (Calendly / Cal.com) or RiskPredict AI onboarding URL.',
  },
  expert: {
    title: 'Talk to an expert',
    body: 'Connect this CTA to your scheduling link, contact form, or direct RiskPredict AI sign-up flow.',
  },
  video: {
    title: 'Product Walkthrough Video',
    body: 'Embed your RiskPredict AI product demo video (YouTube, Loom, or MP4) inside this player modal.',
  },
  status: {
    title: 'RiskPredict AI Live Feeds',
    body: 'Monitoring global supply-chain, sanctions, maritime chokepoint, trade policy, hazard, and cyber risk feeds.',
  },
};

function closeModal() {
  if (modal) modal.hidden = true;
}

document.querySelectorAll('[data-modal]').forEach((trigger) => {
  trigger.addEventListener('click', (e) => {
    e.preventDefault();
    const key = trigger.getAttribute('data-modal');
    const copy = MODAL_COPY[key];
    if (!copy || !modal || !modalTitle || !modalBody) return;
    modalTitle.textContent = copy.title;
    modalBody.textContent = copy.body;
    modal.hidden = false;
  });
});

if (closeModalBtn) closeModalBtn.addEventListener('click', closeModal);
if (dismissModalBtn) dismissModalBtn.addEventListener('click', closeModal);
if (modal) {
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeModal();
});
