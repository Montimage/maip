import { Modal, message, notification } from 'antd';
import { SERVER_URL } from '../constants';

const stripKey = (row) => {
  const copy = { ...row };
  delete copy.key;
  return copy;
};

// Bulk action dispatcher for an array of rows (e.g., all malicious flows)
export async function handleBulkMitigationAction({ actionKey, rows, entityLabel = 'flows', titleOverride }) {
  const list = Array.isArray(rows) ? rows : [];
  const properEntity = (entityLabel && typeof entityLabel === 'string') ? entityLabel : 'flows';
  const noun = (n) => (n === 1 ? properEntity.replace(/s$/, '') : (properEntity.endsWith('s') ? properEntity : `${properEntity}s`));
  if (list.length === 0) {
    message.info(`No ${properEntity} available for bulk action`);
    return;
  }
  if (actionKey !== 'send-nats-bulk') {
    message.info('Bulk action not recognized');
    return;
  }

  const perform = async () => {
    try {
      const res = await fetch(`${SERVER_URL}/api/security/nats-publish/bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payloads: list.map(stripKey) }),
      });
      if (!res.ok) throw new Error(await res.text());
      const data = await res.json();
      const ok = Number(data.published || 0);
      const fail = Number(data.failed || 0);
      if (fail === 0) {
        notification.success({ message: 'Sent to NATS', description: `Published ${ok} ${noun(ok)}`, placement: 'topRight' });
      } else if (ok === 0) {
        notification.error({ message: 'NATS publish failed', description: `All ${fail} ${noun(fail)} failed`, placement: 'topRight' });
      } else {
        notification.warning({ message: 'Partial NATS publish', description: `Published ${ok} ${noun(ok)}, failed ${fail}`, placement: 'topRight' });
      }
    } catch (e) {
      notification.error({ message: 'NATS bulk publish failed', description: e.message, placement: 'topRight' });
    }
  };

  const properEntityCap = properEntity.charAt(0).toUpperCase() + properEntity.slice(1);
  Modal.confirm({
    title: titleOverride || `Confirm bulk: Send all ${properEntity} to NATS`,
    content: `${properEntityCap}: ${list.length}`,
    onOk: perform,
  });
}

export async function sendToNats({ payload }) {
  try {
    const res = await fetch(`${SERVER_URL}/api/security/nats-publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ payload: stripKey(payload) }),
    });
    if (!res.ok) throw new Error(await res.text());
    notification.success({
      message: 'Sent to NATS',
      description: `Published to server default subject (env NATS_SUBJECT)`,
      placement: 'topRight',
    });
  } catch (e) {
    notification.error({
      message: 'Publish failed',
      description: e.message,
      placement: 'topRight',
    });
  }
}

// Row action dispatcher
export function handleMitigationAction({ actionKey, flowRecord }) {
  switch (actionKey) {
    case 'send-nats':
      if (flowRecord) {
        Modal.confirm({
          title: 'Confirm action: Send flow to NATS',
          content: `Subject: "otics.ingest.>" (server default subject)`,
          onOk: () => sendToNats({ payload: flowRecord }),
        });
      } else {
        message.warning('No flow data to send');
      }
      break;
    default:
      message.info('Action not recognized');
  }
}
