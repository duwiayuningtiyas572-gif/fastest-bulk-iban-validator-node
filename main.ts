// Fastest bulk IBAN checksum validator — pure Node.js standard library.
// One pass over the input bytes: spaces are skipped and a-z is folded to
// A-Z as bytes arrive, no strings or regex per line. The mod-97 remainder
// is deferred in quad-digit chunks (flushed every >=4 expanded digits,
// letters count as two digits), so '%' runs about once per four digits
// instead of once per character. Lines that cannot be valid (XX start,
// non-digit check digits, bad character, length > 34) are skipped to the
// next LF with Buffer.indexOf (native memchr).
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';

const name = readdirSync('/input')[0];
const buf = readFileSync('/input/' + name);
const n = buf.length;

// Output is at most 11 bytes per line ("XX INVALID\n"); a typical line
// is longer than that on input, so start at input size and grow rarely
// (many empty / very short lines).
let cap = n + 1024;
let out = Buffer.allocUnsafe(cap);
let op = 0;
let i = 0;

while (i < n) {
  if (op + 11 > cap) {
    const bigger = Buffer.allocUnsafe(cap * 2);
    out.copy(bigger, 0, 0, op);
    out = bigger;
    cap *= 2;
  }

  // --- first non-space character ---
  while (i < n && buf[i] === 32) i++;
  if (i >= n || buf[i] === 10) {
    // Empty line, spaces only, or trailing spaces at EOF: XX INVALID.
    if (i < n) i++; // consume LF
    out[op] = 88; out[op + 1] = 88; out[op + 2] = 32;
    out[op + 3] = 73; out[op + 4] = 78; out[op + 5] = 86;
    out[op + 6] = 65; out[op + 7] = 76; out[op + 8] = 73;
    out[op + 9] = 68; out[op + 10] = 10;
    op += 11;
    continue;
  }
  let f = buf[i++] & 223; // fold a-z onto A-Z; other bytes stay outside
  if (((f - 65) >>> 0) >= 26) {
    // First character is not an ASCII letter: XX INVALID, skip line.
    const nl = buf.indexOf(10, i);
    i = nl === -1 ? n : nl + 1;
    out[op] = 88; out[op + 1] = 88; out[op + 2] = 32;
    out[op + 3] = 73; out[op + 4] = 78; out[op + 5] = 86;
    out[op + 6] = 65; out[op + 7] = 76; out[op + 8] = 73;
    out[op + 9] = 68; out[op + 10] = 10;
    op += 11;
    continue;
  }
  const cc0 = f;
  const v0 = f - 55; // A=10 .. Z=35

  // --- second non-space character ---
  while (i < n && buf[i] === 32) i++;
  if (i >= n || buf[i] === 10) {
    if (i < n) i++;
    out[op] = 88; out[op + 1] = 88; out[op + 2] = 32;
    out[op + 3] = 73; out[op + 4] = 78; out[op + 5] = 86;
    out[op + 6] = 65; out[op + 7] = 76; out[op + 8] = 73;
    out[op + 9] = 68; out[op + 10] = 10;
    op += 11;
    continue;
  }
  f = buf[i++] & 223;
  if (((f - 65) >>> 0) >= 26) {
    const nl = buf.indexOf(10, i);
    i = nl === -1 ? n : nl + 1;
    out[op] = 88; out[op + 1] = 88; out[op + 2] = 32;
    out[op + 3] = 73; out[op + 4] = 78; out[op + 5] = 86;
    out[op + 6] = 65; out[op + 7] = 76; out[op + 8] = 73;
    out[op + 9] = 68; out[op + 10] = 10;
    op += 11;
    continue;
  }
  const cc1 = f;
  const v1 = f - 55;

  // --- check digits (positions 3 and 4) ---
  while (i < n && buf[i] === 32) i++;
  let d2 = -999;
  if (i < n && buf[i] !== 10) d2 = buf[i++] - 48;
  if ((d2 >>> 0) >= 10) {
    // Missing or non-digit check digit: CC INVALID, skip rest of line
    // (unless we are already sitting on the LF / EOF).
    if (d2 !== -999) {
      const nl = buf.indexOf(10, i);
      i = nl === -1 ? n : nl + 1;
    } else if (i < n) {
      i++; // consume LF
    }
    out[op] = cc0; out[op + 1] = cc1; out[op + 2] = 32;
    out[op + 3] = 73; out[op + 4] = 78; out[op + 5] = 86;
    out[op + 6] = 65; out[op + 7] = 76; out[op + 8] = 73;
    out[op + 9] = 68; out[op + 10] = 10;
    op += 11;
    continue;
  }
  while (i < n && buf[i] === 32) i++;
  let d3 = -999;
  if (i < n && buf[i] !== 10) d3 = buf[i++] - 48;
  if ((d3 >>> 0) >= 10) {
    if (d3 !== -999) {
      const nl = buf.indexOf(10, i);
      i = nl === -1 ? n : nl + 1;
    } else if (i < n) {
      i++;
    }
    out[op] = cc0; out[op + 1] = cc1; out[op + 2] = 32;
    out[op + 3] = 73; out[op + 4] = 78; out[op + 5] = 86;
    out[op + 6] = 65; out[op + 7] = 76; out[op + 8] = 73;
    out[op + 9] = 68; out[op + 10] = 10;
    op += 11;
    continue;
  }

  // --- account part: validate + deferred quad-digit mod-97 ---
  // Rearranged order is (account part) followed by (first 4 chars), so
  // feed the account part now and append the first four at end of line.
  let count = 4;
  let rem = 0;
  let chunk = 0;
  let q = 0; // expanded digits currently held in chunk (0..3 between chars)
  let bad = false;
  while (i < n) {
    const b = buf[i++];
    if (b <= 32) {
      if (b === 10) break;
      if (b === 32) continue;
      bad = true; // any other control byte is not [A-Z0-9]
      const nl = buf.indexOf(10, i);
      i = nl === -1 ? n : nl + 1;
      break;
    }
    if (++count > 34) {
      bad = true;
      const nl = buf.indexOf(10, i);
      i = nl === -1 ? n : nl + 1;
      break;
    }
    const d = b - 48;
    if ((d >>> 0) < 10) {
      chunk = chunk * 10 + d;
      if (++q === 4) {
        rem = (rem * 10000 + chunk) % 97;
        chunk = 0;
        q = 0;
      }
      continue;
    }
    f = b & 223;
    if (((f - 65) >>> 0) < 26) {
      chunk = chunk * 100 + (f - 55);
      q += 2;
      if (q === 4) {
        rem = (rem * 10000 + chunk) % 97;
        chunk = 0;
        q = 0;
      } else if (q === 5) {
        rem = (rem * 100000 + chunk) % 97;
        chunk = 0;
        q = 0;
      }
      continue;
    }
    bad = true;
    const nl = buf.indexOf(10, i);
    i = nl === -1 ? n : nl + 1;
    break;
  }

  let valid = false;
  if (!bad && count >= 15) {
    if (q === 1) rem = (rem * 10 + chunk) % 97;
    else if (q === 2) rem = (rem * 100 + chunk) % 97;
    else if (q === 3) rem = (rem * 1000 + chunk) % 97;
    // Append first four chars: letter, letter, digit, digit = 6 digits.
    rem = (rem * 1000000 + ((v0 * 100 + v1) * 10 + d2) * 10 + d3) % 97;
    valid = rem === 1;
  }

  out[op] = cc0; out[op + 1] = cc1; out[op + 2] = 32;
  if (valid) {
    out[op + 3] = 86; out[op + 4] = 65; out[op + 5] = 76;
    out[op + 6] = 73; out[op + 7] = 68; out[op + 8] = 10;
    op += 9;
  } else {
    out[op + 3] = 73; out[op + 4] = 78; out[op + 5] = 86;
    out[op + 6] = 65; out[op + 7] = 76; out[op + 8] = 73;
    out[op + 9] = 68; out[op + 10] = 10;
    op += 11;
  }
}

writeFileSync('/output/' + name.slice(0, -3) + '.out', out.subarray(0, op));
