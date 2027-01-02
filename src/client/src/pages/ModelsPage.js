import React, { Component } from "react";
import { connect } from "react-redux";
import { Modal, Tooltip, Table, Space, Button, Dropdown, Input, Typography } from "antd";
import PageLayout from '../components/PageLayout';
import notify from "../utils/notify";
import { EmptyState, GatedButton, Panel, SectionTitle, lockedLabel } from "../components/ui";
import { colors } from "../theme";
import { useUserRole } from '../hooks/useUserRole';
import {
  FolderViewOutlined, DownloadOutlined, DeleteOutlined,
  LineChartOutlined, SolutionOutlined, BugOutlined, ExperimentOutlined,
  HourglassOutlined, CopyOutlined, EditOutlined, MoreOutlined
} from '@ant-design/icons';
import { requestAllModels } from "../actions";
import {
  MODEL_NAME_RE, stripH5, renameModel, deleteModel, deleteAllModels,
  downloadModelFile, downloadModelDataset,
} from "../utils/modelLifecycle";
import {
  getFilteredModels,
  convertBuildConfigStrToJson
} from "../utils";
import dayjs from "dayjs";
import { goTo } from "../utils/navigation";

class ModelsPage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      editingModelId: null,
      editingValue: '',
      saving: false,
    };
  }

  componentDidMount() {
    this.props.fetchAllModels();
  }

  showDeleteAllModelsConfirm = () => {
    Modal.confirm({
      title: 'Are you sure to delete all models?',
      okText: 'Yes',
      okType: 'danger',
      cancelText: 'No',
      // Resolving after the request keeps the dialog's spinner until the server answered
      onOk: async () => {
        try {
          await deleteAllModels();
          notify.success('All models have been deleted');
        } catch (error) {
          notify.error(error, 'Could not delete all models');
        } finally {
          this.props.fetchAllModels();
        }
      },
    });
  };

  handleDownload = async (download, what) => {
    try {
      await download();
    } catch (error) {
      notify.error(error, `Could not download ${what}`);
    }
  };

  render() {
    const { models, fetchAllModels } = this.props;

    const dataSource = getFilteredModels(models).map((model) => ({ ...model, key: model.modelId }));
    const handleCopyModelId = async (modelId) => {
      try {
        await navigator.clipboard.writeText(modelId);
        notify.success('Copied to clipboard', `Model ID: ${modelId}`, { duration: 2 });
      } catch (error) {
        notify.error(error, 'Could not copy the model ID');
      }
    };

    const handleEditStart = (modelId) => {
      this.setState({ editingModelId: modelId, editingValue: modelId });
    };

    const handleEditCancel = () => {
      this.setState({ editingModelId: null, editingValue: '' });
    };

    const handleEditSave = async (oldModelId) => {
      const newName = stripH5(this.state.editingValue);
      if (!MODEL_NAME_RE.test(newName)) {
        notify.error('Use letters, digits, dots, dashes or underscores (at most 100), starting with a letter or a digit', 'Invalid model name');
        return;
      }
      if (newName === stripH5(oldModelId)) {
        handleEditCancel();
        return;
      }
      this.setState({ saving: true });
      try {
        const newModelId = await renameModel(oldModelId, newName);
        notify.success('Model renamed', `${oldModelId} → ${newModelId}`);
        this.setState({ editingModelId: null, editingValue: '' });
        fetchAllModels();
      } catch (error) {
        notify.error(error, 'Could not rename the model');
      } finally {
        this.setState({ saving: false });
      }
    };

    const confirmDelete = (modelId) => Modal.confirm({
      title: `Delete the model ${modelId}?`,
      okText: 'Delete',
      okType: 'danger',
      cancelText: 'Cancel',
      onOk: async () => {
        try {
          await deleteModel(modelId);
          notify.success(`Model ${modelId} has been deleted`);
        } catch (error) {
          notify.error(error, `Could not delete ${modelId}`);
        } finally {
          fetchAllModels();
        }
      },
    });

    const { isAdmin } = this.props;
    const locked = (label) => lockedLabel(label, !isAdmin);

    /** Everything that can be done with a model, in one menu per row */
    const modelMenu = (modelId) => [
      { key: 'rename', icon: <EditOutlined />, label: locked('Rename'), disabled: !isAdmin, onClick: () => handleEditStart(modelId) },
      { key: 'copy', icon: <CopyOutlined />, label: 'Copy ID', onClick: () => handleCopyModelId(modelId) },
      { key: 'download', icon: <DownloadOutlined />, label: 'Download model', onClick: () => this.handleDownload(() => downloadModelFile(modelId), modelId) },
      { type: 'divider' },
      { key: 'retrain', icon: <HourglassOutlined />, label: locked('Retrain'), disabled: !isAdmin, onClick: () => goTo(`/models/retrain/${modelId}`) },
      { key: 'predict', icon: <LineChartOutlined />, label: 'Predict', onClick: () => goTo(`/predict/${modelId}`) },
      { key: 'attacks', icon: <BugOutlined />, label: locked('Attacks'), disabled: !isAdmin, onClick: () => goTo(`/attacks/${modelId}`) },
      {
        type: 'group', key: 'xai', label: 'XAI', children: [
          { key: 'shap', icon: <SolutionOutlined />, label: 'SHAP', onClick: () => goTo(`/xai/shap/${modelId}`) },
          { key: 'lime', icon: <SolutionOutlined />, label: 'LIME', onClick: () => goTo(`/xai/lime/${modelId}`) },
        ],
      },
      {
        type: 'group', key: 'metrics', label: 'Metrics', children: [
          { key: 'accountability', icon: <ExperimentOutlined />, label: 'Accountability', onClick: () => goTo(`/metrics/accountability/${modelId}`) },
          { key: 'resilience', icon: <ExperimentOutlined />, label: 'Resilience', onClick: () => goTo(`/metrics/resilience/${modelId}`) },
        ],
      },
      { type: 'divider' },
      { key: 'delete', icon: <DeleteOutlined />, label: locked('Delete'), danger: true, disabled: !isAdmin, onClick: () => confirmDelete(modelId) },
    ];

    const datasetButtons = (modelId, type) => (
      <Space size={4}>
        <Tooltip title={`View the ${type === 'train' ? 'training' : 'testing'} dataset`}>
          <Button size="small" icon={<FolderViewOutlined />} aria-label={`View ${type} dataset`}
            onClick={() => goTo(`/models/datasets/${modelId}/${type}`)} />
        </Tooltip>
        <Tooltip title={`Download the ${type === 'train' ? 'training' : 'testing'} dataset`}>
          <Button size="small" icon={<DownloadOutlined />} aria-label={`Download ${type} dataset`}
            onClick={() => this.handleDownload(() => downloadModelDataset(modelId, type), `the ${type} dataset`)} />
        </Tooltip>
      </Space>
    );

    const columns = [
      {
        title: "Model",
        key: "model",
        sorter: (a, b) => (a.modelId < b.modelId ? -1 : a.modelId > b.modelId ? 1 : 0),
        render: (model) => (this.state.editingModelId === model.modelId ? (
          <Space.Compact style={{ width: '100%', maxWidth: 360 }}>
            <Input
              data-testid="model-rename-input"
              aria-label="New model name"
              disabled={this.state.saving}
              value={this.state.editingValue}
              onChange={(e) => this.setState({ editingValue: e.target.value })}
              onPressEnter={() => handleEditSave(model.modelId)}
              onKeyDown={(e) => e.key === 'Escape' && handleEditCancel()}
              autoFocus
            />
            <Button type="primary" data-testid="model-rename-save" loading={this.state.saving} onClick={() => handleEditSave(model.modelId)}>Save</Button>
            <Button onClick={handleEditCancel} disabled={this.state.saving}>Cancel</Button>
          </Space.Compact>
        ) : (
          <Typography.Text strong style={{ wordBreak: 'break-word' }}>{model.modelId}</Typography.Text>
        )),
      },
      {
        title: "Built at",
        key: "builtAt",
        width: 190,
        sorter: (a, b) => a.lastBuildAt - b.lastBuildAt,
        defaultSortOrder: 'descend',
        render: (model) => dayjs(model.lastBuildAt).format('YYYY-MM-DD HH:mm:ss'),
      },
      {
        title: "Features",
        key: "featureSet",
        width: 110,
        responsive: ['xl'],
        render: (model) => (model.meta && model.meta.featureSet) || '-',
      },
      {
        title: "Threshold",
        key: "threshold",
        width: 110,
        responsive: ['xl'],
        render: (model) => {
          const t = model.meta && Number(model.meta.threshold);
          return Number.isFinite(t) ? t.toFixed(3) : '-';
        },
      },
      {
        title: "Epochs",
        key: "epochsRun",
        width: 90,
        responsive: ['xl'],
        render: (model) => (model.meta && model.meta.epochsRun != null ? model.meta.epochsRun : '-'),
      },
      {
        title: "Training dataset",
        key: "train",
        width: 150,
        render: (model) => datasetButtons(model.modelId, 'train'),
      },
      {
        title: "Testing dataset",
        key: "test",
        width: 150,
        render: (model) => datasetButtons(model.modelId, 'test'),
      },
      {
        title: "",
        key: "actions",
        width: 64,
        align: 'right',
        render: (model) => (
          <Dropdown menu={{ items: modelMenu(model.modelId) }} trigger={['click']} placement="bottomRight">
            <Button type="text" icon={<MoreOutlined />} aria-label={`Actions for ${model.modelId}`} />
          </Dropdown>
        ),
      },
    ];

    return (
      <PageLayout pageTitle="All Models" pageSubTitle="All the machine learning models">
        <SectionTitle>Models</SectionTitle>
        <Panel
          title={`${dataSource.length} model${dataSource.length === 1 ? '' : 's'}`}
          description="Expand a row to see how the model was built"
          extra={
            <GatedButton need="admin" tooltip="Delete all models from the database"
              data-testid="models-delete-all"
              danger
              icon={<DeleteOutlined />}
              onClick={this.showDeleteAllModelsConfirm}
              disabled={dataSource.length === 0}
            >
              Delete All Models
            </GatedButton>
          }
        >
        <Table
          data-testid="models-table"
          columns={columns}
          dataSource={dataSource}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          size="middle"
          expandable={{
            expandedRowRender: (model) => {
              let formattedJson;
              try {
                formattedJson = convertBuildConfigStrToJson(model.buildConfig);
              } catch (e) {
                formattedJson = JSON.stringify(model.buildConfig || {}, null, 2);
              }
              
              // Syntax highlighting for JSON
              const highlightJson = (json) => {
                return json
                  .replace(/&/g, '&amp;')
                  .replace(/</g, '&lt;')
                  .replace(/>/g, '&gt;')
                  .replace(/("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g, (match) => {
                    let cls = 'json-number';
                    if (/^"/.test(match)) {
                      if (/:$/.test(match)) {
                        cls = 'json-key';
                      } else {
                        cls = 'json-string';
                      }
                    } else if (/true|false/.test(match)) {
                      cls = 'json-boolean';
                    } else if (/null/.test(match)) {
                      cls = 'json-null';
                    }
                    return `<span class="${cls}">${match}</span>`;
                  });
              };
              
              return (
                <div data-testid="model-build-config">
                  <Typography.Text strong style={{ display: 'block', marginBottom: 8 }}>Build Configuration</Typography.Text>
                  <div style={{
                    background: 'var(--maip-bg-container)',
                    border: '1px solid var(--maip-border)',
                    borderRadius: '6px',
                    padding: '16px',
                    overflow: 'auto',
                    maxHeight: '600px',
                  }}>
                    <pre 
                      style={{ 
                        margin: 0,
                        fontSize: '13px',
                        lineHeight: '1.6',
                        color: 'var(--maip-text)',
                        fontFamily: "'Fira Code', 'Consolas', 'Monaco', monospace"
                      }}
                      dangerouslySetInnerHTML={{ __html: highlightJson(formattedJson) }}
                    />
                  </div>
                  <style>{`
                    .json-key { color: ${colors.magenta}; font-weight: 600; }
                    .json-string { color: ${colors.success}; }
                    .json-number { color: ${colors.orange}; }
                    .json-boolean { color: ${colors.primary}; font-weight: 600; }
                    .json-null { color: ${colors.purple}; font-style: italic; }
                  `}</style>
                </div>
              );
            },
          }}
          locale={{
            emptyText: <EmptyState description="No models found! Let's build a new one!" />,
          }}
        />
        </Panel>
      </PageLayout>
    );
  }
}

const mapPropsToStates = ({ models }) => ({
  models,
});

const mapDispatchToProps = (dispatch) => ({
  fetchAllModels: () => dispatch(requestAllModels()),
});

// HOC to inject user role into class component
function withUserRole(Component) {
  return function WrappedComponent(props) {
    const userRole = useUserRole();
    return <Component {...props} isAdmin={userRole.isAdmin} />;
  };
}

export default connect(mapPropsToStates, mapDispatchToProps)(withUserRole(ModelsPage));
