import React, { useState } from 'react';
import { Button, Select, Tag, Tooltip, Upload } from 'antd';
import { DatabaseOutlined, LockOutlined, UploadOutlined, UserOutlined } from '@ant-design/icons';
import { MAX_PCAP_SIZE_MB } from '../constants';
import { colors } from '../theme';
import notify from '../utils/notify';
import { groupPcaps, uploadPcap, validatePcapFile } from '../utils/pcap';

/** Searchable PCAP select: the user's uploads first, then samples. Clearing calls onChange(null). */
export function PcapSelect({ pcaps, value, onChange, disabled, style, placeholder = 'Select a PCAP file...' }) {
  const options = groupPcaps(pcaps).map((f) => ({
    value: f.name,
    label: (
      <span>
        {f.type === 'user'
          ? <UserOutlined style={{ marginRight: 8, color: colors.primary }} />
          : <DatabaseOutlined style={{ marginRight: 8, color: colors.success }} />}
        {f.name}
      </span>
    ),
  }));
  return (
    <Select
      showSearch
      allowClear
      placeholder={placeholder}
      aria-label="PCAP file"
      value={value || undefined}
      onChange={(v) => onChange(v || null)}
      options={options}
      filterOption={(input, option) => option.value.toLowerCase().includes(input.toLowerCase())}
      disabled={disabled}
      style={{ width: 280, ...style }}
    />
  );
}

/**
 * "Upload PCAP" button: validates, uploads, notifies, then calls onUploaded(name, reply).
 * Without upload rights it shows a locked button instead.
 */
export function PcapUploadButton({ canUpload, disabled, purpose, onUploaded, style }) {
  const [uploading, setUploading] = useState(false);

  if (!canUpload) {
    return (
      <Tooltip title="Sign in required">
        <Button icon={<LockOutlined />} disabled style={style}>Upload PCAP</Button>
      </Tooltip>
    );
  }

  const customRequest = async ({ file, onSuccess, onError }) => {
    setUploading(true);
    try {
      const data = await uploadPcap(file);
      onSuccess(data);
      const name = data.pcapFile;
      notify.success(
        data.alreadyExisted ? 'PCAP Already Exists' : 'PCAP Uploaded',
        data.alreadyExisted
          ? `File "${name}" already exists. Using existing file for ${purpose}.`
          : `File "${name}" uploaded successfully and ready for ${purpose}.`,
      );
      if (onUploaded) onUploaded(name, data);
    } catch (e) {
      onError(e);
      notify.error(e, 'Upload Failed');
    } finally {
      setUploading(false);
    }
  };

  return (
    <Tooltip title={`Upload your own PCAP file (max ${MAX_PCAP_SIZE_MB} MB)`}>
      <Upload
        beforeUpload={validatePcapFile}
        customRequest={customRequest}
        showUploadList={false}
        maxCount={1}
        disabled={disabled || uploading}
      >
        <Button icon={<UploadOutlined />} loading={uploading} disabled={disabled} style={style}>
          Upload PCAP
        </Button>
      </Upload>
    </Tooltip>
  );
}

/**
 * PCAP choice for analysis pages. Once a file was uploaded (`uploaded`), shows its name with a
 * "Clear Upload" button; otherwise a select of existing files plus an upload button.
 * `children` (e.g. action buttons) follow in both cases. `testId`: optional data-testid of the wrapper.
 */
export default function PcapPicker({
  pcaps, value, onChange, uploaded, onClear, onUploaded,
  canUpload, disabled, uploadDisabled, purpose = 'analysis', selectStyle, children, testId,
}) {
  return (
    <div data-testid={testId} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      {uploaded ? (
        <>
          <Tag color="green" style={{ margin: 0, padding: '4px 12px', fontSize: 14 }}>{value}</Tag>
          <Button size="small" disabled={disabled} onClick={onClear}>Clear Upload</Button>
        </>
      ) : (
        <>
          <PcapSelect pcaps={pcaps} value={value} onChange={onChange} disabled={disabled} style={selectStyle} />
          <PcapUploadButton
            canUpload={canUpload}
            disabled={disabled || uploadDisabled}
            purpose={purpose}
            onUploaded={onUploaded}
          />
        </>
      )}
      {children}
    </div>
  );
}
