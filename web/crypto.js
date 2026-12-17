// Замена node:crypto для браузера. Хеш нужен только чтобы заметить, что площадка
// изменила запись при повторной загрузке, поэтому достаточно быстрого некриптографического
// 53-битного хеша (cyrb53) — синхронного, в отличие от crypto.subtle.
function cyrb53(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

export function createHash() {
  let data = '';
  return {
    update(chunk) {
      data += chunk;
      return this;
    },
    digest() {
      return cyrb53(data).toString(16).padStart(14, '0') + cyrb53(data, 1).toString(16).padStart(14, '0');
    },
  };
}
