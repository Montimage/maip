/**
 * PCAP/pcapng link-layer detection and LINUX_SLL → Ethernet conversion.
 *
 * mmt tools cannot extract TCP/UDP attributes from LINUX_SLL (Linux cooked v1,
 * e.g. captures made with `tcpdump -i any`); only IP-level attributes work.
 * Such files are rewritten to Ethernet (EN10MB) with tcprewrite before analysis.
 */
const fs = require('fs');
const path = require('path');
const { runFile } = require('./safeExec');

// Classic pcap global header magic numbers (read as little-endian)
const MAGIC_LE = 0xa1b2c3d4;
const MAGIC_LE_NS = 0xa1b23c4d;
const MAGIC_BE = 0xd4c3b2a1;
const MAGIC_BE_NS = 0x4d3cb2a1;

// pcapng
const PCAPNG_MAGIC = 0x0a0d0d0a; // Section Header Block type
const PCAPNG_BOM = 0x1a2b3c4d; // byte-order magic
const PCAPNG_IDB_TYPE = 0x00000001; // Interface Description Block type

const LINUX_SLL_LINK_TYPE = 113;
const ETHERNET_LINK_TYPE = 1;

// Link type of the first Interface Description Block, which follows the Section Header Block
function getPcapngLinkType(fd) {
  const shb = Buffer.alloc(12);
  if (fs.readSync(fd, shb, 0, 12, 0) < 12) return null;

  let littleEndian;
  if (shb.readUInt32LE(8) === PCAPNG_BOM) littleEndian = true;
  else if (shb.readUInt32BE(8) === PCAPNG_BOM) littleEndian = false;
  else return null;

  const u32 = (buf, off) => (littleEndian ? buf.readUInt32LE(off) : buf.readUInt32BE(off));
  const u16 = (buf, off) => (littleEndian ? buf.readUInt16LE(off) : buf.readUInt16BE(off));

  const shbLen = u32(shb, 4);
  if (shbLen < 28 || shbLen > 0x10000) return null;

  const idb = Buffer.alloc(12);
  if (fs.readSync(fd, idb, 0, 12, shbLen) < 12) return null;
  if (u32(idb, 0) !== PCAPNG_IDB_TYPE) return null;
  return u16(idb, 8);
}

/** Numeric link-layer type of a pcap/pcapng file, or null if unrecognised. */
function getPcapLinkType(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(24);
    if (fs.readSync(fd, header, 0, 24, 0) < 24) return null;
    const magic = header.readUInt32LE(0);
    if (magic === PCAPNG_MAGIC) return getPcapngLinkType(fd);
    if (magic === MAGIC_LE || magic === MAGIC_LE_NS) return header.readUInt32LE(20);
    if (magic === MAGIC_BE || magic === MAGIC_BE_NS) return header.readUInt32BE(20);
    return null;
  } catch (_) {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (_) { /* ignore */ }
    }
  }
}

const isLinuxSll = (filePath) => getPcapLinkType(filePath) === LINUX_SLL_LINK_TYPE;

/** Rewrites a LINUX_SLL capture to Ethernet in `outputDir`; returns the new path. */
async function convertSllToEthernet(inputPath, outputDir) {
  const ext = path.extname(inputPath) || '.pcap';
  const base = path.basename(inputPath, ext);
  // Unique name so concurrent jobs on the same pcap don't overwrite or delete each other's file
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const convertedPath = path.join(outputDir || path.dirname(inputPath), `${base}_eth_${suffix}${ext}`);
  try {
    await runFile('tcprewrite', [
      '--dlt=enet',
      '--enet-dmac=00:00:00:00:00:01',
      '--enet-smac=00:00:00:00:00:02',
      `--infile=${inputPath}`,
      `--outfile=${convertedPath}`,
    ]);
  } catch (e) {
    if (e.code === 'ENOENT') {
      throw new Error('tcprewrite not found (install the tcpreplay package)');
    }
    throw new Error(`tcprewrite failed: ${e.stderr || e.message}`);
  }
  return convertedPath;
}

/**
 * Converts `inputPath` to Ethernet if it uses LINUX_SLL.
 * Returns { path, converted, linkType }; on failure keeps the original file.
 */
async function ensureEthernetPcap(inputPath, outputDir, label = '[pcap-preprocess]') {
  const linkType = getPcapLinkType(inputPath);
  if (linkType !== LINUX_SLL_LINK_TYPE) {
    return { path: inputPath, converted: false, linkType };
  }
  const start = Date.now();
  try {
    const converted = await convertSllToEthernet(inputPath, outputDir);
    console.log(`${label} LINUX_SLL detected in ${path.basename(inputPath)}, converted to Ethernet in ${Date.now() - start} ms`);
    return { path: converted, converted: true, linkType };
  } catch (e) {
    console.warn(`${label} ${e.message}; continuing with the original pcap`);
    return { path: inputPath, converted: false, linkType };
  }
}

/** Deletes a converted file returned by ensureEthernetPcap (no-op if not converted). */
function cleanupConvertedPcap(result) {
  if (result && result.converted) {
    fs.promises.unlink(result.path).catch(() => {});
  }
}

module.exports = {
  getPcapLinkType,
  isLinuxSll,
  convertSllToEthernet,
  ensureEthernetPcap,
  cleanupConvertedPcap,
  LINUX_SLL_LINK_TYPE,
  ETHERNET_LINK_TYPE,
};
