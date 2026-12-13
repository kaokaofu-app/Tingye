// 外层只负责保密和认证。解开后仍是原 JSON，必须再由 study-transfer 校验字段和合并规则。
const magic = [84, 89, 66, 75, 45, 71, 67, 77]; // ASCII TYBK-GCM
const plainLimit = 16 * 1024 * 1024;
const headerSize = 48, tagSize = 16, rounds = 600000;
const overhead = headerSize + tagSize;
const broken = '加密备份不完整或格式有误，请重新选择原始文件。';
const unsupported = '此环境无法安全处理加密备份。请在支持 Web Crypto 的浏览器中通过 HTTPS 打开听页。';
const unavailable = '无法完成加密，未下载文件。请检查浏览器的加密功能。';

export function requireBackupCrypto() {
  const crypto = globalThis.crypto;
  // 浏览器必须明确报告安全上下文。Node 的独立兼容性测试使用同一套原生 Web Crypto。
  if (globalThis.isSecureContext === false ||
      (typeof window !== 'undefined' && globalThis.isSecureContext !== true) ||
      typeof crypto?.getRandomValues !== 'function' ||
      ['importKey', 'deriveKey', 'encrypt', 'decrypt'].some(name => typeof crypto.subtle?.[name] !== 'function')) {
    throw Error(unsupported);
  }
  return crypto;
}

function checkSize(file, extra) {
  if (!file || !Number.isSafeInteger(file.size) || file.size < 1 ||
      typeof file.arrayBuffer !== 'function' || typeof file.slice !== 'function') {
    throw Error('请选择听页导出的备份文件。');
  }
  if (file.size > plainLimit + extra) throw Error('备份内容超过 16 MB，请检查是否选错文件。');
}

async function bytesOf(blob) {
  let data;
  try { data = await blob.arrayBuffer(); }
  catch { throw Error('无法读取备份，请重新选择文件。'); }
  if (data.byteLength !== blob.size) throw Error(broken);
  return new Uint8Array(data);
}

function matches(bytes) {
  return magic.every((value, i) => bytes[i] === value);
}

function verifyHeader(header, size) {
  if (header.length !== headerSize || !matches(header)) throw Error(broken);
  if (header[8] !== 1) throw Error('当前版本不支持这份加密备份，请使用可识别该版本的听页。');
  const view = new DataView(header.buffer, header.byteOffset, headerSize);
  // 先拒绝篡改的算法、成本和长度。解密不采纳文件声明的任意迭代次数或内存分配量。
  if (header[9] !== 1 || header[10] !== 1 || header[11] !== tagSize ||
      view.getUint32(12) !== rounds || view.getUint32(16) !== size - overhead ||
      size <= overhead || size > plainLimit + overhead) throw Error(broken);
}

export async function encryptedBackup(file) {
  checkSize(file, overhead);
  // 只读头部，辨认被聊天工具改名的文件。扩展名仍为 .tybak 时，损坏的标识不回退到明文。
  const header = await bytesOf(file.slice(0, headerSize));
  if (!matches(header)) {
    if (/\.tybak$/i.test(file.name ?? '')) throw Error(broken);
    checkSize(file, 0);
    return false;
  }
  verifyHeader(header, file.size);
  return true;
}

function passwordBytes(password, setting) {
  if (typeof password !== 'string') throw Error('请输入备份密码。');
  // 按 Unicode 码点计数，不裁剪空格。拒绝会被 TextEncoder 静默替换的孤立代理项。
  const length = password.length > 512 ? 513 : [...password].length;
  if (length > 256) throw Error('备份密码最多 256 个字符。');
  if (!password.trim()) throw Error('请输入备份密码。');
  if (/[\ud800-\udfff]/u.test(password)) throw Error('密码含无效字符，请重新输入。');
  if (setting && length < 12) throw Error('请设置至少 12 个字符的备份密码。');
  return new TextEncoder().encode(password);
}

async function keyFor(subtle, bytes, header, usage) {
  let base;
  try { base = await subtle.importKey('raw', bytes, 'PBKDF2', false, ['deriveKey']); }
  finally { bytes.fill(0); }
  return subtle.deriveKey(
    {name:'PBKDF2', hash:'SHA-256', iterations:rounds, salt:header.subarray(20, 36)},
    base, {name:'AES-GCM', length:256}, false, [usage]
  );
}

function algorithm(header) {
  // 关联数据覆盖整个版本头，包括盐、IV 和明文长度。128 位标签由 Web Crypto 附在密文末尾。
  return {name:'AES-GCM', iv:header.subarray(36, 48), additionalData:header, tagLength:128};
}

export async function encryptBackup(blob, password) {
  const crypto = requireBackupCrypto();
  checkSize(blob, 0);
  const bytes = passwordBytes(password, true);
  let data;
  try {
    const header = new Uint8Array(headerSize);
    header.set([...magic, 1, 1, 1, tagSize]);
    const view = new DataView(header.buffer);
    view.setUint32(12, rounds);
    view.setUint32(16, blob.size);
    // 每次独立生成 16 字节盐和 12 字节 IV，重复导出同一快照也不会复用它们。
    crypto.getRandomValues(header.subarray(20, 36));
    crypto.getRandomValues(header.subarray(36, 48));
    const key = await keyFor(crypto.subtle, bytes, header, 'encrypt');
    data = await bytesOf(blob);
    const cipher = await crypto.subtle.encrypt(algorithm(header), key, data);
    if (cipher.byteLength !== data.byteLength + tagSize) throw Error(unavailable);
    return new Blob([header, cipher], {type:'application/octet-stream'});
  } catch { throw Error(unavailable); }
  finally { bytes.fill(0); data?.fill(0); }
}

export async function decryptBackup(file, password) {
  const crypto = requireBackupCrypto();
  checkSize(file, overhead);
  const data = await bytesOf(file);
  const header = data.subarray(0, headerSize);
  // 以本次实际读到的内容复核，不能信任更早的文件识别结果。
  verifyHeader(header, data.byteLength);
  const bytes = passwordBytes(password, false);
  let plain;
  try {
    const key = await keyFor(crypto.subtle, bytes, header, 'decrypt');
    plain = new Uint8Array(await crypto.subtle.decrypt(algorithm(header), key, data.subarray(headerSize)));
    if (plain.byteLength !== data.byteLength - overhead) throw Error(broken);
    return new Blob([plain], {type:'application/json;charset=utf-8'});
  } catch { throw Error('备份密码不正确，或文件已损坏。未导入任何记录。'); }
  finally { bytes.fill(0); plain?.fill(0); }
}
