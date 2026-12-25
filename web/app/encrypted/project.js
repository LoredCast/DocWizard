// The page of an encrypted project, and joining one (ARCHITECTURE.md §15.1).
import { $, api, confirmDialog, el, spaced, t, toast } from "../ui/dom.js";
import { ProjectKeys, fromBase64Url, toBase64Url } from "./crypto.js";
import { loadProject, save, saveZip } from "./files.js";
import { cleanPath, isText } from "./text.js";
import { requireUnlocked } from "./unlock.js";
import { addFile, readContent, sealForMe, userId } from "./vault.js";

const root = $("#encrypted");
const size = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const when = (s) => new Date(s * 1000).toLocaleDateString(document.documentElement.lang, { day: "numeric", month: "short", year: "numeric" });
const roleName = { owner: "Owner", editor: "Editor", viewer: "Viewer" };

const count = (n) => (n === 1 ? t("1 file") : t("{n} files", { n }));
const button = (label, onclick, cls = "") => el("button", { type: "button", class: cls, onclick }, label);

function card(id, title, state, ...body) {
  return el("details", { class: "card fold", id }, el("summary", {}, el("h2", {}, title), el("span", { class: "fold-state muted" }, state)),
    el("div", { class: "fold-body" }, body));
}

function locked(onUnlock) {
  root.replaceChildren(el("h1", {}, t("Encrypted project")),
    el("p", {}, t("This project is locked. Your passphrase opens it.")),
    el("p", {}, button(t("Unlock"), onUnlock, "primary")));
}

// Runs *work*, reloads the project, and shows what went wrong.
async function act(work) {
  try {
    await work();
    await show();
  } catch (err) {
    toast(err.message, { error: true });
  }
}

async function show() {
  if (!await requireUnlocked()) { locked(() => act(async () => {})); return; }
  render(await loadProject(root.dataset.project));
}

function render(project) {
  const { keys, id, role } = project;
  const mayEdit = role !== "viewer";
  const owner = role === "owner";
  document.title = `${project.name} – DokWizard`;
  $("#crumb-project").textContent = project.name;
  const open = new Set([...root.querySelectorAll("details.fold[open]")].map((d) => d.id));
  const taken = new Set(project.files.map((f) => f.path));

  const patchPath = (f, path) => {
    const clean = cleanPath(path);
    if (!clean) throw new Error(t("This name can't be used for a file."));
    if (clean !== f.path && taken.has(clean)) throw new Error(t("There is a file with this name already."));
    return keys.sealFileMeta(f.id, { path: clean }, f.metaRevision + 1)
      .then((meta) => api("PATCH", `/api/encrypted/files/${f.id}`, { meta, revision: f.metaRevision }));
  };
  const openFile = async (f) => {
    try { save(await readContent(keys, f.id), f.path.split("/").at(-1)); } catch (err) { toast(err.message, { error: true }); }
  };

  const row = (f) => {
    const link = f.kind === "text" ? el("a", { href: `/e/${id}/${f.id}`, title: f.path }, f.path)
      : button(f.path, () => openFile(f), "link");
    const name = el("input", { name: "path", required: true, value: f.path });
    return el("tr", f.kind === "text" ? { "data-href": `/e/${id}/${f.id}` } : {},
      el("td", { class: "name file-name" }, el("span", { class: "row-name" }, link),
        el("span", { class: "row-sub" }, el("span", {}, when(f.updatedAt)), el("span", {}, size(f.size)))),
      el("td", { class: "opt muted" }, f.kind === "text" ? t("text") : t("file")),
      el("td", { class: "opt muted" }, when(f.updatedAt)),
      el("td", { class: "num opt muted" }, size(f.size)),
      mayEdit ? el("td", { class: "num act" }, el("details", { class: "menu file-menu" }, el("summary", {}, t("Edit")),
        el("div", { class: "menu-body" },
          el("form", { class: "form", onsubmit: (e) => { e.preventDefault(); act(() => patchPath(f, name.value)); } },
            el("label", {}, t("New name"), " ", name), el("div", {}, el("button", { type: "submit" }, t("Rename")))),
          button(t("Delete"), () => act(() => api("PATCH", `/api/encrypted/files/${f.id}`, { deleted: true })), "danger")))) : null);
  };

  const status = el("span", { class: "muted", role: "status" });
  const upload = async (list) => {
    for (const [i, file] of [...list].entries()) {
      status.textContent = t("Encrypting {i} of {n}: {name}", { i: i + 1, n: list.length, name: file.name });
      const path = cleanPath(file.name);
      if (!path) throw new Error(t("This name can't be used for a file."));
      if (taken.has(path)) throw new Error(t("{name} exists already. Rename or delete it first.", { name: path }));
      const bytes = new Uint8Array(await file.arrayBuffer());
      let text = null;
      if (isText(path)) try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/\r\n?/g, "\n"); } catch { /* another encoding: kept as a file */ }
      await addFile(keys, text === null ? { path, bytes } : { path, text });
      taken.add(path);
    }
  };
  const picker = el("input", { type: "file", multiple: true, class: "visually-hidden", onchange: () => act(() => upload(picker.files)) });
  const latex = project.files.some((f) => /\.tex$/i.test(f.path)) && !project.files.some((f) => /\.(md|markdown)$/i.test(f.path));
  const newName = el("input", { name: "path", placeholder: latex ? "chapter.tex" : "chapter.md", required: true, "aria-label": t("File name") });

  const files = el("section", { class: "files-card" },
    mayEdit ? el("div", { class: "upload-form" }, el("label", { class: "button primary" }, t("Upload files"), picker), status) : null,
    el("div", { class: "table-wrap" }, el("table", { class: "home-list files" },
      el("thead", {}, el("tr", {}, el("th", {}, t("Name")), el("th", { class: "opt" }, t("Kind")), el("th", { class: "opt" }, t("Modified")),
        el("th", { class: "num opt" }, t("Size")), mayEdit ? el("th", { class: "act" }) : null)),
      el("tbody", {}, project.files.length ? project.files.map(row) : el("tr", {}, el("td", { colspan: "5", class: "muted" }, t("No files yet.")))))),
    mayEdit ? el("form", { class: "row new-doc", onsubmit: async (e) => {
      e.preventDefault();
      try {
        let path = cleanPath(newName.value);
        if (path && !/\.[^/]+$/.test(path)) path += latex ? ".tex" : ".md";
        if (!path || !isText(path)) throw new Error(t("This name can't be used for a document."));
        if (taken.has(path)) throw new Error(t("There is a file with this name already."));
        location.href = `/e/${id}/${await addFile(keys, { path, text: "" })}`;
      } catch (err) { toast(err.message, { error: true }); }
    } }, newName, el("button", { type: "submit" }, t("Create document"))) : null);

  const trash = project.trash.length && mayEdit ? card("trash", t("Trash"), count(project.trash.length),
    el("ul", { class: "plain" }, project.trash.map((f) => el("li", {}, el("span", { class: "spacer" }, f.path),
      button(t("Restore"), () => act(() => api("PATCH", `/api/encrypted/files/${f.id}`, { deleted: false })), "link"),
      button(t("Delete for good"), async () => {
        if (await confirmDialog(t("Delete {name} and its history for good? This can't be undone.", { name: f.path }))) act(() => api("DELETE", `/api/encrypted/files/${f.id}`));
      }, "link danger-text"))))) : null;

  root.replaceChildren(
    el("header", { class: "project-head" },
      el("div", { class: "project-title" }, el("h1", {}, project.name),
        el("p", { class: "muted project-meta" }, spaced(t("Encrypted"), count(project.files.length),
          project.members === 1 ? t("Only you") : t("{n} members", { n: project.members }), t(roleName[role])))),
      el("div", { class: "project-bar" }, button(t("Download as .zip"), () => saveZip(project).catch((err) => toast(err.message, { error: true }))))),
    files, ...[trash, peopleCard(project, owner), settingsCard(project, mayEdit, owner), el("p", { class: "muted hint" },
      t("Names, texts and files are locked in your browser; the server can't read them. It does see sizes, times and who is a member."))].filter(Boolean));
  for (const d of root.querySelectorAll("details.fold")) d.open = open.has(d.id);
}

function peopleCard(project, owner) {
  const { id, keys } = project;
  const me = Number(userId().slice(1));
  const list = el("ul", { class: "plain member-list" }, project.memberList.map((m) => el("li", {},
    el("span", { class: "spacer" }, m.name, " ", el("span", { class: "muted" }, `(${m.username}, ${t(roleName[m.role])})`)),
    m.role !== "owner" && (owner || m.id === me) ? button(m.id === me ? t("Leave") : t("Remove"), async () => {
      if (!await confirmDialog(m.id === me ? t("Leave this project? You need a new invitation to come back.")
        : t("Remove {name}? They can't open the project here any more, but may have kept what they have seen.", { name: m.name }), m.id === me ? t("Leave") : t("Remove"))) return;
      try {
        await api("DELETE", `/api/encrypted/${id}/members/${m.id}`);
        if (m.id === me) location.href = "/"; else await show();
      } catch (err) { toast(err.message, { error: true }); }
    }, "link") : null)));
  if (!owner) return card("members", t("Members"), t("{n} members", { n: project.members }), list);
  const role = el("select", { name: "role" }, el("option", { value: "editor" }, t("Editor")), el("option", { value: "viewer" }, t("Viewer")));
  const days = el("select", { name: "days" }, el("option", { value: "1" }, t("In 1 day")), el("option", { value: "7", selected: true }, t("In 7 days")), el("option", { value: "30" }, t("In 30 days")));
  const link = el("p", { class: "invite-link", hidden: true, role: "status" });
  return card("members", t("Members"), project.members === 1 ? t("Only you") : t("{n} members", { n: project.members }), list,
    el("form", { class: "add-member", onsubmit: async (e) => {
      e.preventDefault();
      try {
        const { token } = await api("POST", `/api/encrypted/${id}/invites`, { role: role.value, days: Number(days.value) });
        const url = `${location.origin}/e/join/${token}#${toBase64Url(keys.material)}`;
        link.replaceChildren(t("Invitation link, copy it now:"), " ", el("input", { readonly: true, value: url, "data-select-on-focus": true, "aria-label": t("Invitation link") }));
        link.hidden = false;
      } catch (err) { toast(err.message, { error: true }); }
    } }, el("label", {}, t("Role"), role), el("label", {}, t("Expires"), days), el("button", { type: "submit" }, t("Create invitation link"))),
    link,
    el("p", { class: "muted hint" }, t("The link contains the project's key. Send it only over a way you trust, such as an encrypted messenger.")),
    project.invites ? el("p", {}, button(t("Withdraw open invitations ({n})", { n: project.invites }), () => act(() => api("DELETE", `/api/encrypted/${id}/invites`)), "link")) : null);
}

function settingsCard(project, mayEdit, owner) {
  if (!mayEdit) return null;
  const { id, keys } = project;
  const name = el("input", { name: "name", required: true, maxlength: "120", value: project.name });
  const layout = el("select", { name: "layout" }, el("option", { value: project.layout }, project.layout));
  api("GET", "/api/encrypted/layouts").then(({ layouts }) => {
    layout.replaceChildren(...layouts.map((l) => el("option", { value: l.id, selected: l.id === project.layout }, l.name)));
  }).catch(() => { /* the current one stays */ });
  return card("settings", t("Settings"), "",
    el("form", { class: "form", onsubmit: (e) => {
      e.preventDefault();
      act(async () => {
        const meta = await keys.sealMeta({ name: name.value.trim(), layout: layout.value }, project.metaRevision + 1);
        await api("PATCH", `/api/encrypted/${id}`, { meta, revision: project.metaRevision });
        toast(t("Saved"));
      });
    } }, el("label", {}, t("Name"), name), el("label", {}, t("Layout"), layout), el("div", {}, el("button", { type: "submit" }, t("Save")))),
    owner ? el("p", {}, button(t("Delete project"), async () => {
      if (!await confirmDialog(t("Delete {name} with all files and versions for good? This can't be undone.", { name: project.name }))) return;
      try { await api("DELETE", `/api/encrypted/${id}`); location.href = "/"; } catch (err) { toast(err.message, { error: true }); }
    }, "danger")) : null);
}

// -- Joining -------------------------------------------------------------------------

async function join() {
  const token = location.pathname.split("/").at(-1);
  const fragment = location.hash.slice(1);
  const invite = await api("GET", `/api/encrypted/invites/${token}`);
  let material;
  let meta;
  try {
    material = fromBase64Url(fragment);
    if (material.length !== 32) throw new Error();
    // The invitation's revision isn't known here, so it comes with it.
    meta = await new ProjectKeys(invite.project, material).openMeta(invite.meta, invite.metaRevision);
  } catch {
    throw new Error(t("The link is incomplete. Copy all of it, including the part after #."));
  }
  root.replaceChildren(el("h1", {}, t("Invitation to an encrypted project")),
    el("p", {}, t("You're invited to {name} as {role}.", { name: meta.name, role: t(roleName[invite.role]) })),
    el("p", {}, button(t("Join"), async () => {
      try {
        if (!await requireUnlocked()) return;
        await api("POST", `/api/encrypted/invites/${token}`, { key: await sealForMe(invite.project, material) });
        location.replace(`/e/${invite.project}`);
      } catch (err) { toast(err.message, { error: true }); }
    }, "primary")));
}

(root.dataset.view === "join" ? join() : show()).catch((err) => {
  root.replaceChildren(el("h1", {}, t("Encrypted project")), el("p", { class: "error", role: "alert" }, err.message), el("p", {}, el("a", { href: "/" }, t("Projects"))));
});
