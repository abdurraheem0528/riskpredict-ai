// Populate Date of Birth Day & Year selects
const dobDay = document.getElementById('dobDay');
if (dobDay) {
  for (let d = 1; d <= 31; d++) {
    const o = document.createElement('option');
    o.value = String(d);
    o.textContent = String(d);
    dobDay.appendChild(o);
  }
}

const dobYear = document.getElementById('dobYear');
if (dobYear) {
  for (let y = 2010; y >= 1940; y--) {
    const o = document.createElement('option');
    o.value = String(y);
    o.textContent = String(y);
    dobYear.appendChild(o);
  }
}

let step = 0; // 0 = Google/Email auth, 1 = Personal, 2 = Business, 3 = Risk focus, 4 = Done
let isSignInMode = new URLSearchParams(window.location.search).get('mode') === 'signin';
let userEmail = '';

const sections = {
  0: document.getElementById('step0'),
  1: document.getElementById('step1'),
  2: document.getElementById('step2'),
  3: document.getElementById('step3'),
  4: document.getElementById('stepDone'),
};

const stagePill = document.getElementById('stagePill');
const signedOutLinks = document.getElementById('signedOutLinks');
const signedInLinks = document.getElementById('signedInLinks');
const signedInEmail = document.getElementById('signedInEmail');

function updateStepper() {
  document.querySelectorAll('#stepperList li').forEach((li) => {
    const n = Number(li.dataset.step);
    const dot = li.querySelector('.step-dot');
    li.classList.remove('active', 'done');
    if (step === n) {
      li.classList.add('active');
      if (dot) dot.textContent = String(n);
    } else if (step > n) {
      li.classList.add('done');
      if (dot) dot.textContent = '✓';
    } else {
      if (dot) dot.textContent = String(n);
    }
  });
}

function goTo(next) {
  step = next;
  Object.entries(sections).forEach(([k, el]) => {
    if (!el) return;
    const active = Number(k) === next;
    el.hidden = !active;
    if (active && typeof gsap !== 'undefined') {
      gsap.fromTo(el, { y: 14, opacity: 0 }, { y: 0, opacity: 1, duration: 0.42, ease: 'power3.out' });
    }
  });

  const labels = { 0: 'Account', 1: 'Step 1 of 3', 2: 'Step 2 of 3', 3: 'Step 3 of 3', 4: 'Ready' };
  if (stagePill) stagePill.textContent = labels[next];

  const signedIn = next >= 1 && next <= 3;
  if (signedOutLinks) signedOutLinks.hidden = signedIn;
  if (signedInLinks) signedInLinks.hidden = !signedIn;

  updateStepper();
}

// Step 0: Google or Email authentication
const authEmail = document.getElementById('authEmail');
const authPassword = document.getElementById('authPassword');
const authContinueBtn = document.getElementById('authContinueBtn');
const authHeading = document.getElementById('authHeading');
const authSub = document.getElementById('authSub');
const pwHint = document.getElementById('pwHint');
const toggleAuthMode = document.getElementById('toggleAuthMode');

function syncAuthMode() {
  if (authHeading) authHeading.textContent = isSignInMode ? 'Sign in to Aegis' : 'Get started with Aegis';
  if (authSub) {
    authSub.textContent = isSignInMode
      ? 'Welcome back. Sign in with Google or your email.'
      : 'Sign in with Google or your work email to set up your risk workspace.';
  }
  if (authPassword) authPassword.placeholder = isSignInMode ? 'Your password' : 'At least 12 characters';
  if (pwHint) pwHint.hidden = isSignInMode;
  if (toggleAuthMode) {
    toggleAuthMode.innerHTML = isSignInMode
      ? 'New to Aegis? <u>Create account</u>'
      : 'Already have an account? <u>Sign in</u>';
  }
  validateAuth();
}

function validateAuth() {
  if (!authEmail || !authPassword || !authContinueBtn) return;
  const okEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(authEmail.value.trim());
  const okPw = isSignInMode ? authPassword.value.length >= 1 : authPassword.value.length >= 12;
  authContinueBtn.disabled = !(okEmail && okPw);
}

if (authEmail) authEmail.addEventListener('input', validateAuth);
if (authPassword) authPassword.addEventListener('input', validateAuth);
if (toggleAuthMode) {
  toggleAuthMode.addEventListener('click', () => {
    isSignInMode = !isSignInMode;
    syncAuthMode();
  });
}

const googleBtn = document.getElementById('googleBtn');
if (googleBtn) {
  googleBtn.addEventListener('click', () => {
    // Wire to your OAuth endpoint when connected; advances to Personal details
    userEmail = 'you@company.com';
    if (signedInEmail) signedInEmail.textContent = userEmail;
    goTo(1);
  });
}

const authForm = document.getElementById('authForm');
if (authForm) {
  authForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (authContinueBtn && authContinueBtn.disabled) return;
    userEmail = authEmail ? authEmail.value.trim() : '';
    if (signedInEmail) signedInEmail.textContent = userEmail;
    goTo(1);
  });
}

// Step 1: Personal details
const firstName = document.getElementById('firstName');
const lastName = document.getElementById('lastName');
const agreeTerms = document.getElementById('agreeTerms');
const step1Btn = document.getElementById('step1Btn');

function validateStep1() {
  if (!firstName || !lastName || !agreeTerms || !step1Btn) return;
  step1Btn.disabled = !(firstName.value.trim() && lastName.value.trim() && agreeTerms.checked);
}

if (firstName) firstName.addEventListener('input', validateStep1);
if (lastName) lastName.addEventListener('input', validateStep1);
if (agreeTerms) agreeTerms.addEventListener('change', validateStep1);

const personalForm = document.getElementById('personalForm');
if (personalForm) {
  personalForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (step1Btn && step1Btn.disabled) return;
    goTo(2);
  });
}

// Step 2: Business details
const orgName = document.getElementById('orgName');
const step2Btn = document.getElementById('step2Btn');
if (orgName && step2Btn) {
  orgName.addEventListener('input', () => {
    step2Btn.disabled = !orgName.value.trim();
  });
}

const backTo1 = document.getElementById('backTo1');
if (backTo1) backTo1.addEventListener('click', () => goTo(1));

const businessForm = document.getElementById('businessForm');
if (businessForm) {
  businessForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (step2Btn && step2Btn.disabled) return;
    goTo(3);
  });
}

// Chip selectors
document.querySelectorAll('.chip').forEach((c) => {
  c.addEventListener('click', () => c.classList.toggle('selected'));
});

// Step 3: Risk & data focus
const backTo2 = document.getElementById('backTo2');
if (backTo2) backTo2.addEventListener('click', () => goTo(2));

const focusForm = document.getElementById('focusForm');
if (focusForm) {
  focusForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const org = orgName ? orgName.value.trim() : 'your organization';
    const src = document.getElementById('startSource')?.value || 'Google Sheets';
    const doneSummary = document.getElementById('doneSummary');
    if (doneSummary) {
      doneSummary.textContent = `Welcome, ${firstName?.value.trim() || ''}. Workspace "${org}" (${userEmail}) is ready to connect ${src}.`;
    }
    goTo(4);
  });
}

const logoutBtn = document.getElementById('logoutBtn');
if (logoutBtn) logoutBtn.addEventListener('click', () => goTo(0));

const restartBtn = document.getElementById('restartBtn');
if (restartBtn) restartBtn.addEventListener('click', () => goTo(0));

// Subtle GSAP ambient studio float & entrance
if (typeof gsap !== 'undefined') {
  const mm = gsap.matchMedia();
  mm.add('(prefers-reduced-motion: no-preference)', () => {
    gsap.from('.left-inner', { y: 16, opacity: 0, duration: 0.7, ease: 'power3.out' });
    gsap.from('.studio-canvas', { scale: 0.985, opacity: 0, duration: 0.8, ease: 'power3.out', delay: 0.1 });
    gsap.from('.stepper-card', { y: 18, opacity: 0, duration: 0.7, ease: 'power3.out', delay: 0.25 });
    gsap.to('.float-a', { y: -8, duration: 3.6, repeat: -1, yoyo: true, ease: 'sine.inOut' });
    gsap.to('.float-b', { y: 7, duration: 4.4, repeat: -1, yoyo: true, ease: 'sine.inOut' });
  });
}

syncAuthMode();
updateStepper();
