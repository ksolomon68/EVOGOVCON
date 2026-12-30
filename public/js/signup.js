// Signup forms: note when someone starts typing, and block double submits.
(function () {
  const form = document.querySelector('form[data-signup-role]');
  if (!form) return;
  const button = form.querySelector('button[type="submit"]');
  let started = false;
  form.addEventListener('input', function () {
    if (started) return;
    started = true;
    fetch('/register/started', {
      method: 'POST', credentials: 'same-origin', keepalive: true,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'role=' + encodeURIComponent(form.dataset.signupRole)
    }).catch(function () {});
  });
  form.addEventListener('submit', function (event) {
    if (button.getAttribute('aria-disabled') === 'true') return event.preventDefault();
    button.setAttribute('aria-disabled', 'true');
    button.textContent = 'Creating your account…';
  });
  const label = button.textContent;
  window.addEventListener('pageshow', function () {
    button.removeAttribute('aria-disabled');
    button.textContent = label;
  });
})();
