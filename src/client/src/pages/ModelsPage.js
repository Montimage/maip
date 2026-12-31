import React, { Component } from "react";
import { connect } from "react-redux";
import { Modal, Tooltip, Table, Space, Button, Dropdown, Input, Typography } from "antd";
import PageLayout from '../components/PageLayout';
import notify from "../utils/notify";
import { EmptyState, Panel, SectionTitle } from "../components/ui";
import { colors } from "../theme";
import { useUserRole } from '../hooks/useUserRole';
import {
  FolderViewOutlined, DownloadOutlined, DeleteOutlined,
  LineChartOutlined, SolutionOutlined, BugOutlined, ExperimentOutlined,
  HourglassOutlined, CopyOutlined, EditOutlined, LockOutlined, MoreOutlined
} from '@ant-design/icons';
import {
  requestAllModels,
  requestDeleteAllModels,
  requestDeleteModel,
  requestUpdateModel,
  requestDownloadModel,
  requestDownloadDatasets,
} from "../actions";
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
      models: [],
      editingModelId: null,
      editingValue: '',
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
      onOk: () => {
        this.props.deleteAllModels();
      },
    });
  };

  render() {
    const {
      models,
      downloadModel,
      downloadDatasets,
      deleteModel,
      updateModel,
    } = this.props;

    if (!models) {
      console.error("No models")
      return null;
    }

    const filteredModels = getFilteredModels(models);
    const dataSource = filteredModels.length ?
                    filteredModels.map((model, index) => ({ ...model, key: index })) :
                    [];
    const handleCopyModelId = (modelId) => {
      navigator.clipboard.writeText(modelId);
      notify.success('Copied to clipboard', `Model ID: ${modelId}`, { duration: 2 });
    };

    const handleEditStart = (modelId) => {
      this.setState({ editingModelId: modelId, editingValue: modelId });
    };

    const handleEditCancel = () => {
      this.setState({ editingModelId: null, editingValue: '' });
    };

    const handleEditSave = (oldModelId) => {
      const newModelId = this.state.editingValue.trim();
      if (!newModelId) {
        notify.error('Model name cannot be empty', 'Invalid model name');
        return;
      }
      updateModel(oldModelId, newModelId);
      notify.success('Model name updated', `${oldModelId} → ${newModelId}`);
      this.setState({ editingModelId: null, editingValue: '' });
    };

    const confirmDelete = (modelId) => Modal.confirm({
      title: `Delete the model ${modelId}?`,
      okText: 'Delete',
      okType: 'danger',
      cancelText: 'Cancel',
      onOk: () => {
        deleteModel(modelId);
        notify.success(`Model ${modelId} has been deleted`);
      },
    });

    const { isAdmin } = this.props;
    const locked = (label) => (isAdmin ? label : <span>{label} <LockOutlined style={{ color: colors.warning }} /></span>);

    /** Everything that can be done with a model, in one menu per row */
    const modelMenu = (modelId) => [
      { key: 'rename', icon: <EditOutlined />, label: locked('Rename'), disabled: !isAdmin, onClick: () => handleEditStart(modelId) },
      { key: 'copy', icon: <CopyOutlined />, label: 'Copy ID', onClick: () => handleCopyModelId(modelId) },
      { key: 'download', icon: <DownloadOutlined />, label: 'Download model', onClick: () => downloadModel(modelId) },
      { type: 'divider' },
      { key: 'retrain', icon: <HourglassOutlined />, label: locked('Retrain'), disabled: !isAdmin, onClick: () => goTo(`/models/retrain/${modelId}`) },
      { key: 'predict', icon: <LineChartOutlined />, label: 'Predict', onClick: () => goTo(`/predict/${modelId}`) },
      { key: 'attacks', icon: <BugOutlined />, label: 'Attacks', onClick: () => goTo(`/attacks/${modelId}`) },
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
            onClick={() => downloadDatasets(modelId, type)} />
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
              value={this.state.editingValue}
              onChange={(e) => this.setState({ editingValue: e.target.value })}
              onPressEnter={() => handleEditSave(model.modelId)}
              onKeyDown={(e) => e.key === 'Escape' && handleEditCancel()}
              autoFocus
            />
            <Button type="primary" onClick={() => handleEditSave(model.modelId)}>Save</Button>
            <Button onClick={handleEditCancel}>Cancel</Button>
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
            <Tooltip title={!this.props.isAdmin ? "Admin access required" : "Delete all models from the database"}>
              <Button
                danger
                icon={<DeleteOutlined />}
                onClick={this.showDeleteAllModelsConfirm}
                disabled={dataSource.length === 0 || !this.props.isAdmin}
              >
                Delete All Models
              </Button>
            </Tooltip>
          }
        >
        <Table 
          columns={columns} 
          dataSource={dataSource}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          size="middle"
          expandable={{
            expandedRowRender: (model) => {
              const buildConfig = convertBuildConfigStrToJson(model.buildConfig);
              let parsedConfig;
              let formattedJson;
              
              try {
                parsedConfig = JSON.parse(buildConfig);
                formattedJson = JSON.stringify(parsedConfig, null, 2);
              } catch (e) {
                parsedConfig = null;
                formattedJson = buildConfig;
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
                <div>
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
  deleteAllModels: () => dispatch(requestDeleteAllModels()),
  downloadModel: (modelId) => dispatch(requestDownloadModel(modelId)),
  downloadDatasets: (modelId, datasetType) => {
    dispatch(requestDownloadDatasets({modelId, datasetType}))
  },
  deleteModel: (modelId) => dispatch(requestDeleteModel(modelId)),
  updateModel: (modelId, newModelId) => {
    dispatch(requestUpdateModel({modelId, newModelId}))
  },
});

// HOC to inject user role into class component
function withUserRole(Component) {
  return function WrappedComponent(props) {
    const userRole = useUserRole();
    return <Component {...props} isAdmin={userRole.isAdmin} />;
  };
}

export default connect(mapPropsToStates, mapDispatchToProps)(withUserRole(ModelsPage));
