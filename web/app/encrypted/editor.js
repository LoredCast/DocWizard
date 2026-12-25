// The editor of encrypted documents (ARCHITECTURE.md §15.1): the text, live editing with others,
// a PDF preview made in this browser, versions and downloads. The features that need the server to
// read the text (search, comments, LaTeX builds, publishing) aren't here.
import { EditorState, EditorView, openSearchPanel, redo, undo } from "codemirror";
import { Socket } from "../collab/socket.js";
import * as commands from "../editor/commands.js";
import { access, accessExtensions, baseExtensions, latexCode } from "../editor/setup.js";
import { PdfPreview } from "../preview/pdf.js";
import { $, api, confirmDialog, el, t, toast, wireCommon } from "../ui/dom.js";
import { newId } from "./crypto.js";
import { Contents, Renderer, loadProject, save } from "./files.js";
import { EncryptedSession, buildText } from "./session.js";
import { carryOver, copyName, kindOf } from "./text.js";
import { requireUnlocked } from "./unlock.js";
import { addFile, dropDraft, getDraft, sawVersion, seenVersion } from "./vault.js";

wireCommon();
const split = $("#split");
const { project: projectId, file: fileId } = split.dataset;
const narrow = matchMedia("(max-width: 899px)");
const RENDER_DELAY = 700;

const status = (text) => { $("#save-state").textContent = text; };

function notice(...children) {
  const node = $("#notice");
  node.replaceChildren(...children);
  node.hidden = false;
}

function fatal(message) {
  status("");
  split.replaceChildren(el("section", { class: "pad" }, el("h1", {}, t("Encrypted project")), el("p", { class: "error", role: "alert" }, message),
    el("p", {}, el("a", { href: `/e/${projectId}` }, t("Back to the project")))));
}

async function main() {
  if (!await requireUnlocked()) {
    status(t("Locked"));
    split.replaceChildren(el("section", { class: "pad" }, el("p", {}, t("This project is locked. Your passphrase opens it.")),
      el("p", {}, el("button", { type: "button", class: "primary", onclick: () => location.reload() }, t("Unlock")))));
    return;
  }
  const project = await loadProject(projectId);
  const { keys } = project;
  const file = project.files.find((f) => f.id === fileId);
  if (!file || file.broken) throw new Error(t("This document can't be opened with your key."));
  const kind = kindOf(file.path);
  document.title = `${file.path} – ${project.name} – DokWizard`;
  $("#crumb-project").textContent = project.name;
  $("#crumb-file").textContent = file.path;

  const text = await buildText(keys, fileId, await api("GET", `/api/encrypted/files/${fileId}`));
  if (text.version < await seenVersion(fileId)) {
    notice(t("The server sent an older state of this document than this browser has seen before. Check whether something is missing."));
  }
  sawVersion(fileId, text.version);

  // -- The editor --------------------------------------------------------------------
  let readOnly = project.role === "viewer";
  const session = new EncryptedSession({
    socket: new Socket(), keys, file: fileId, clientID: newId("ec_"), ...text,
    onStatus: ({ state, waiting, message }) => {
      status({ saved: t("Saved"), saving: t("Saving…"), connecting: t("Reconnecting…"), error: t("Not saved"),
        offline: waiting ? t("Offline, {n} changes waiting", { n: waiting }) : t("Offline") }[state]);
      if (message) toast(message, { error: true });
    },
    onPeers: (names) => { $("#peers").textContent = names.length > 1 ? names.join(", ") : ""; },
    onRole: (role) => {
      if ((role === "viewer") === readOnly) return;
      readOnly = role === "viewer";
      view.dispatch({ effects: access.reconfigure(accessExtensions(readOnly)) });
      $("#format-bar").hidden = readOnly || kind !== "markdown";
    },
    onBroken: () => {
      view.dispatch({ effects: access.reconfigure(accessExtensions(true)) });
      status(t("Not saved"));
      notice(t("This document received data your key doesn't open, so editing has stopped. Your last edits are kept in this browser."), " ",
        el("button", { type: "button", class: "link", onclick: () => location.reload() }, t("Reload")));
    },
    onReload: (why) => {
      session.stop();
      if (why === "reload") { location.reload(); return; }
      fatal(t("This document was deleted, or you no longer have access."));
    },
  });
  const view = new EditorView({
    parent: $("#editor"),
    state: EditorState.create({ doc: text.doc, extensions: [
      baseExtensions({ kind, readOnly, label: file.path }), kind === "latex" ? latexCode : [], session.extension(),
      EditorView.updateListener.of((u) => { if (u.docChanged) schedule(); }),
    ] }),
  });

  // Edits this browser couldn't send the last time come back, or become a copy (§15.1).
  const draft = await getDraft(fileId);
  session.start(view);
  if (draft && !readOnly) await restore(draft);

  async function restore(row) {
    let kept;
    try { kept = await keys.openDraft(fileId, row.data); } catch { return; }
    const current = view.state.doc.toString();
    const change = carryOver(kept.base, kept.text, current);
    if (change) {
      if (change.insert || change.from !== change.to) {
        view.dispatch({ changes: change });
        toast(t("Edits this browser hadn't sent yet are back."));
      } else {
        await dropDraft(fileId);
      }
      return;
    }
    const path = copyName(file.path, new Set(project.files.map((f) => f.path)), t("unsent edits"));
    const id = await addFile(keys, { path, text: kept.text });
    await dropDraft(fileId);
    notice(t("Someone changed the same passage as you while you were offline. Your version was saved as its own file:"), " ", el("a", { href: `/e/${projectId}/${id}` }, path));
  }

  // -- Formatting ------------------------------------------------------------------------
  const bar = $("#format-bar");
  bar.hidden = readOnly || kind !== "markdown";
  const cmds = { undo, redo, find: openSearchPanel, bold: commands.toggleBold, italic: commands.toggleItalic, code: commands.toggleCode,
    heading: commands.cycleHeading, quote: commands.toggleQuote, bullet: commands.toggleBulletList, ordered: commands.toggleOrderedList,
    task: commands.toggleTaskList, link: commands.insertLink, footnote: commands.insertFootnote };
  bar.addEventListener("mousedown", (event) => event.preventDefault());
  bar.addEventListener("click", (event) => {
    const cmd = cmds[event.target.closest("[data-cmd]")?.dataset.cmd];
    if (cmd) { cmd(view); if (cmd !== openSearchPanel) view.focus(); }
  });

  // -- Preview -----------------------------------------------------------------------------
  // LaTeX needs TeX in the browser (§6.4), which a server can leave out.
  const latex = kind === "latex" || /\.bib$/i.test(file.path);
  const canRender = kind === "markdown" || (latex && split.dataset.tex === "1" && project.files.some((f) => /\.tex$/i.test(f.path)));
  const renderer = new Renderer();
  const downloads = new Renderer();
  const contents = new Contents(keys);
  const pane = $("#preview-pane");
  const say = (message) => { $("#preview-state").textContent = message; };
  const pdf = new PdfPreview(pane, { label: t("PDF preview"), labels: { page: t("Page {n}") } });
  let previewOn = !narrow.matches && canRender;
  let timer = null;
  let rendered = false;

  // The open text comes from the editor, the project's other files from the server.
  const sources = async () => {
    const others = await contents.all((await loadProject(projectId)).files.filter((f) => f.id !== fileId));
    return [...others, { path: file.path, text: view.state.doc.toString() }];
  };
  const make = (which, target) => sources().then((files) => which.render({ layout: project.layout, target, path: file.path, files }));

  async function preview() {
    say(latex && !rendered ? t("Loading LaTeX into this browser…") : t("Rendering…"));
    try {
      const out = await make(renderer, "pdf-typst");
      rendered = true;
      if (!out) return;
      $("#preview-error").hidden = true;
      pdf.showData(out);
      say(t("Preview"));
    } catch (err) {
      say(t("Preview"));
      $("#preview-error").textContent = err.message;
      $("#preview-error").hidden = false;
    }
  }
  function schedule() {
    if (!previewOn) return;
    clearTimeout(timer);
    timer = setTimeout(preview, RENDER_DELAY);
  }
  function setPreview(on) {
    previewOn = on && canRender;
    split.classList.toggle("no-preview", !previewOn);
    split.classList.toggle("show-preview", previewOn && narrow.matches);
    $("#toggle-preview").setAttribute("aria-pressed", String(previewOn));
    $("#mode-edit").setAttribute("aria-selected", String(!previewOn));
    $("#mode-preview").setAttribute("aria-selected", String(previewOn));
    if (previewOn) preview();
  }
  if (canRender) {
    $("#toggle-preview").addEventListener("click", () => setPreview(!previewOn));
    $("#mode-edit").addEventListener("click", () => setPreview(false));
    $("#mode-preview").addEventListener("click", () => setPreview(true));
  } else {
    $("#toggle-preview").hidden = true;
    $(".mode-switch").hidden = true;
    for (const b of document.querySelectorAll('[data-do="pdf"], [data-do="docx"]')) b.hidden = true;
    if (kind === "latex") notice(t("This server has no LaTeX for the browser, and it can't read encrypted projects. You can edit here and build the project elsewhere from its .zip."));
  }
  if (latex) document.querySelector('[data-do="docx"]').hidden = true;
  setPreview(previewOn);
  narrow.addEventListener("change", () => setPreview(!narrow.matches && canRender));

  // -- Actions -----------------------------------------------------------------------------------
  const stem = file.path.split("/").at(-1).replace(/\.[^.]+$/, "");
  const actions = {
    pdf: async () => save(await make(downloads, "pdf-typst"), `${stem}.pdf`, "application/pdf"),
    docx: async () => save(await make(downloads, "docx"), `${stem}.docx`),
    source: async () => save(view.state.doc.toString(), file.path.split("/").at(-1), "text/plain"),
    versions: () => versions(),
  };
  $("#file-actions").addEventListener("click", async (event) => {
    const action = actions[event.target.closest("[data-do]")?.dataset.do];
    if (!action) return;
    $("#file-actions").open = false;
    try { await action(); } catch (err) { toast(err.message, { error: true }); }
  });

  async function versions() {
    const { versions: list } = await api("GET", `/api/encrypted/files/${fileId}/versions`);
    const shown = el("pre", { class: "version-text", tabindex: "0", hidden: true });
    const restoreButton = el("button", { type: "button", hidden: true }, t("Restore this version"));
    const label = el("input", { name: "label", maxlength: "80", required: true, "aria-label": t("Name of the version"), placeholder: t("Name of the version") });
    const time = (s) => new Date(s * 1000).toLocaleString(document.documentElement.lang, { dateStyle: "medium", timeStyle: "short" });
    const items = await Promise.all(list.map(async (v) => {
      const name = v.label ? await keys.openLabel(fileId, v.version, v.label).catch(() => "?") : null;
      return el("li", {}, el("button", { type: "button", class: "link", onclick: async () => {
        const got = await api("GET", `/api/encrypted/files/${fileId}/versions/${v.id}`);
        const old = await keys.openText(fileId, got.version, got.data);
        shown.textContent = old;
        shown.hidden = false;
        restoreButton.hidden = readOnly;
        restoreButton.onclick = async () => {
          dialog.close();
          if (!await confirmDialog(t("Replace the text with this version? The current one stays in the history."), t("Restore"))) return;
          await session.snapshot();
          view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: old } });
        };
      } }, name ?? time(v.createdAt)), " ", el("span", { class: "muted" }, name ? `${v.author}, ${time(v.createdAt)}` : v.author));
    }));
    const dialog = el("dialog", { class: "vault-dialog", "aria-labelledby": "versions-title" }, el("h2", { id: "versions-title" }, t("Version history")),
      readOnly ? null : el("form", { class: "row", onsubmit: async (event) => {
        event.preventDefault();
        try { await session.snapshot(label.value.trim()); dialog.close(); toast(t("Version saved")); } catch (err) { toast(err.message, { error: true }); }
      } }, label, el("button", { type: "submit" }, t("Save version"))),
      items.length ? el("ul", { class: "plain version-list" }, items) : el("p", { class: "muted" }, t("No versions yet.")), shown,
      el("div", { class: "buttons" }, restoreButton, el("button", { type: "button", onclick: () => dialog.close() }, t("Close"))));
    dialog.addEventListener("close", () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
  }
}

main().catch((err) => { console.error(err); fatal(err.message); });
