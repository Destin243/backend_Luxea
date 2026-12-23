const crypto = require('crypto');

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const encodeBase32 = (buffer) => {
  let bits = 0, value = 0, output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { output += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits) output += alphabet[(value << (5 - bits)) & 31];
  return output;
};
const decodeBase32 = (text) => {
  let bits = 0, value = 0; const out = [];
  for (const char of String(text).replace(/=+$/,'').toUpperCase()) {
    const idx = alphabet.indexOf(char); if (idx < 0) throw new Error('Invalid base32');
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
};
const chiffrer = (secret) => {
  const key = crypto.createHash('sha256').update(process.env.JWT_SECRET || '').digest();
  const iv = crypto.randomBytes(12); const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString('base64url')).join('.');
};
const dechiffrer = (blob) => {
  const [ivText, tagText, dataText] = String(blob).split('.');
  const key = crypto.createHash('sha256').update(process.env.JWT_SECRET || '').digest();
  const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(ivText, 'base64url'), key);
  decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(dataText, 'base64url')), decipher.final()]).toString('utf8');
};
const genererCode = (secret, timeStep = Math.floor(Date.now() / 30000)) => {
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(timeStep));
  const hmac = crypto.createHmac('sha1', decodeBase32(secret)).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 15;
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
};
const verifierCode = (secret, code) => {
  if (!/^\d{6}$/.test(String(code || ''))) return false;
  for (let drift = -1; drift <= 1; drift++) {
    const expected = Buffer.from(genererCode(secret, Math.floor(Date.now() / 30000) + drift));
    const supplied = Buffer.from(String(code));
    if (crypto.timingSafeEqual(expected, supplied)) return true;
  }
  return false;
};
const nouveauSecret = () => encodeBase32(crypto.randomBytes(20));
const nouveauCodeRecuperation = () => crypto.randomBytes(5).toString('hex').toUpperCase();
module.exports = { chiffrer, dechiffrer, genererCode, verifierCode, nouveauSecret, nouveauCodeRecuperation };
