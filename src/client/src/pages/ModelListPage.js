import React, { Component } from "react";
import { connect } from "react-redux";
import { Modal, Tooltip, Table, Space, Button, Select, Tag, Card, Input } from "antd";
import LayoutPage from "./LayoutPage";
import notify from "../utils/notify";
import { EmptyState } from "../components/ui";
import { colors } from "../theme";
import { useUserRole } from '../hooks/useUserRole';
import {
  FolderViewOutlined, DownloadOutlined, DeleteOutlined,
  LineChartOutlined, SolutionOutlined, BugOutlined, ExperimentOutlined,
  HourglassOutlined, RestOutlined, CopyOutlined, EditOutlined, LockOutlined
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
import moment from "moment";
const { Option, OptGroup } = Select;

class ModelListPage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      models: [],
      dataStatsLeft: [],
      dataStatsRight: [],
      selectedModelLeft: null,
      selectedModelRight: null,
      buildConfigLeft: null,
      buildConfigRight: null,
      cmConfigLeft: null,
      cmConfigRight: null,
      selectedOption: null,
      selectedCriteria: null,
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
    const {
      selectedOption,
    } = this.state;

    if (!models) {
      console.error("No models")
      return null;
    }

    const handleOptionClick = (option, modelId) => {
      if (option.onClick) {
        option.onClick(modelId);
      }
      this.setState({ selectedOption: null });
    };

    const filteredModels = getFilteredModels(models);
    const dataSource = filteredModels.length ?
                    filteredModels.map((model, index) => ({ ...model, key: index })) :
                    [];
    const handleCopyModelId = (modelId) => {
      navigator.clipboard.writeText(modelId);
      notify.success('Copied to clipboard', `Model ID: ${modelId}`, { duration: 2 });
    };

    const handleEditStart = (modelId) => {
      this.setState({ 
        editingModelId: modelId, 
        editingValue: modelId 
      });
    };

    const handleEditCancel = () => {
      this.setState({ 
        editingModelId: null, 
        editingValue: '' 
      });
    };

    const handleEditSave = (oldModelId) => {
      const newModelId = this.state.editingValue.trim();
      
      if (!newModelId) {
        notify.error('Model name cannot be empty', 'Invalid model name');
        return;
      }

      updateModel(oldModelId, newModelId);
      notify.success('Model name updated', `${oldModelId} → ${newModelId}`);
      
      this.setState({ 
        editingModelId: null, 
        editingValue: '' 
      });
    };

    const columns = [
      {
        title: "Model Id",
        key: "data",
        width: '25%',
        sorter: (a, b) => {
          if(a.modelId < b.modelId) return -1;
          if(a.modelId > b.modelId) return 1;
          return 0;
        },
        render: (model) => {
          const isEditing = this.state.editingModelId === model.modelId;
          
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {isEditing ? (
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <Input
                    value={this.state.editingValue}
                    onChange={(e) => this.setState({ editingValue: e.target.value })}
                    onPressEnter={() => handleEditSave(model.modelId)}
                    style={{ flex: 1 }}
                    autoFocus
                  />
                  <Button 
                    type="primary" 
                    size="small"
                    onClick={() => handleEditSave(model.modelId)}
                  >
                    Save
                  </Button>
                  <Button 
                    size="small"
                    onClick={handleEditCancel}
                  >
                    Cancel
                  </Button>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <div style={{ 
                    fontSize: '13px', 
                    fontWeight: 500,
                    color: 'var(--maip-text)',
                    wordBreak: 'break-word',
                    lineHeight: '1.4'
                  }}>
                    {model.modelId}
                  </div>
                  <Space size="small" wrap>
                    <Tooltip title={!this.props.isAdmin ? "Admin access required" : "Edit model name"}>
                      <Button
                        type="default"
                        size="small"
                        icon={<EditOutlined />}
                        onClick={() => handleEditStart(model.modelId)}
                        disabled={!this.props.isAdmin}
                      >
                        Edit
                      </Button>
                    </Tooltip>
                    <Tooltip title="Copy model ID">
                      <Button
                        type="default"
                        size="small"
                        icon={<CopyOutlined />}
                        onClick={() => handleCopyModelId(model.modelId)}
                      >
                        Copy
                      </Button>
                    </Tooltip>
                    <Tooltip title="Download model">
                      <Button
                        type="default"
                        size="small"
                        icon={<DownloadOutlined />}
                        onClick={() => downloadModel(model.modelId)}
                      >
                        Download
                      </Button>
                    </Tooltip>
                  </Space>
                </div>
              )}
            </div>
          );
        },
      },
      {
        title: "Built At",
        key: "data",
        sorter: (a, b) => a.lastBuildAt - b.lastBuildAt,
        defaultSortOrder: 'descend',
        render: (model) => {
          return moment(model.lastBuildAt).format('YYYY-MM-DD HH:mm:ss');
        },
        width: '12%',
      },
      {
        title: "Training Dataset",
        key: "data",
        width: '20%',
        render: (model) => (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <a href={`/models/datasets/${model.modelId}/train`} view>
                <Button size="small" icon={<FolderViewOutlined />}>View</Button>
              </a>
              <Button size="small" icon={<DownloadOutlined />}
                onClick={() => downloadDatasets(model.modelId, "train")}
              >Download</Button>
            </div>
          </div>
        ),
      },
      {
        title: "Testing Dataset",
        key: "data",
        width: '20%',
        render: (model) => (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <a href={`/models/datasets/${model.modelId}/test`} view>
                <Button size="small" icon={<FolderViewOutlined />}>View</Button>
              </a>
              <Button size="small" icon={<DownloadOutlined />}
                onClick={() => downloadDatasets(model.modelId, "test")}
              >Download</Button>
            </div>
          </div>
        ),
      },
      {
        title: "Actions",
        key: "data",
        width: '23%',
        render: (model) => {
          const options = [
            {
              label: (
                <span>
                  Retrain
                  {!this.props.isAdmin && (
                    <LockOutlined style={{ fontSize: '11px', color: colors.warning, marginLeft: '6px' }} />
                  )}
                </span>
              ),
              icon: <HourglassOutlined />,
              url: `/retrain/${model.modelId}`,
              disabled: !this.props.isAdmin,
              tooltip: !this.props.isAdmin ? "Admin access required" : "Retrain this model with new data",
              onClick: () => {
                window.location.href = `/models/retrain/${model.modelId}`;
              }
            },
            {
              label: 'Predict',
              icon: <LineChartOutlined />,
              url: `/predict/${model.modelId}`,
              onClick: () => {
                window.location.href = `/predict/${model.modelId}`;
              }
            },
            {
              label: (
                <span style={{ fontSize: '16px' }}>XAI</span>
              ),
              options: [
                {
                  label: 'SHAP',
                  icon: <SolutionOutlined />,
                  url: `/xai/shap/${model.modelId}`,
                  onClick: () => {
                    window.location.href = `/xai/shap/${model.modelId}`;
                  }
                },
                {
                  label: 'LIME',
                  icon: <SolutionOutlined />,
                  url: `/xai/lime/${model.modelId}`,
                  onClick: () => {
                    window.location.href = `/xai/lime/${model.modelId}`;
                  }
                },
              ]
            },
            {
              label: 'Attacks',
              icon: <BugOutlined />,
              url: `/attacks/${model.modelId}`,
              onClick: () => {
                window.location.href = `/attacks/${model.modelId}`;
              }
            },
            {
              label: (
                <span style={{ fontSize: '16px' }}>Metrics</span>
              ),
              options: [
                {
                  label: 'Accountability',
                  icon: <ExperimentOutlined />,
                  url: `/metrics/accountability/${model.modelId}`,
                  onClick: () => {
                    window.location.href = `/metrics/accountability/${model.modelId}`;
                  }
                },
                {
                  label: 'Resilience',
                  icon: <ExperimentOutlined />,
                  url: `/metrics/resilience/${model.modelId}`,
                  onClick: () => {
                    window.location.href = `/metrics/resilience/${model.modelId}`;
                  }
                },
              ]
            },
            {
              label: (
                <span>
                  Delete
                  {!this.props.isAdmin && (
                    <LockOutlined style={{ fontSize: '11px', color: colors.warning, marginLeft: '6px' }} />
                  )}
                </span>
              ),
              icon: <RestOutlined />,
              disabled: !this.props.isAdmin,
              tooltip: !this.props.isAdmin ? "Admin access required" : "Permanently delete this model from the database",
              onClick: () => {
                deleteModel(model.modelId);
                notify.success(`Model ${model.modelId} has been deleted`);
              }
            }
          ];
          return (
            <Select placeholder="Select action"
              style={{ width: '100%', minWidth: 140 }}
              popupMatchSelectWidth={false}
              value={selectedOption}
              onChange={(value, option) => handleOptionClick(option, model.modelId)}
            >
              {options.map(option => {
                if (option.options) {
                  return (
                    <OptGroup key={option.label} label={option.label}>
                      {option.options.map(subOption => (
                        <Option key={subOption.label} value={subOption.url} onClick={subOption.onClick}>
                          <Space wrap>
                            {subOption.icon}
                            {subOption.label}
                          </Space>
                        </Option>
                      ))}
                    </OptGroup>
                  );
                } else {
                  const optionContent = (
                    <Space wrap>
                      {option.icon}
                      {option.label}
                    </Space>
                  );
                  
                  return (
                    <Option 
                      key={option.label} 
                      value={option.url} 
                      onClick={option.onClick}
                      disabled={option.disabled}
                    >
                      {option.tooltip ? (
                        <Tooltip title={option.tooltip} placement="left">
                          {optionContent}
                        </Tooltip>
                      ) : (
                        optionContent
                      )}
                    </Option>
                  );
                }
              })}
            </Select>
          );
        },
      },
    ];

    return (
      <LayoutPage pageTitle="All Models" pageSubTitle="All the machine learning models">
        <div style={{ marginBottom: '16px', display: 'flex', justifyContent: 'flex-end' }}>
          <Tooltip title={!this.props.isAdmin ? "Admin access required" : "Delete all models from the database"}>
            <Button 
              type="primary" 
              danger 
              icon={<DeleteOutlined />}
              onClick={this.showDeleteAllModelsConfirm}
              disabled={dataSource.length === 0 || !this.props.isAdmin}
            >
              Delete All Models
            </Button>
          </Tooltip>
        </div>
        <Table 
          columns={columns} 
          dataSource={dataSource}
          pagination={{ pageSize: 10 }}
          scroll={{ y: 'calc(100vh - 320px)' }}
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
                <Card 
                  title={
                    <span style={{ fontSize: '16px', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '8px' }}>
                      📋 Build Configuration
                      <Tag color="blue" style={{ fontSize: '11px' }}>JSON</Tag>
                    </span>
                  }
                  bordered={false}
                  size="small"
                  style={{ background: 'var(--maip-bg-subtle)' }}
                >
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
                </Card>
              );
            },
          }}
          locale={{
            emptyText: <EmptyState description="No models found! Let's build a new one!" />,
          }}
        />
      </LayoutPage>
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

export default connect(mapPropsToStates, mapDispatchToProps)(withUserRole(ModelListPage));
