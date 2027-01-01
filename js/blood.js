// One private instance per processing worker. Typed array views never survive
// a memory.grow and the caller gets an owned copy it can transfer or cache.
export async function openCleaner(bytes) {
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const e = instance.exports;
  e.__wasm_call_ctors?.();
  let capacity = 0,
    ptr = 0;
  return {
    bytes: () => e.memory.buffer.byteLength,
    clear() {
      if (ptr) new Uint8Array(e.memory.buffer, ptr, capacity).fill(0);
    },
    run(rgba, w, h, mode) {
      const kind = ["color", "gray", "bw"].indexOf(mode);
      if (
        kind < 0 ||
        !Number.isInteger(w) ||
        !Number.isInteger(h) ||
        w < 8 ||
        h < 8 ||
        w > 2600 ||
        h > 2600 ||
        rgba.length !== 4 * w * h
      ) {
        throw new RangeError("Unsupported cleanup request");
      }
      const n = w * h,
        line = Math.max(w, h);
      const cols = (12 * n + 4 * line + 7) & ~7;
      const needed = cols + 8 * w;
      if (needed > capacity) {
        if (ptr) e.blood_free(ptr, capacity);
        // Round up to avoid growing the arena for every tiny change in crop.
        capacity = Math.ceil(needed / 1048576) * 1048576;
        ptr = e.blood_alloc(capacity, 16) >>> 0;
        if (!ptr) throw new Error("Insufficient scan memory");
      }
      new Uint8Array(e.memory.buffer, ptr, n * 4).set(rgba);
      const code = e.enhance(
        ptr,
        n * 4,
        ptr + n * 4,
        n,
        ptr + n * 8,
        n,
        ptr + n * 12,
        line,
        ptr + cols,
        w,
        w,
        h,
        kind,
      );
      if (code !== 0) throw new Error("Cleanup failed");
      rgba.set(new Uint8ClampedArray(e.memory.buffer, ptr, n * 4));
      return rgba;
    },
  };
}
