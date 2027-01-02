/**
 * localStorage hand-offs between pages (e.g. DPI -> Network, Features -> Predict) and small
 * per-PCAP caches. Storage errors (private mode, quota) are ignored: hand-offs are best effort.
 * Keys are shared with pages that still use localStorage directly: do not rename them.
 */
export const KEYS = {
  dpiPcap: 'pendingDPIPcap',
  dpiFromNetwork: 'pendingDPIFromNetwork',
  networkPcap: 'pendingNetworkPcap',
  networkFromDPI: 'pendingNetworkFromDPI',
  featuresPcap: 'pendingFeatureExtractionPcap',
  featuresFromDPI: 'pendingFeatureExtractionFromDPI',
  predictPcap: 'pendingPredictOfflinePcap',
  predictReportId: 'pendingPredictOfflineReportId',
  dpiSessions: 'dpiPcapSessions', // { [pcap]: DPI sessionId }
  pcapToReport: 'pcapToReport', // { [pcap]: reportId }
};

export const getItem = (key) => {
  try { return localStorage.getItem(key); } catch (e) { return null; }
};

export const setItem = (key, value) => {
  try { localStorage.setItem(key, String(value)); } catch (e) { /* ignore */ }
};

export const removeItems = (...keys) => {
  keys.forEach((key) => { try { localStorage.removeItem(key); } catch (e) { /* ignore */ } });
};

/** Reads and removes a hand-off value (null when absent). */
export const takeItem = (key) => {
  const value = getItem(key);
  if (value !== null) removeItems(key);
  return value;
};

/** A stored { key: value } map; {} when absent or malformed. */
export const getMap = (key) => {
  try {
    const map = JSON.parse(getItem(key) || '{}');
    return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
  } catch (e) {
    return {};
  }
};

export const setMapEntry = (key, name, value) => {
  const map = getMap(key);
  map[name] = value;
  setItem(key, JSON.stringify(map));
};
