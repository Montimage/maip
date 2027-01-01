"""Feature extraction v2 on a small hand-written mmt-probe report with known answers.
Run: python -m unittest discover -s src/server/deep-learning/tests"""
import os
import sys
import tempfile
import unittest

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import features_v2 as fv  # noqa: E402

SRC = '"/x/capture.pcap"'


def ipv4(t, sid, d, tot, src='10.0.0.1', dst='10.0.0.2', hdr=20):
    return f'1000,3,{SRC},{t},"ipv4-event",4,{sid},{d},{t},{t},{hdr},{tot},"{src}","{dst}"'


def tcp(t, sid, d, sport, dport, payload, syn=0, ack=1, fin=0):
    return f'1000,3,{SRC},{t},"tcp-event",{sport},{dport},{payload},{fin},{syn},0,0,{ack},0,0,0,{sid},{d}'


# Session 1: client (direction 0) sends 3 packets 10 ms and 40 ms apart; server answers once.
# Session 2: a single packet, in a capture where session 1 packets are interleaved with it
# (v1 measured inter-arrival across sessions; v2 must not).
ROWS = [
    ipv4(100.000, 1, 0, 60), tcp(100.000, 1, 0, 40000, 80, 0, syn=1, ack=0),
    ipv4(100.005, 2, 0, 40, src='10.0.0.9'), tcp(100.005, 2, 0, 50000, 443, 0, syn=1, ack=0),
    ipv4(100.010, 1, 0, 120), tcp(100.010, 1, 0, 40000, 80, 80),
    ipv4(100.020, 1, 1, 1500, src='10.0.0.2', dst='10.0.0.1'), tcp(100.020, 1, 1, 80, 40000, 1460),
    ipv4(100.050, 1, 0, 20), tcp(100.050, 1, 0, 40000, 80, 0, fin=1),
    '10,1,"security report line, ignored"',
]


class FeaturesV2(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fd, cls.path = tempfile.mkstemp(suffix='.csv')
        with os.fdopen(fd, 'w') as f:
            f.write('\n'.join(ROWS) + '\n')
        cls.ips, cls.f = fv.extract(cls.path)
        cls.row = lambda self, s, d: cls.f[(cls.f['ip.session_id'] == s) & (cls.f['meta.direction'] == d)].iloc[0]

    @classmethod
    def tearDownClass(cls):
        os.remove(cls.path)

    def test_columns_and_order(self):
        self.assertEqual(list(self.f.columns), fv.KEYS + fv.FEATURES)
        self.assertEqual(len(self.f), 3)                  # (1,0), (1,1), (2,0)
        self.assertTrue(np.isfinite(self.f[fv.FEATURES].values).all())

    def test_volume_and_rates(self):
        r = self.row(1, 0)
        self.assertEqual(r['pkts'], 3)
        self.assertEqual(r['bytes'], 200)
        self.assertEqual(r['payload_bytes'], 40 + 100 + 0)   # tot_len - header_len, never negative
        self.assertAlmostEqual(r['duration'], 0.05, places=6)
        self.assertAlmostEqual(r['byte_rate'], 200 / 0.05, places=3)   # bytes, not packets
        self.assertAlmostEqual(r['pkts_rate'], 3 / 0.05, places=3)

    def test_inter_arrival_is_per_flow(self):
        r = self.row(1, 0)
        self.assertAlmostEqual(r['iat_mean_ms'], 25.0, places=3)      # (10 + 40) / 2, session 2 ignored
        self.assertAlmostEqual(r['iat_min_ms'], 10.0, places=3)
        self.assertAlmostEqual(r['iat_max_ms'], 40.0, places=3)
        self.assertAlmostEqual(r['iat_frac_10_50ms'], 1.0)

    def test_single_packet_flow_has_finite_rates(self):
        r = self.row(2, 0)
        self.assertEqual(r['pkts'], 1)
        self.assertEqual(r['duration'], 0)
        self.assertAlmostEqual(r['pkts_rate'], 1 / fv.MIN_DURATION)
        self.assertEqual(r['iat_mean_ms'], 0)
        self.assertEqual(r['rev_pkts'], 0)
        self.assertEqual(r['pkts_ratio'], 1.0)

    def test_tcp_payload_bins_include_zero(self):
        r = self.row(1, 0)
        self.assertAlmostEqual(r['payload_frac_0'], 2 / 3)           # SYN and FIN carry no payload
        self.assertAlmostEqual(r['payload_frac_64_150'], 1 / 3)
        self.assertAlmostEqual(self.row(1, 1)['payload_frac_ge_1400'], 1.0)

    def test_flags_and_port_ranges(self):
        r = self.row(1, 0)
        self.assertAlmostEqual(r['flag_syn_frac'], 1 / 3)
        self.assertAlmostEqual(r['flag_fin_frac'], 1 / 3)
        self.assertEqual((r['sport_dynamic'], r['dport_wellknown']), (0, 1))
        self.assertEqual(r['sport_registered'], 1)                    # 40000
        s = self.row(1, 1)
        self.assertEqual((s['sport_wellknown'], s['dport_registered']), (1, 1))

    def test_reverse_direction(self):
        r = self.row(1, 0)
        self.assertEqual(r['rev_pkts'], 1)
        self.assertEqual(r['rev_bytes'], 1500)
        self.assertAlmostEqual(r['pkts_ratio'], 3 / 4)

    def test_no_identity_features(self):
        for name in fv.FEATURES:
            self.assertNotRegex(name, r'(^ip\.|session|port$|src|dst|time$)')

    def test_ips_kept_for_display(self):
        row = self.ips[(self.ips['ip.session_id'] == 2)].iloc[0]
        self.assertEqual(row['ip'], ['10.0.0.9', '10.0.0.2'])

    def test_deterministic(self):
        _, again = fv.extract(self.path)
        self.assertTrue(again.equals(self.f))

    def test_empty_report(self):
        fd, path = tempfile.mkstemp(suffix='.csv')
        os.close(fd)
        try:
            ips, f = fv.extract(path)
            self.assertEqual(len(f), 0)
            self.assertEqual(list(f.columns), fv.KEYS + fv.FEATURES)
        finally:
            os.remove(path)


class ContextFeatures(unittest.TestCase):
    """add_context on a small table: one source opening many tiny flows to one server, plus normal flows."""

    def table(self):
        import pandas as pd
        rows = []
        for i in range(10):              # attacker 10.0.0.66 -> server 10.0.0.2:80, tiny flows at t=i..i+0.5
            rows.append(dict(src='10.0.0.66', dst='10.0.0.2', sport=40000 + i, dport=80, t0=float(i), t1=i + 0.5,
                             pkts=2, payload_bytes=0, duration=0.5, flag_rst_frac=0.5, flag_syn_frac=0.5))
        rows.append(dict(src='10.0.0.1', dst='10.0.0.2', sport=50000, dport=80, t0=0.0, t1=20.0,
                         pkts=40, payload_bytes=5000, duration=20.0, flag_rst_frac=0.0, flag_syn_frac=0.05))
        rows.append(dict(src='10.0.0.1', dst='10.0.0.3', sport=50001, dport=443, t0=0.0, t1=30.0,
                         pkts=4, payload_bytes=20, duration=30.0, flag_rst_frac=0.0, flag_syn_frac=0.0))
        return pd.DataFrame(rows)

    def test_counts(self):
        d = fv.add_context(self.table())
        a, n = d.iloc[0], d.iloc[10]
        self.assertEqual(a['ctx_src_flows'], 10)
        self.assertEqual(a['ctx_src_dsts'], 1)
        self.assertEqual(a['ctx_src_dports'], 1)
        self.assertEqual(a['ctx_dst_flows'], 11)
        self.assertEqual(a['ctx_dst_srcs'], 2)
        self.assertEqual(a['ctx_dst_dports'], 1)                       # 10.0.0.2 only hit on port 80
        self.assertAlmostEqual(a['ctx_dst_small_frac'], 10 / 11)
        self.assertAlmostEqual(a['ctx_dst_syn_nodata_frac'], 10 / 11)
        self.assertEqual(a['ctx_pair_flows'], 10)
        self.assertEqual(a['ctx_pair_small_frac'], 1.0)
        self.assertEqual(a['ctx_pair_rst_frac'], 1.0)
        self.assertEqual(a['ctx_pair_syn_nodata_frac'], 1.0)
        self.assertEqual(n['ctx_src_flows'], 2)
        self.assertEqual(n['ctx_src_dsts'], 2)
        self.assertAlmostEqual(a['ctx_src_flow_rate'], 10 / 30.0)

    def test_scan_ports(self):
        import pandas as pd
        rows = [dict(src='10.0.0.66', dst='10.0.0.5', sport=40000, dport=p, t0=0.0, t1=0.01, pkts=1,
                     payload_bytes=0, duration=0.01, flag_rst_frac=0.0, flag_syn_frac=1.0) for p in range(20, 120)]
        d = fv.add_context(pd.DataFrame(rows))
        self.assertEqual(d.iloc[0]['ctx_dst_dports'], 100)
        self.assertEqual(d.iloc[0]['ctx_dst_syn_nodata_frac'], 1.0)

    def test_concurrency_and_slow(self):
        d = fv.add_context(self.table())
        self.assertEqual(d.iloc[0]['ctx_dst_concurrent'], 2)     # itself + the long normal flow
        self.assertEqual(d.iloc[10]['ctx_dst_concurrent'], 1)    # at t=10 no attack flow is open
        self.assertEqual(d.iloc[11]['ctx_pair_slow_frac'], 1.0)  # 30 s, 20 bytes
        self.assertEqual(d.iloc[10]['ctx_pair_slow_frac'], 0.0)

    def test_extract_with_context(self):
        fd, path = tempfile.mkstemp(suffix='.csv')
        with os.fdopen(fd, 'w') as f:
            f.write('\n'.join(ROWS) + '\n')
        try:
            ips, f = fv.extract_with_context(path)
        finally:
            os.remove(path)
        self.assertEqual(list(f.columns), fv.KEYS + fv.ALL_FEATURES)
        self.assertTrue(np.isfinite(f[fv.ALL_FEATURES].values).all())
        self.assertEqual(set(ips.columns), set(fv.KEYS + ['ip'] + fv.META))
        r = ips[(ips['ip.session_id'] == 1) & (ips['meta.direction'] == 0)].iloc[0]
        self.assertEqual((r['src'], r['dst'], r['sport'], r['dport']), ('10.0.0.1', '10.0.0.2', 40000, 80))


if __name__ == '__main__':
    unittest.main()
