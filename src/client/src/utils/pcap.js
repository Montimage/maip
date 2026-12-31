import { Upload } from 'antd';
import { SERVER_URL, MAX_PCAP_SIZE_BYTES, MAX_PCAP_SIZE_MB } from '../constants';
import notify from './notify';

const PCAP_EXTENSIONS = ['.pcap', '.pcapng', '.cap'];

/** Upload `beforeUpload` check: PCAP extension and size limit. */
export const validatePcapFile = (file) => {
  if (!file || !PCAP_EXTENSIONS.some((ext) => file.name.toLowerCase().endsWith(ext))) {
    notify.error(`"${file?.name || 'File'}" is not a valid PCAP file. Only .pcap, .pcapng, and .cap files are allowed.`, 'Invalid File Type');
    return Upload.LIST_IGNORE;
  }
  if (file.size > MAX_PCAP_SIZE_BYTES) {
    notify.error(`"${file.name}" (${(file.size / (1024 * 1024)).toFixed(2)} MB) exceeds the maximum allowed size of ${MAX_PCAP_SIZE_MB} MB. Please use a smaller file.`, 'File Too Large');
    return Upload.LIST_IGNORE;
  }
  return true;
};

/** Uploads a PCAP; resolves to the server reply ({ pcapFile, alreadyExisted }). */
export const uploadPcap = async (file) => {
  const formData = new FormData();
  formData.append('pcapFile', file);
  const res = await fetch(`${SERVER_URL}/api/pcaps`, { method: 'POST', body: formData });
  if (!res.ok) {
    let msg = await res.text();
    try { const j = JSON.parse(msg); msg = j.error || j.message || msg; } catch { /* plain text */ }
    throw new Error(msg || 'Upload failed');
  }
  return res.json();
};

/** Upload `customRequest` that posts to the PCAP endpoint. */
export const pcapCustomRequest = ({ file, onSuccess, onError }) => {
  uploadPcap(file).then((data) => onSuccess(data), onError);
};

/** The PCAPs visible to the current user: { pcaps: [{ name, type }], samples, userUploads }. */
export const fetchPcapList = async () => {
  const res = await fetch(`${SERVER_URL}/api/pcaps`);
  if (!res.ok) throw new Error(`Failed to list PCAP files (${res.status})`);
  return res.json();
};

/** One entry per name (a user upload wins over a sample), user uploads first, each group sorted. */
export const groupPcaps = (entries) => {
  const byName = new Map();
  for (const item of Array.isArray(entries) ? entries : []) {
    const f = typeof item === 'string' ? { name: item, type: 'sample' } : item;
    const existing = byName.get(f.name);
    if (!existing || (existing.type !== 'user' && f.type === 'user')) byName.set(f.name, f);
  }
  const byNameAsc = (a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  const all = [...byName.values()];
  return [
    ...all.filter((f) => f.type === 'user').sort(byNameAsc),
    ...all.filter((f) => f.type !== 'user').sort(byNameAsc),
  ];
};
