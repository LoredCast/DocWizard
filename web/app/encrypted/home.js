// Encrypted projects on the home page (ARCHITECTURE.md §15.1): their list, and making one.
import { $, api, el, t, toast } from "../ui/dom.js";
import { changeDialog, requireUnlocked } from "./unlock.js";
import { createProject, lock, projectKeys, unlocked } from "./vault.js";

const section = $("#encrypted-home");
const when = (s) => new Date(s * 1000).toLocaleDateString(document.documentElement.lang, { day: "numeric", month: "short", year: "numeric" });

async function show() {
  if (!section || section.hidden) return;
  const body = $("tbody", section);
  const open = Boolean(await unlocked());
  $("[data-vault-unlock]", section).hidden = open;
  $("[data-vault-lock]", section).hidden = !open;
  const { projects } = await api("GET", "/api/encrypted");
  const names = await Promise.all(projects.map(async (p) => {
    if (!open) return null;
    try { return (await (await projectKeys(p)).openMeta(p.meta, p.metaRevision)).name; } catch { return t("(unreadable name)"); }
  }));
  const rows = projects.map((p, i) => ({ ...p, name: names[i] }));
  if (open) rows.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  body.replaceChildren(...rows.map((p) => el("tr", { "data-href": `/e/${p.id}` },
    el("td", { class: "name" }, el("span", { class: "row-name" }, el("a", { href: `/e/${p.id}` }, p.name ?? t("Locked project"))),
      el("span", { class: "row-sub" }, el("span", {}, when(p.updatedAt)))),
    el("td", { class: "opt" }, t({ owner: "Owner", editor: "Editor", viewer: "Viewer" }[p.role])),
    el("td", { class: "opt" }, when(p.updatedAt)),
    el("td", { class: "num opt" }, String(p.members)), el("td", { class: "act" }))));
}

if (section) {
  $("[data-vault-unlock]", section).addEventListener("click", async () => { try { if (await requireUnlocked()) await show(); } catch (err) { toast(err.message, { error: true }); } });
  $("[data-vault-lock]", section).addEventListener("click", async () => { await lock(); await show(); });
  $("[data-vault-change]", section).addEventListener("click", () => changeDialog().then(show).catch((err) => toast(err.message, { error: true })));
  show().catch((err) => toast(err.message, { error: true }));
}

// "New project" with "Encrypt" checked never sends the name to the server.
const form = $("#new-project form");
const box = form?.elements.encrypt;
if (box) {
  // Shown only now, when checking it is sure to do something.
  box.closest("label").hidden = false;
  const starter = form.elements.starter.closest("label");
  // Installed templates come with files only the server can put together.
  const templates = form.querySelector('select[name="start"] optgroup');
  box.addEventListener("change", () => {
    starter.hidden = box.checked;
    if (!templates) return;
    templates.disabled = box.checked;
    if (box.checked && form.elements.start.value.startsWith("layout:")) form.elements.start.value = "article";
  });
  form.addEventListener("submit", async (event) => {
    if (!box.checked) return;
    event.preventDefault();
    const name = form.elements.name.value.trim();
    const layout = form.elements.layout.value;
    const start = form.elements.format.value === "latex" ? form.elements.start.value : null;
    if (!name) return;
    form.closest("dialog").close();
    try {
      if (!await requireUnlocked()) return;
      const lang = document.documentElement.lang;
      const first = start ? (await api("GET", `/api/latex-starts/${start}`)).files : [{ path: "main.md", text: `---\ntitle: ${JSON.stringify(name)}\nlang: ${lang}\n---\n\n` }];
      const { id, files } = await createProject({ name, layout }, first);
      location.href = `/e/${id}/${(files.find((f) => f.path === "main.tex") ?? files[0]).id}`;
    } catch (err) { toast(err.message, { error: true }); }
  });
}
