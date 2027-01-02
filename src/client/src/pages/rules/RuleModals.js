import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Button, Input, Modal, Spin, Typography } from 'antd';

/** Modals of the Rules page: assistant explanation, rule XML viewer, add / edit rule (admin). */

export const CLOSED_XML = { visible: false, id: null, xml: '', loading: false };
export const CLOSED_ADD = { visible: false, filename: '', xml: '', submitting: false };
export const CLOSED_EDIT = { visible: false, id: null, xml: '', loading: false, submitting: false };

const codeStyle = { fontFamily: 'monospace', fontSize: 12 };

export function AssistantModal({ open, loading, text, onClose }) {
  return (
    <Modal
      title="Assistant Explanation"
      open={open}
      onCancel={onClose}
      footer={<Button onClick={onClose}>Close</Button>}
      width={800}
    >
      {loading ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 24 }}>
          <Spin size="large" />
        </div>
      ) : (
        <div className="assistant-markdown" style={{ maxHeight: 500, overflowY: 'auto' }}>
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{text || ''}</ReactMarkdown>
        </div>
      )}
    </Modal>
  );
}

export function RuleXmlModal({ modal, onClose }) {
  return (
    <Modal
      title={`Rule ${modal.id} — XML source`}
      open={modal.visible}
      onCancel={onClose}
      footer={[
        <Button key="copy" onClick={() => navigator.clipboard?.writeText(modal.xml)}>Copy</Button>,
        <Button key="close" type="primary" onClick={onClose}>Close</Button>,
      ]}
      width={760}
    >
      {modal.loading
        ? <Spin />
        : <pre style={{ maxHeight: 460, overflow: 'auto', background: 'var(--maip-bg-subtle)', border: '1px solid var(--maip-border)', borderRadius: 6, padding: 12, whiteSpace: 'pre-wrap', fontSize: 12 }}>{modal.xml}</pre>}
    </Modal>
  );
}

/** onChange(patch) merges into the modal state. */
export function AddRuleModal({ modal, onChange, onCancel, onOk }) {
  return (
    <Modal
      title="Add rule"
      open={modal.visible}
      onCancel={onCancel}
      onOk={onOk}
      okText="Compile & add"
      confirmLoading={modal.submitting}
      width={760}
    >
      <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
        The XML is compiled with <code>compile_rule</code> on the server; it is only added if compilation succeeds.
        Filename must be <code>&lt;id&gt;.&lt;name&gt;.xml</code> (e.g. <code>300.my_rule.xml</code>).
      </Typography.Paragraph>
      <Input
        placeholder="300.my_rule.xml"
        value={modal.filename}
        onChange={(e) => onChange({ filename: e.target.value })}
        style={{ marginBottom: 8 }}
      />
      <Input.TextArea
        placeholder="<beginning> ... </beginning>"
        value={modal.xml}
        onChange={(e) => onChange({ xml: e.target.value })}
        rows={14}
        style={codeStyle}
      />
    </Modal>
  );
}

export function EditRuleModal({ modal, onChange, onCancel, onOk }) {
  return (
    <Modal
      title={`Edit rule ${modal.id}`}
      open={modal.visible}
      onCancel={onCancel}
      onOk={onOk}
      okText="Recompile & save"
      okButtonProps={{ disabled: modal.loading }}
      confirmLoading={modal.submitting}
      width={760}
    >
      <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
        Keep <code>property_id="{modal.id}"</code> unchanged. The rule is recompiled on save; if it fails to compile, the previous version is kept.
      </Typography.Paragraph>
      {modal.loading
        ? <Spin />
        : <Input.TextArea value={modal.xml} onChange={(e) => onChange({ xml: e.target.value })} rows={16} style={codeStyle} />}
    </Modal>
  );
}
