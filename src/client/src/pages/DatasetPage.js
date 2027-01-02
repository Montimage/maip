import React, { Component } from "react";
import PageLayout from '../components/PageLayout';
import { 
  getBeforeLastPath,
  getLastPath,
  getNumberFeaturesModel,
  isModelFeature,
  getFilteredFeaturesModel,
  getConfigScatterPlot,
} from "../utils";
import { fetchModelDataset } from "../utils/modelLifecycle";
import { isAbort } from "../utils/jobs";
import { Spin, Table, Tabs } from 'antd';
import { EmptyState, ErrorAlert, Panel, SectionTitle, StatTiles } from '../components/ui';
import FeatureCharts from '../components/FeatureCharts';
import FeatureDescriptions from '../components/FeatureDescriptions';

let featuresDescriptions = {};

class DatasetPage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      csvData: [],
      loading: true,
      error: null,
    };
    this.rowKeys = new Map();
  }

  async fetchCSVData(modelId, datasetType) {
    this.setState({ loading: true, error: null });
    try {
      const csvData = await fetchModelDataset(modelId, datasetType, { signal: this.abort.signal });
      // Row keys kept outside the rows, so they don't show up as a dataset column or feature
      this.rowKeys = new Map(csvData.map((row, i) => [row, i]));
      this.setState({ csvData, loading: false });
    } catch (error) {
      if (isAbort(error)) return;
      console.error("Failed to fetch model dataset:", error);
      this.setState({ csvData: [], loading: false, error: error.message || String(error) });
    }
  }

  componentDidMount() {
    this.abort = new AbortController();
    const modelId = getBeforeLastPath(2);
    const datasetType = getLastPath();
    this.fetchCSVData(modelId, datasetType);
  }

  componentWillUnmount() {
    if (this.abort) this.abort.abort();
  }

  render() {
    const modelId = getBeforeLastPath(2);
    const datasetType = getLastPath();
    const { csvData, loading, error } = this.state;

    // model inputs among the dataset's columns (not the flow keys nor the label)
    const numberFeatures = csvData.length > 0 ?
      Object.keys(csvData[0]).filter(isModelFeature).length : getNumberFeaturesModel(modelId);
    featuresDescriptions = getFilteredFeaturesModel(modelId);

    const categoricalFeatures = Object.entries(featuresDescriptions)
      .filter(([key, value]) => value.type === 'categorical')
      .map(([key, value]) => key);

    const columns = csvData.length > 0 ? Object.keys(csvData[0]).map(key => ({
      title: key,
      dataIndex: key,
      sorter: (a, b) => {
        const aVal = parseFloat(a[key]);
        const bVal = parseFloat(b[key]);
        if (!isNaN(aVal) && !isNaN(bVal)) {
          return aVal - bVal;
        } else {
          return String(a[key] ?? '').localeCompare(String(b[key] ?? ''));
        }
      },
    })) : [];

    const scatterBuilder = (data, x, y) => getConfigScatterPlot(modelId, data, x, y);

    return (
      <PageLayout pageTitle="Dataset" 
        pageSubTitle={`${datasetType.charAt(0).toUpperCase() + datasetType.slice(1)}ing dataset of the model ${modelId}`}>

        <SectionTitle>Summary</SectionTitle>
        <StatTiles items={[
          { label: 'Type', value: `${datasetType.charAt(0).toUpperCase() + datasetType.slice(1)} Dataset` },
          { label: 'Model ID', value: modelId },
          { label: 'Total Samples', value: loading ? 'Loading…' : csvData.length.toLocaleString(), testId: 'dataset-total-samples' },
          { label: 'Total Features', value: numberFeatures },
        ]} />

        <SectionTitle>Dataset</SectionTitle>
        {error && (
          <div data-testid="dataset-error">
            <ErrorAlert title="Could not load the dataset" error={error} style={{ marginBottom: 16 }} />
          </div>
        )}
        <Spin spinning={loading} tip="Loading the dataset...">
        {/* Charts are only mounted in the active tab, so they size to a visible container */}
        <Tabs destroyOnHidden items={[
          {
            key: 'data',
            label: 'Data',
            children: (
              // The table scrolls sideways inside its panel; the panel never widens the page
              <Panel id="data" title="Dataset" description="Complete dataset with all features and samples" style={{ overflow: 'hidden' }}>
                <Table
                  data-testid="dataset-table"
                  columns={columns}
                  dataSource={csvData}
                  rowKey={(row) => this.rowKeys.get(row)}
                  size="small"
                  scroll={{ x: 'max-content' }}
                  pagination={{
                    pageSize: 10,
                    showTotal: (total) => `Total ${total} records`,
                    showSizeChanger: true,
                    pageSizeOptions: ['10', '20', '50', '100']
                  }}
                />
              </Panel>
            ),
          },
          {
            key: 'features',
            label: 'Features',
            children: (
              <Panel id="feature_descriptions" title="Feature Descriptions" description="Detailed metadata and explanations for each extracted feature">
                <FeatureDescriptions data={csvData} showTitle={false} />
              </Panel>
            ),
          },
          {
            key: 'analysis',
            label: 'Analysis',
            children: csvData.length > 0 ? (
              <FeatureCharts
                data={csvData}
                scatterConfigBuilder={scatterBuilder}
                showSectionTitle={false}
                barFeatureOptions={categoricalFeatures}
                restrictBarToOptionsOnly={true}
              />
            ) : (
              <Panel><EmptyState description={loading ? 'The dataset is still loading' : 'No data'} /></Panel>
            ),
          },
        ]} />
        </Spin>
      </PageLayout>
    );
  }
}

export default DatasetPage;