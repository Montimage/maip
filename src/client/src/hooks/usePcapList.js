import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchPcapList } from '../utils/pcap';

/**
 * The PCAP files visible to the current user ([{ name, type }]), loaded once `enabled` is true
 * (pass the auth "loaded" flag so the request carries the session token).
 * Returns { pcaps, reload, error }; reload() resolves once the list is refreshed.
 */
export default function usePcapList(enabled = true) {
  const [pcaps, setPcaps] = useState([]);
  const [error, setError] = useState(null);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const reload = useCallback(async () => {
    try {
      const data = await fetchPcapList();
      if (!mounted.current) return;
      setPcaps(Array.isArray(data && data.pcaps) ? data.pcaps : []);
      setError(null);
    } catch (e) {
      if (mounted.current) setError(e);
    }
  }, []);

  useEffect(() => { if (enabled) reload(); }, [enabled, reload]);

  return { pcaps, reload, error };
}
