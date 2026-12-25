// Live editing of an encrypted document (ARCHITECTURE.md §15.1). The same collaboration as in
// other documents (§8.1), but every update is sealed before it leaves and opened after it arrives;
// the server only puts them in order. The browsers also make the snapshots.
import { ChangeSet, Text, ViewPlugin, collab, getSyncedVersion, receiveUpdates, sendableUpdates } from "codemirror";
import { api } from "../ui/dom.js";
import { dropDraft, putDraft, sawVersion } from "./vault.js";

const MAX_PUSH = 50;
const SNAPSHOT_EVERY = 200;
const SNAPSHOT_IDLE = 15_000;
const DRAFT_DELAY = 600;

// The text and version from the newest snapshot and the updates after it.
export async function buildText(keys, file, state) {
  let version = state.snapshot?.version ?? 0;
  let doc = Text.of((state.snapshot ? await keys.openText(file, version, state.snapshot.data) : "").split("\n"));
  for (const op of state.ops) {
    doc = ChangeSet.fromJSON(await keys.openUpdate(file, version, op.clientID, op.data)).apply(doc);
    version++;
  }
  if (version !== state.version) throw new Error("updates are missing");
  return { doc, version, snapshotVersion: state.snapshot?.version ?? 0 };
}

export class EncryptedSession {
  constructor({ socket, keys, file, clientID, doc, version, snapshotVersion, onStatus, onPeers, onRole, onBroken, onReload }) {
    Object.assign(this, { socket, keys, file, clientID, onStatus, onPeers, onRole, onBroken, onReload });
    this.synced = doc; // the text at the version the server has confirmed
    this.startVersion = version;
    this.snapshotVersion = snapshotVersion;
    this.view = null;
    this.opened = false;
    this.pushing = false;
    this.broken = false;
    this.role = null;
    this.queue = Promise.resolve(); // messages are opened one after the other
    this.timers = {};
  }

  extension() {
    return [
      collab({ startVersion: this.startVersion, clientID: this.clientID }),
      ViewPlugin.define(() => ({ update: (u) => { if (u.docChanged) this.changed(); } })),
    ];
  }

  start(view) {
    this.view = view;
    this.unregister = this.socket.register(this.file, {
      onOpen: () => this.sendOpen(),
      onMessage: (msg) => { this.queue = this.queue.then(() => this.receive(msg)).catch((err) => this.fail(err)); },
      onClose: () => { this.opened = this.pushing = false; this.report(); },
    });
    this.socket.onState(() => this.report());
    this.leaving = (event) => { if (this.unsent()) { this.saveDraft(); event.preventDefault(); } };
    window.addEventListener("beforeunload", this.leaving);
  }

  stop() {
    for (const timer of Object.values(this.timers)) clearTimeout(timer);
    window.removeEventListener("beforeunload", this.leaving);
    this.unregister?.();
    this.broken = true;
  }

  version() { return getSyncedVersion(this.view.state); }
  unsent() { return this.view && !this.broken ? sendableUpdates(this.view.state).length : 0; }

  sendOpen() {
    this.opened = this.pushing = false;
    this.socket.send({ t: "open", doc: this.file, version: this.version(), clientID: this.clientID });
  }

  changed() {
    clearTimeout(this.timers.draft);
    this.timers.draft = setTimeout(() => this.saveDraft(), DRAFT_DELAY);
    this.push();
    this.report();
  }

  // Edits on their way are also kept in this browser, sealed like everything else.
  async saveDraft() {
    if (this.broken) return;
    const version = this.version();
    if (!this.unsent()) { await dropDraft(this.file); return; }
    const draft = { base: this.synced.toString(), text: this.view.state.doc.toString() };
    await putDraft(this.file, version, await this.keys.sealDraft(this.file, draft));
    if (!this.unsent()) await dropDraft(this.file);
  }

  async push() {
    if (!this.opened || this.pushing || this.broken) return;
    const version = this.version();
    const updates = sendableUpdates(this.view.state).slice(0, MAX_PUSH);
    if (!updates.length) return;
    this.pushing = true;
    const sealed = await Promise.all(updates.map(async (u, i) => ({
      clientID: u.clientID, data: await this.keys.sealUpdate(this.file, version + i, u.clientID, u.changes.toJSON()) })));
    // Others' updates may have come in meanwhile: these are then sealed for the wrong version.
    if (this.version() !== version || !this.opened) {
      this.pushing = false;
      this.push();
      return;
    }
    if (!this.socket.send({ t: "push", doc: this.file, version, updates: sealed })) this.pushing = false;
  }

  async receive(msg) {
    if (this.broken) return;
    if (msg.t === "opened") {
      this.opened = true;
      this.role = msg.role;
      this.onRole(msg.role);
      if (msg.version === this.version()) this.push();
    } else if (msg.t === "updates") {
      await this.apply(msg.from, msg.updates);
    } else if (msg.t === "rejected") {
      this.pushing = false;
      if (msg.version > this.version()) this.sendOpen();
      else this.push();
    } else if (msg.t === "peers") {
      this.onPeers(msg.names);
    } else if (msg.t === "reload" || msg.t === "gone") {
      await this.saveDraft();
      this.onReload(msg.t);
    } else if (msg.t === "error") {
      this.pushing = false;
      this.onStatus({ state: "error", message: msg.message });
      clearTimeout(this.timers.retry);
      this.timers.retry = setTimeout(() => this.push(), 10_000);
      return;
    }
    this.report();
  }

  async apply(from, updates) {
    const current = this.version();
    if (from > current) { this.sendOpen(); return; }
    const fresh = updates.slice(current - from);
    if (!fresh.length) { this.push(); return; }
    let synced = this.synced;
    const parsed = [];
    for (const [i, u] of fresh.entries()) {
      const changes = ChangeSet.fromJSON(await this.keys.openUpdate(this.file, current + i, u.clientID, u.data));
      synced = changes.apply(synced);
      parsed.push({ changes, clientID: u.clientID });
    }
    this.synced = synced;
    this.view.dispatch(receiveUpdates(this.view.state, parsed));
    if (fresh.some((u) => u.clientID === this.clientID)) {
      this.pushing = false;
      this.planSnapshot();
      this.saveDraft();
    }
    sawVersion(this.file, this.version());
    this.push();
  }

  planSnapshot() {
    clearTimeout(this.timers.snapshot);
    const due = this.version() - this.snapshotVersion >= SNAPSHOT_EVERY;
    this.timers.snapshot = setTimeout(() => this.snapshot().catch(() => { /* the next one */ }), due ? 0 : SNAPSHOT_IDLE);
  }

  // Keeps the confirmed text on the server, as history and so documents open fast.
  async snapshot(label = null) {
    if (this.role === "viewer" || this.broken) return;
    const version = this.version();
    if (label === null && version <= this.snapshotVersion) return;
    const data = await this.keys.sealText(this.file, version, this.synced.toString());
    await api("POST", `/api/encrypted/files/${this.file}/versions`,
      { version, data, label: label === null ? null : await this.keys.sealLabel(this.file, version, label) });
    this.snapshotVersion = Math.max(this.snapshotVersion, version);
  }

  fail(err) {
    console.error(err);
    this.saveDraft().finally(() => { this.broken = true; this.onBroken(err); });
  }

  report() {
    const waiting = this.unsent();
    if (this.socket.state !== "open") this.onStatus({ state: "offline", waiting });
    else if (!this.opened) this.onStatus({ state: "connecting", waiting });
    else this.onStatus({ state: waiting ? "saving" : "saved", waiting });
  }
}
