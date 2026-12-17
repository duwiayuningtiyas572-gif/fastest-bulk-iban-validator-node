// Bulk IBAN checksum validator — WebAssembly core.
//
// This file is the source of the WebAssembly module embedded
// (base64) in ../main.ts. Rebuild it with:
//
//   clang --target=wasm32 -O3 -nostdlib -s \
//     -Wl,--no-entry -Wl,--export=process -Wl,--export-memory \
//     -Wl,--initial-memory=16777216 -o iban.wasm src/iban.c
//
// Algorithm — one pass over the raw input bytes, no allocation:
//
// * Spaces are skipped and a-z is folded to A-Z as bytes arrive, so
//   "strip spaces and uppercase first" costs no extra pass and no
//   string is ever built.
// * The first four characters are folded into `head`, their 6-digit
//   expansion (two letters worth 10-35, then the two check digits).
//   The body is accumulated into `v` with the mod-97 reduction
//   deferred until v passes 4*10^7 (v * 100 + 35 still fits in
//   32 bits), so the hot loop pays for a `%` only every few
//   characters instead of every character. No BigInt anywhere.
// * Four body digits at a time are recognised with two SWAR mask
//   tests on one 32-bit load and folded in with a single
//   v = v * 10000 + quad step — the common case for compact and
//   group-of-four layouts alike.
// * The rearranged IBAN is body-then-head and the head expands to
//   exactly 6 digits, so the final remainder is
//   ((v % 97) * 27 + head) % 97 with 27 = 10^6 mod 97. The first
//   four characters never need to be stored or revisited.
// * A line is valid iff it has 15..34 non-space characters, matches
//   [A-Z]{2}[0-9]{2}[A-Z0-9]+ after folding, and that remainder
//   is 1. No country list or country length is consulted, and
//   check digits 00, 01 and 99 pass when the checksum does. Any
//   byte >= 128 (a letter outside A-Z) or punctuation fails the
//   pattern; a line whose first two non-space characters are not
//   both ASCII letters answers XX INVALID, empty and spaces-only
//   lines included.
// * Answers are written as wide 32-bit stores into the output
//   region. If the output would pass out_limit, process returns
//   -1 and the caller grows memory and reruns (only a pathological
//   all-empty-lines input can trigger that).

typedef struct __attribute__((packed)) { unsigned v; } U32;

static const unsigned char *skip_line(const unsigned char *p,
                                      const unsigned char *end) {
  while (p < end && *p != 10) p++;
  return p < end ? p + 1 : p;
}

static unsigned char *put_xx(unsigned char *o) {
  ((U32 *)o)->v = 88u | (88u << 8) | (32u << 16) | (73u << 24);
  ((U32 *)(o + 4))->v = 78u | (86u << 8) | (65u << 16) | (76u << 24);
  ((U32 *)(o + 8))->v = 73u | (68u << 8) | (10u << 16);
  return o + 11;
}

static unsigned char *put_invalid(unsigned char *o, unsigned c0, unsigned c1) {
  ((U32 *)o)->v = c0 | (c1 << 8) | (32u << 16) | (73u << 24);
  ((U32 *)(o + 4))->v = 78u | (86u << 8) | (65u << 16) | (76u << 24);
  ((U32 *)(o + 8))->v = 73u | (68u << 8) | (10u << 16);
  return o + 11;
}

__attribute__((export_name("process")))
int process(const unsigned char *in, int len, unsigned char *out,
            unsigned char *out_limit) {
  const unsigned char *p = in;
  const unsigned char *end = in + len;
  unsigned char *o = out;
  while (p < end) {
    if (o + 12 > out_limit) return -1;
    unsigned char x;
    while (p < end && (x = *p) == 32) p++;
    if (p >= end) break; // trailing spaces after the last LF
    if (x == 10) {       // empty or spaces-only line
      p++;
      o = put_xx(o);
      continue;
    }
    unsigned c0 = x;
    if (c0 >= 97 && c0 <= 122) c0 -= 32;
    if (c0 < 65 || c0 > 90) { // fewer than 2 leading ASCII letters
      p = skip_line(p, end);
      o = put_xx(o);
      continue;
    }
    p++;
    while (p < end && *p == 32) p++;
    if (p >= end) { // one letter, then EOF
      o = put_xx(o);
      break;
    }
    unsigned c1 = *p;
    if (c1 >= 97 && c1 <= 122) c1 -= 32;
    if (c1 < 65 || c1 > 90) {
      p = skip_line(p, end);
      o = put_xx(o);
      continue;
    }
    p++;

    // Check digits: both must be digits.
    while (p < end && *p == 32) p++;
    x = p < end ? *p : 10;
    if (x < 48 || x > 57) {
      p = skip_line(p, end);
      o = put_invalid(o, c0, c1);
      continue;
    }
    unsigned d2 = x - 48;
    p++;
    while (p < end && *p == 32) p++;
    x = p < end ? *p : 10;
    if (x < 48 || x > 57) {
      p = skip_line(p, end);
      o = put_invalid(o, c0, c1);
      continue;
    }
    // Head expansion: (L0, L1, d2, d3) as a 6-digit number.
    unsigned head = ((c0 - 55) * 100 + (c1 - 55)) * 100 + d2 * 10 + (x - 48);
    p++;

    // Body: accumulate with deferred mod-97 reduction.
    unsigned v = 0;
    int cnt = 4, bad = 0;
    while (p < end) {
      if (p + 4 <= end) {
        unsigned w = ((const U32 *)p)->v;
        // All four bytes ASCII digits? High nibbles all 0x3, and
        // adding 6 carries none of them out of 0x3x (0x3a..0x3f
        // would carry to 0x4x), so the low nibbles are 0..9.
        if ((w & 0xf0f0f0f0u) == 0x30303030u &&
            ((w + 0x06060606u) & 0xf0f0f0f0u) == 0x30303030u) {
          unsigned d = w - 0x30303030u;
          if (v > 400000u) v %= 97u;
          v = v * 10000u + (d & 15u) * 1000u + ((d >> 8) & 15u) * 100u +
              ((d >> 16) & 15u) * 10u + (d >> 24);
          p += 4;
          cnt += 4;
          if (cnt > 34) {
            bad = 1;
            p = skip_line(p, end);
            break;
          }
          continue;
        }
      }
      x = *p++;
      if (__builtin_expect(x >= 48 && x <= 57, 1)) {
        if (v > 40000000u) v %= 97u;
        v = v * 10u + (x - 48);
        if (++cnt > 34) {
          bad = 1;
          p = skip_line(p, end);
          break;
        }
      } else if (x == 32) {
        // space anywhere: stripped
      } else if (x >= 65 && x <= 90) {
        if (v > 40000000u) v %= 97u;
        v = v * 100u + (x - 55);
        if (++cnt > 34) {
          bad = 1;
          p = skip_line(p, end);
          break;
        }
      } else if (x >= 97 && x <= 122) {
        if (v > 40000000u) v %= 97u;
        v = v * 100u + (x - 87);
        if (++cnt > 34) {
          bad = 1;
          p = skip_line(p, end);
          break;
        }
      } else if (x == 10) {
        break;
      } else {
        bad = 1;
        p = skip_line(p, end);
        break;
      }
    }

    if (!bad && cnt >= 15 && ((v % 97u) * 27u + head) % 97u == 1u) {
      ((U32 *)o)->v = c0 | (c1 << 8) | (32u << 16) | (86u << 24);
      ((U32 *)(o + 4))->v = 65u | (76u << 8) | (73u << 16) | (68u << 24);
      o[8] = 10;
      o += 9;
    } else {
      o = put_invalid(o, c0, c1);
    }
  }
  return (int)(o - out);
}
