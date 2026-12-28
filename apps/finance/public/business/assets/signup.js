// Keep conditional browser validation aligned with the server-side rule.
(() => {
  const form = document.querySelector("form.signup-profile");
  form.addEventListener("submit", (event) => {
    if (form.getAttribute("aria-busy") === "true") {
      event.preventDefault();
      return;
    }
    form.setAttribute("aria-busy", "true");
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    submit.textContent = "Creating account…";
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) location.reload();
  });

  const choice = document.querySelector("#budget-separate");
  const email = document.querySelector('input[name="budgetEmail"]');
  if (!choice || !email) return;
  function sync() {
    email.disabled = !choice.checked;
    email.required = choice.checked;
    email.type = "email";
  }
  choice.addEventListener("change", sync);
  sync();
})();
