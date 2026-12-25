// Argon2id away from the page, which it would freeze for a second or more (ARCHITECTURE.md §15.1).
import { argon2id } from "../../vendor/noble/argon2.mjs";

self.onmessage = ({ data }) => {
  const { id, password, salt, params } = data;
  try {
    const key = argon2id(password, salt, { t: params.t, m: params.m, p: params.p, dkLen: 32 });
    self.postMessage({ id, key }, [key.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err?.message ?? err) });
  }
};
