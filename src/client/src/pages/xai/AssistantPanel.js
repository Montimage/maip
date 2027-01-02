import React from 'react';
import { Spin } from 'antd';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Panel } from '../../components/ui';

/** AI assistant's explanation of XAI results (nothing until asked). */
export default function AssistantPanel({ text, loading, description }) {
  if (!text && !loading) return null;
  return (
    <Panel title="AI Assistant Explanation" description={description} data-testid="xai-assistant">
      {loading ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 24 }}>
          <Spin size="large" />
        </div>
      ) : (
        <div className="assistant-markdown">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{text || ''}</ReactMarkdown>
        </div>
      )}
    </Panel>
  );
}
