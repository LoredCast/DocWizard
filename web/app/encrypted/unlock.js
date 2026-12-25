// The dialogs around the passphrase of encrypted projects (ARCHITECTURE.md §15.1).
import { $, api, el, t } from "../ui/dom.js";
import { newRecoveryCode } from "./crypto.js";
import * as vault from "./vault.js";

const MIN_LENGTH = 12;

// Shows a dialog with a form. *work* gets the form when it is submitted; what it throws is shown,
// anything else closes the dialog and is the result. Cancelling gives null.
function ask({ title, body, submit, busy = t("One moment…"), cancel = t("Cancel"), keep = false }, work) {
  return new Promise((resolve) => {
    let result = null;
    const error = el("p", { class: "error", role: "alert", hidden: true });
    const go = el("button", { type: "submit", class: "primary" }, submit);
    const form = el("form", { class: "form" }, el("h2", { id: "vault-title" }, title), body, error,
      el("div", { class: "buttons" }, cancel ? el("button", { type: "button", onclick: () => dialog.close() }, cancel) : null, go));
    const dialog = el("dialog", { class: "vault-dialog", "aria-labelledby": "vault-title" }, form);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      error.hidden = true;
      go.disabled = true;
      go.textContent = busy;
      try {
        result = (await work(form)) ?? true;
        keep = false;
        dialog.close();
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
      } finally {
        go.disabled = false;
        go.textContent = submit;
      }
    });
    dialog.addEventListener("cancel", (event) => { if (keep) event.preventDefault(); });
    dialog.addEventListener("close", () => { dialog.remove(); resolve(result); });
    document.body.append(dialog);
    dialog.showModal();
  });
}

// Not "current-password": a password manager would mix it up with the login's.
const secret = (name, label, attrs = {}) => el("label", {}, label,
  el("input", { name, type: "password", required: true, autocomplete: "off", spellcheck: "false", ...attrs }));

function newPassphrase() {
  const one = secret("one", t("Passphrase"), { minlength: MIN_LENGTH, autofocus: true });
  const two = secret("two", t("Repeat the passphrase"));
  const suggest = el("button", { type: "button", class: "link", onclick: () => {
    const phrase = newRecoveryCode().slice(0, 23); // 20 characters, 100 bits
    for (const label of [one, two]) Object.assign($("input", label), { type: "text", value: phrase });
  } }, t("Suggest one"));
  return [one, two, el("p", { class: "muted hint" }, t("At least {n} characters; a few unrelated words work well. It isn't your login password.", { n: MIN_LENGTH }), " ", suggest)];
}

function readPassphrase(form) {
  const { one, two } = form.elements;
  if (one.value !== two.value) throw new Error(t("The two passphrases aren't the same."));
  if (one.value.trim().length < MIN_LENGTH || new Set(one.value).size < 5) throw new Error(t("This passphrase is too easy to guess. Use a longer one."));
  return one.value;
}

// The recovery code is shown once. Going on takes its last characters, so it has been kept somewhere.
export function showCode(code) {
  const copied = el("span", { class: "muted", role: "status" });
  return ask({
    title: t("Keep your recovery code"), submit: t("I have kept it"), cancel: null, keep: true,
    body: [
      el("p", {}, t("It opens your encrypted projects if you forget the passphrase. Print it or write it down and keep it away from this computer.")),
      el("p", { class: "recovery-code" }, el("code", { id: "recovery-code" }, code)),
      el("div", { class: "row" },
        el("button", { type: "button", onclick: async () => {
          try { await navigator.clipboard.writeText(code); copied.textContent = t("Copied"); } catch { /* select it by hand */ }
        } }, t("Copy")),
        el("a", { class: "button", download: "dokwizard-recovery-code.txt",
          href: `data:text/plain;charset=utf-8,${encodeURIComponent(`DokWizard\n${location.origin}\n\n${code}\n`)}` }, t("Download")), copied),
      el("p", { class: "error-text" }, t("Without passphrase and recovery code nobody can open your encrypted projects again: not you, and not the people who run this server.")),
      el("label", {}, t("Type the last five characters of the code"),
        el("input", { name: "last", required: true, autocomplete: "off", autocapitalize: "characters", spellcheck: "false", maxlength: "8" })),
    ],
  }, (form) => {
    if (form.elements.last.value.toUpperCase().trim() !== code.slice(-5)) throw new Error(t("These aren't the last five characters of the code."));
  });
}

async function setupDialog() {
  let code = null;
  const done = await ask({
    title: t("Set up encrypted projects"), submit: t("Set the passphrase"), busy: t("Making your keys…"),
    body: [
      el("p", {}, t("Texts, pictures and names of encrypted projects are locked in your browser before they are sent. The server only keeps what it can't read.")),
      ...newPassphrase(),
    ],
  }, async (form) => { code = await vault.setup(readPassphrase(form)); });
  if (!done) return false;
  await showCode(code);
  return true;
}

async function resetDialog() {
  return ask({
    title: t("Start over"), submit: t("Delete and start over"),
    body: [
      el("p", { class: "error-text" }, t("This deletes your encrypted projects for good and removes you from those of others. Only do this if passphrase and recovery code are both lost.")),
      el("label", {}, t("Type your username to confirm"), el("input", { name: "confirm", required: true, autocomplete: "off", autocapitalize: "none" })),
    ],
  }, async (form) => {
    await api("POST", "/api/vault/reset", { confirm: form.elements.confirm.value.trim() });
    await vault.lock();
    location.href = "/";
  });
}

async function unlockDialog(state) {
  let instead = null;
  const other = (label, value) => el("button", { type: "button", class: "link", onclick: (event) => { instead = value; event.target.closest("dialog").close(); } }, label);
  const done = await ask({
    title: t("Unlock encrypted projects"), submit: t("Unlock"), busy: t("Unlocking…"),
    body: [secret("secret", t("Passphrase"), { autofocus: true }),
      el("p", { class: "muted hint" }, t("It stays in this browser until you log out, lock, or don't use it for 12 hours."), " ",
        other(t("Forgot the passphrase?"), "code"))],
  }, (form) => vault.unlock(state.vault, form.elements.secret.value));
  if (instead !== "code") return Boolean(done);
  return recoverDialog(state);
}

async function recoverDialog(state) {
  let code = null;
  let reset = false;
  const done = await ask({
    title: t("Use your recovery code"), submit: t("Set a new passphrase"), busy: t("Making your keys…"),
    body: [
      el("label", {}, t("Recovery code"), el("input", { name: "code", required: true, autofocus: true, autocomplete: "off", autocapitalize: "characters", spellcheck: "false" })),
      ...newPassphrase(),
      el("p", {}, el("button", { type: "button", class: "link", onclick: (event) => { reset = true; event.target.closest("dialog").close(); } }, t("The code is lost too"))),
    ],
  }, async (form) => { code = await vault.change(state, form.elements.code.value, true, readPassphrase(form)); });
  if (reset) return Boolean(await resetDialog());
  if (!done) return false;
  await showCode(code);
  return true;
}

export async function changeDialog() {
  const state = await vault.loadVault();
  if (!state.vault) return setupDialog();
  let code = null;
  const done = await ask({
    title: t("Change the passphrase"), submit: t("Change"), busy: t("Making your keys…"),
    body: [secret("old", t("Current passphrase"), { autofocus: true }), ...newPassphrase()],
  }, async (form) => { code = await vault.change(state, form.elements.old.value, false, readPassphrase(form)); });
  if (!done) return false;
  await showCode(code);
  return true;
}

// Whether the vault is open, after asking for the passphrase or setting one up if need be.
export async function requireUnlocked() {
  if (await vault.unlocked()) return true;
  const state = await vault.loadVault();
  return state.vault ? unlockDialog(state) : setupDialog();
}
