const form = document.getElementById('login-form');
const errorEl = document.getElementById('login-error');
const passwordInput = document.getElementById('password');

async function checkAuth() {
  const r = await fetch('/api/auth/status');
  const d = await r.json();
  if (d.authenticated) window.location.href = '/';
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  errorEl.classList.add('hidden');
  const password = passwordInput.value;
  const r = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  if (r.ok) {
    sessionStorage.setItem('dash_pw', password);
    window.location.href = '/';
  } else {
    errorEl.textContent = 'Falsches Passwort';
    errorEl.classList.remove('hidden');
  }
});

checkAuth();
