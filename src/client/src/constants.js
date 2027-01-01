// Use REACT_APP_API_URL if set, else default to localhost for local dev
const SERVER_URL = process.env.REACT_APP_API_URL || "http://localhost:31057";

const AD_FEATURES_DESCRIPTIONS = {
  'ip.session_id': { description: "Session ID (flow key, not a model input)", type: 'categorical', group: 'key' },
  'meta.direction': { description: "Direction of the flow within its session, 0 or 1 (flow key)", type: 'categorical', group: 'key' },
  'ip': { description: "Source and destination IP addresses (shown, not a model input)", type: 'categorical', group: 'key' },
  'pkts': { description: "Packets in the flow", type: 'numerical', group: 'flow' },
  'bytes': { description: "Bytes in the flow (IP total length)", type: 'numerical', group: 'flow' },
  'payload_bytes': { description: "Transport payload bytes in the flow", type: 'numerical', group: 'flow' },
  'duration': { description: "Time between the first and last packet (s)", type: 'numerical', group: 'flow' },
  'pkts_rate': { description: "Packets per second (duration floored at 1 ms)", type: 'numerical', group: 'flow' },
  'byte_rate': { description: "Bytes per second (duration floored at 1 ms)", type: 'numerical', group: 'flow' },
  'pkt_len_mean': { description: "Mean IP packet length (bytes)", type: 'numerical', group: 'flow' },
  'pkt_len_std': { description: "Standard deviation of the IP packet length (bytes)", type: 'numerical', group: 'flow' },
  'pkt_len_min': { description: "Smallest IP packet (bytes)", type: 'numerical', group: 'flow' },
  'pkt_len_max': { description: "Largest IP packet (bytes)", type: 'numerical', group: 'flow' },
  'iat_mean_ms': { description: "Mean time between consecutive packets of the flow (ms)", type: 'numerical', group: 'flow' },
  'iat_std_ms': { description: "Standard deviation of the time between packets (ms)", type: 'numerical', group: 'flow' },
  'iat_min_ms': { description: "Shortest time between packets (ms)", type: 'numerical', group: 'flow' },
  'iat_max_ms': { description: "Longest time between packets (ms)", type: 'numerical', group: 'flow' },
  'iat_frac_0_1ms': { description: "Share of times between packets of 0-1 ms", type: 'numerical', group: 'flow' },
  'iat_frac_1_10ms': { description: "Share of times between packets of 1-10 ms", type: 'numerical', group: 'flow' },
  'iat_frac_10_50ms': { description: "Share of times between packets of 10-50 ms", type: 'numerical', group: 'flow' },
  'iat_frac_50_100ms': { description: "Share of times between packets of 50-100 ms", type: 'numerical', group: 'flow' },
  'iat_frac_100_250ms': { description: "Share of times between packets of 100-250 ms", type: 'numerical', group: 'flow' },
  'iat_frac_250_500ms': { description: "Share of times between packets of 250-500 ms", type: 'numerical', group: 'flow' },
  'iat_frac_500_1000ms': { description: "Share of times between packets of 500-1000 ms", type: 'numerical', group: 'flow' },
  'iat_frac_1000_5000ms': { description: "Share of times between packets of 1000-5000 ms", type: 'numerical', group: 'flow' },
  'iat_frac_ge_5000ms': { description: "Share of times between packets of 5 s or more", type: 'numerical', group: 'flow' },
  'tcp_pkts_frac': { description: "Share of the packets that are TCP", type: 'numerical', group: 'flow' },
  'tcp_payload_mean': { description: "Mean TCP payload per packet (bytes)", type: 'numerical', group: 'flow' },
  'tcp_payload_std': { description: "Standard deviation of the TCP payload per packet (bytes)", type: 'numerical', group: 'flow' },
  'tcp_payload_max': { description: "Largest TCP payload (bytes)", type: 'numerical', group: 'flow' },
  'payload_frac_0': { description: "Share of packets without payload", type: 'numerical', group: 'flow' },
  'payload_frac_1_64': { description: "Share of packets with 1-63 payload bytes", type: 'numerical', group: 'flow' },
  'payload_frac_64_150': { description: "Share of packets with 64-149 payload bytes", type: 'numerical', group: 'flow' },
  'payload_frac_150_300': { description: "Share of packets with 150-299 payload bytes", type: 'numerical', group: 'flow' },
  'payload_frac_300_600': { description: "Share of packets with 300-599 payload bytes", type: 'numerical', group: 'flow' },
  'payload_frac_600_1000': { description: "Share of packets with 600-999 payload bytes", type: 'numerical', group: 'flow' },
  'payload_frac_1000_1400': { description: "Share of packets with 1000-1399 payload bytes", type: 'numerical', group: 'flow' },
  'payload_frac_ge_1400': { description: "Share of packets with 1400 payload bytes or more", type: 'numerical', group: 'flow' },
  'flag_fin_frac': { description: "Share of TCP packets with the FIN flag", type: 'numerical', group: 'flow' },
  'flag_syn_frac': { description: "Share of TCP packets with the SYN flag", type: 'numerical', group: 'flow' },
  'flag_rst_frac': { description: "Share of TCP packets with the RST flag", type: 'numerical', group: 'flow' },
  'flag_psh_frac': { description: "Share of TCP packets with the PSH flag", type: 'numerical', group: 'flow' },
  'flag_ack_frac': { description: "Share of TCP packets with the ACK flag", type: 'numerical', group: 'flow' },
  'flag_urg_frac': { description: "Share of TCP packets with the URG flag", type: 'numerical', group: 'flow' },
  'sport_wellknown': { description: "Source port is well known (< 1024)", type: 'binary', group: 'flow' },
  'sport_registered': { description: "Source port is registered (1024-49151)", type: 'binary', group: 'flow' },
  'sport_dynamic': { description: "Source port is dynamic (>= 49152)", type: 'binary', group: 'flow' },
  'dport_wellknown': { description: "Destination port is well known (< 1024)", type: 'binary', group: 'flow' },
  'dport_registered': { description: "Destination port is registered (1024-49151)", type: 'binary', group: 'flow' },
  'dport_dynamic': { description: "Destination port is dynamic (>= 49152)", type: 'binary', group: 'flow' },
  'tls_pkts_frac': { description: "Share of the packets carrying TLS", type: 'numerical', group: 'flow' },
  'rev_pkts': { description: "Packets of the reverse direction of the session", type: 'numerical', group: 'flow' },
  'rev_bytes': { description: "Bytes of the reverse direction", type: 'numerical', group: 'flow' },
  'rev_payload_bytes': { description: "Payload bytes of the reverse direction", type: 'numerical', group: 'flow' },
  'pkts_ratio': { description: "This direction's share of the session's packets", type: 'numerical', group: 'flow' },
  'bytes_ratio': { description: "This direction's share of the session's bytes", type: 'numerical', group: 'flow' },
  'ctx_dst_flows': { description: "Flows to the flow's destination host in the capture", type: 'numerical', group: 'context' },
  'ctx_dst_srcs': { description: "Distinct sources sending to the destination host", type: 'numerical', group: 'context' },
  'ctx_dst_flow_rate': { description: "Flows per second to the destination host over the capture", type: 'numerical', group: 'context' },
  'ctx_dst_dport_flows': { description: "Flows to the same destination host and port", type: 'numerical', group: 'context' },
  'ctx_dst_concurrent': { description: "Flows to the destination host open at the same time as this one", type: 'numerical', group: 'context' },
  'ctx_dst_dports': { description: "Distinct ports contacted on the destination host (scans)", type: 'numerical', group: 'context' },
  'ctx_dst_small_frac': { description: "Share of the destination host's flows with at most 3 packets", type: 'numerical', group: 'context' },
  'ctx_dst_syn_nodata_frac': { description: "Share of the destination host's flows with a SYN and no payload (half-open)", type: 'numerical', group: 'context' },
  'malware_prob': { description: "Probability that the flow is malicious, calibrated so that 0.5 is the model's alert threshold", type: 'numerical', group: 'output' },
  'malware': { description: "Label or prediction: 1 malicious, 0 normal", type: 'categorical', group: 'output' },
};

// Model inputs of each feature set (deep-learning/features.py FEATURE_SETS); the server builds with "context" by default
const FLOW_FEATURES = Object.keys(AD_FEATURES_DESCRIPTIONS).filter((f) => AD_FEATURES_DESCRIPTIONS[f].group === 'flow');
const FEATURE_SETS = {
  flow: FLOW_FEATURES,
  context: [...FLOW_FEATURES, ...Object.keys(AD_FEATURES_DESCRIPTIONS).filter((f) => AD_FEATURES_DESCRIPTIONS[f].group === 'context')],
};
const DEFAULT_FEATURE_SET = 'context';
const FEATURE_SET_OPTIONS = [
  { value: 'context', label: 'Flow + destination context (recommended)' },
  { value: 'flow', label: 'Per-flow only' },
];

// Forms put labels above their fields on every page
const FORM_LAYOUT = {
  layout: 'vertical',
};

const BOX_STYLE = {
  padding: '10px 0',
  border: '1px solid var(--maip-border)',
};

// ModelComparisonPage.js
const TABLE_BUILD_CONFIGS = [
  {
    title: 'Parameter',
    dataIndex: 'parameter',
    key: 'parameter',
  },
  {
    title: 'Value',
    dataIndex: 'value',
    key: 'value',
  },
];

const AD_COLUMNS_PERF_STATS = [
  {
    title: 'Metric',
    dataIndex: 'metric',
    key: 'metric',
  },
  {
    title: 'Normal traffic',
    dataIndex: 'class0',
    key: 'class0',
  },
  {
    title: 'Malware traffic',
    dataIndex: 'class1',
    key: 'class1',
  },
];

const ATTACK_OPTIONS =
[
  {
    value: 'ctgan',
    label: 'GAN-driven data poisoning',
  },
  {
    value: 'rsl',
    label: 'Random swapping labels',
  },
  {
    value: 'tlf',
    label: 'Target labels flipping',
  },
];

const ATTACK_DATASETS_MAPPING = {
  'rsl_poisoned_dataset.csv': 'Random swapping labels',
  'tlf_poisoned_dataset.csv': 'Target labels flipping',
  'ctgan_poisoned_dataset.csv': 'GAN-driven data poisoing'
};


// DatasetPage.js
const BIN_CHOICES = ['square-root', 'sturges', 'scott', 'freedman-diaconis'];

const DATASET_TABLE_STATS = [
  {
    title: 'Feature',
    dataIndex: 'feature',
    key: 'feature',
  },
  {
    title: 'Unique Values',
    dataIndex: 'unique',
    key: 'unique',
  },
  {
    title: 'Missing Values',
    dataIndex: 'missing',
    key: 'missing',
  },
  {
    title: 'Mean',
    dataIndex: 'mean',
    key: 'mean',
  },
  {
    title: 'Standard Deviation',
    dataIndex: 'stdDev',
    key: 'stdDev',
  },
  {
    title: 'Median',
    dataIndex: 'median',
    key: 'median',
  },
  {
    title: 'Min',
    dataIndex: 'min',
    key: 'min',
  },
  {
    title: 'Max',
    dataIndex: 'max',
    key: 'max',
  },
];

// AccountabilityPage.js
const COLUMNS_CURRENTNESS_METRICS = [
  {
    title: 'XAI Method',
    dataIndex: 'method',
    key: 'method',
  },
  {
    title: 'Score',
    dataIndex: 'score',
    key: 'score',
  },
];

// ResiliencePage.js
const HEADER_ACCURACY_STATS = ["precision", "recall", "f1-score", "support"];

// ShapPage.js
const SHAP_URL = `${SERVER_URL}/api/xai/shap`;

const COLUMNS_TOP_FEATURES = [
  {
    title: 'ID',
    dataIndex: 'key',
    key: 'key',
    sorter: (a, b) => a.key - b.key,
  },
  {
    title: 'Name',
    dataIndex: 'name',
    key: 'name',
  },
  {
    title: 'Description',
    dataIndex: 'description',
    key: 'description',
  },
];

const XAI_SLIDER_MARKS = {
  1: '1',
  5: '5',
  10: '10',
  15: '15',
  20: '20',
  25: '25',
  30: '30',
};

const AD_OUTPUT_LABELS = ["Normal traffic", "Malware traffic"];
const AD_OUTPUT_LABELS_XAI = ["", "Malware"];
// LimePage.js
const LIME_URL = `${SERVER_URL}/api/xai/lime`;
// Assistant API (LLM explanations)
const ASSISTANT_URL = `${SERVER_URL}/api/assistant`;

const COLUMNS_TABLE_PROBS = [
  {
    title: 'Label',
    dataIndex: 'label',
    key: 'label'
  },
  {
    title: 'Probability',
    dataIndex: 'probability',
    key: 'probability'
  }
];

// AttacksPage.js
const ATTACKS_SLIDER_MARKS = {
  0: '0',
  10: '10',
  20: '20',
  30: '30',
  40: '40',
  50: '50',
  60: '60',
  70: '70',
  80: '80',
  90: '90',
  100: '100',
};

const AD_CLASS_MAPPING = {
  0: 'Normal traffic',
  1: 'Malware traffic'
};

const LABEL_COLORS_AD = {
  "Normal traffic": '#0693e3',
  "Malware traffic": '#EB144C',
}

const LABEL_MAPPING_AD = {
  "0": { label: "Normal traffic" },
  "1": { label: "Malware traffic" }
};

// File upload constraints
// Keep in sync with the server's MAX_PCAP_SIZE (default 50 MB)
const MAX_PCAP_SIZE_MB = Number(process.env.REACT_APP_MAX_PCAP_SIZE_MB) > 0 ? Number(process.env.REACT_APP_MAX_PCAP_SIZE_MB) : 50;
const MAX_PCAP_SIZE_BYTES = MAX_PCAP_SIZE_MB * 1024 * 1024;

export {
  FORM_LAYOUT,
  BOX_STYLE,
  SERVER_URL,
  AD_FEATURES_DESCRIPTIONS,
  FEATURE_SETS,
  DEFAULT_FEATURE_SET,
  FEATURE_SET_OPTIONS,
  TABLE_BUILD_CONFIGS,
  AD_COLUMNS_PERF_STATS,
  ATTACK_OPTIONS,
  ATTACK_DATASETS_MAPPING,
  BIN_CHOICES,
  DATASET_TABLE_STATS,
  COLUMNS_CURRENTNESS_METRICS,
  HEADER_ACCURACY_STATS,
  SHAP_URL,
  COLUMNS_TOP_FEATURES,
  XAI_SLIDER_MARKS,
  AD_OUTPUT_LABELS,
  LIME_URL,
  COLUMNS_TABLE_PROBS,
  ASSISTANT_URL,
  ATTACKS_SLIDER_MARKS,
  AD_CLASS_MAPPING,
  LABEL_COLORS_AD,
  LABEL_MAPPING_AD,
  AD_OUTPUT_LABELS_XAI,
  MAX_PCAP_SIZE_BYTES,
  MAX_PCAP_SIZE_MB
};
