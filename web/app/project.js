// The project page (ARCHITECTURE.md §25.6): its tabs switch in place, settings save themselves, and
// deleting asks in place. Without JavaScript the tabs are links and the settings have Save buttons.
import { $, $$, csrfToken, t } from "./ui/dom.js";

// -- Tabs ------------------------------------------------------------------
const tabs = $("#project-tabs");
const panels = $$("[data-panel]");

function show(name) {
  if (!panels.some((p) => p.dataset.panel === name)) return false;
  for (const p of panels) p.hidden = p.dataset.panel !== name;
  for (const a of $$("a[data-tab]", tabs ?? document)) {
    if (a.dataset.tab === name) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  return true;
}

tabs?.addEventListener("click", (event) => {
  const link = event.target.closest("a[data-tab]");
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  if (link.hasAttribute("aria-current")) return;
  show(link.dataset.tab);
  history.pushState(null, "", link.href);
});
window.addEventListener("popstate", () => show(new URLSearchParams(location.search).get("tab") ?? "files"));

// An address may name a section (…#share): its tab comes up and it unfolds.
function reveal() {
  const id = decodeURIComponent(location.hash.slice(1));
  const target = id && document.getElementById(id);
  const panel = target && target.closest("[data-panel]");
  if (!panel) return;
  show(panel.dataset.panel);
  for (let node = target; node && node !== panel; node = node.parentElement) {
    if (node.matches("details")) node.open = true;
  }
  target.scrollIntoView({ block: "start" });
}
window.addEventListener("hashchange", reveal);
reveal();

// -- Settings that save themselves -------------------------------------------
const fields = (form) => [...form.elements].filter((f) => f.name && f.type !== "hidden");
const read = (form) => fields(form).map((f) => (f.type === "checkbox" ? f.checked : f.value));

for (const form of $$("form[data-autosave]")) {
  const note = $(".save-note", form);
  let saved = read(form);
  let queue = Promise.resolve();
  let timer = null;
  const say = (text, bad = false) => {
    clearTimeout(timer);
    note.textContent = text;
    note.classList.toggle("error", bad);
    if (text && !bad) timer = setTimeout(() => { note.textContent = ""; }, 3000);
  };
  // One request at a time, so quick changes arrive in order.
  const save = () => {
    queue = queue.then(async () => {
      const now = read(form);
      if (String(now) === String(saved)) return;
      try {
        const res = await fetch(location.pathname, {
          method: "POST", credentials: "same-origin", body: new URLSearchParams(new FormData(form)),
          headers: { Accept: "application/json", "X-CSRF-Token": csrfToken() },
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error(data?.error?.message ?? t("The request failed ({status}).", { status: res.status }));
        saved = now;
        say(t("Saved"));
        if (form.elements.layout) layoutChanged(form.elements.layout);
      } catch (err) {
        // The field shows what is really set.
        fields(form).forEach((f, i) => { if (f.type === "checkbox") f.checked = saved[i]; else f.value = saved[i]; });
        say(err instanceof TypeError ? t("Not saved: no connection.") : err.message, true);
      }
    });
  };
  form.addEventListener("change", save);
  form.addEventListener("submit", (event) => { event.preventDefault(); save(); });
}

function layoutChanged(select) {
  const name = $("[data-layout-name]");
  if (name) name.textContent = select.selectedOptions[0].textContent;
  const link = $("[data-layout-link]");
  if (link) link.href = `/layouts/${encodeURIComponent(select.value)}`;
}

// -- Deleting asks in place --------------------------------------------------
for (const box of $$("details.confirm")) {
  const ask = $("summary", box);
  box.addEventListener("toggle", () => { if (box.open) $("[data-close-confirm]", box).focus(); });
  $("[data-close-confirm]", box).addEventListener("click", () => { box.open = false; ask.focus(); });
  box.addEventListener("keydown", (event) => { if (event.key === "Escape" && box.open) { box.open = false; ask.focus(); } });
}

// -- Encrypting the project (§15.1) ----------------------------------------------
const encrypt = $("[data-encrypt-project]");
encrypt?.closest("details").addEventListener("toggle", () => {
  import("./encrypted/convert.js").then((m) => m.wireConvert(encrypt)).catch(() => { /* its button stays off */ });
}, { once: true });
if (encrypt?.closest("details").open) encrypt.closest("details").dispatchEvent(new Event("toggle"));
