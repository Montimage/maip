import React, { Component } from "react";
import PageLayout from '../components/PageLayout';
import { 
  getBeforeLastPath,
  getLastPath,
  getNumberFeaturesModel,
  getFilteredFeaturesModel,
  getConfigScatterPlot,
} from "../utils";
import {
  requestViewModelDatasets,
} from "../api";
import { Col, Row, Table, Card, Statistic, Typography } from 'antd';
import { ClockCircleOutlined, DatabaseOutlined, FileTextOutlined, AppstoreOutlined } from '@ant-design/icons';
import Papa from "papaparse";
import FeatureCharts from '../components/FeatureCharts';
import FeatureDescriptions from '../components/FeatureDescriptions';
import { colors } from '../theme';

let featuresDescriptions = {};

class DatasetPage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      csvData: [],
    };
  }

  async fetchCSVData(modelId, datasetType) {
    try {
      const csvDataString = await requestViewModelDatasets(modelId, datasetType);
  
      Papa.parse(csvDataString, {
        header: true,
        skipEmptyLines: true,
        delimiter: ';',
        complete: (results) => {
          const csvData = results.data;
          this.setState({ csvData });
        },
        error: () => {
          console.error('Error parsing CSV file');
        },
      });
    } catch (error) {
      console.error("Failed to fetch model dataset:", error);
    }
  }

  componentDidMount() {
    const modelId = getBeforeLastPath(2);
    const datasetType = getLastPath();
    this.fetchCSVData(modelId, datasetType);
  }

  render() {
    const modelId = getBeforeLastPath(2);
    const datasetType = getLastPath();
    const { 
      csvData, 
    } = this.state;

    const numberFeatures = getNumberFeaturesModel(modelId);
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
          return a[key].localeCompare(b[key]);
        }
      },
    })) : [];

    const scatterBuilder = (data, x, y) => getConfigScatterPlot(modelId, data, x, y);

    return (
      <PageLayout pageTitle="Dataset" 
        pageSubTitle={`${datasetType.charAt(0).toUpperCase() + datasetType.slice(1)}ing dataset of the model ${modelId}`}>

        {/* Dataset Summary */}
        <Card style={{ marginBottom: 24 }}>
          <div style={{ textAlign: 'center', marginBottom: 12 }}>
            <strong style={{ fontSize: 16 }}>Dataset Summary</strong>
          </div>
          <Row gutter={16}>
            <Col span={6}>
              <Card hoverable size="small" style={{ textAlign: 'center', minHeight: '92px' }}>
                <Statistic
                  title="Type"
                  value={`${datasetType.charAt(0).toUpperCase() + datasetType.slice(1)} Dataset`}
                  prefix={<FileTextOutlined />}
                  valueStyle={{ fontSize: 18, fontWeight: 'bold', color: colors.purple }}
                />
              </Card>
            </Col>
            <Col span={6}>
              <Card hoverable size="small" style={{ textAlign: 'center', minHeight: '92px' }}>
                <Statistic
                  title="Model ID"
                  value={modelId}
                  prefix={<AppstoreOutlined />}
                  valueStyle={{ fontSize: modelId.length > 15 ? 14 : 18, fontWeight: 'bold', color: colors.orange, wordBreak: 'break-word', whiteSpace: 'normal', lineHeight: '1.3', display: 'block', maxWidth: '100%' }}
                />
              </Card>
            </Col>
            <Col span={6}>
              <Card hoverable size="small" style={{ textAlign: 'center', minHeight: '92px' }}>
                <Statistic
                  title="Total Samples"
                  value={csvData.length.toLocaleString()}
                  prefix={<ClockCircleOutlined />}
                  valueStyle={{ fontSize: 18, fontWeight: 'bold', color: colors.primary }}
                />
              </Card>
            </Col>
            <Col span={6}>
              <Card hoverable size="small" style={{ textAlign: 'center', minHeight: '92px' }}>
                <Statistic
                  title="Total Features"
                  value={numberFeatures}
                  prefix={<DatabaseOutlined />}
                  valueStyle={{ fontSize: 18, fontWeight: 'bold', color: colors.success }}
                />
              </Card>
            </Col>
          </Row>
        </Card>

        {/* Dataset Table */}    
        <Card style={{ marginBottom: 16 }} id="data">
          <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>Dataset</h3>
          <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 12, fontSize: '13px' }}>
            Complete dataset with all features and samples
          </Typography.Text>
          <div style={{ overflow: 'auto' }}>
            <Table 
              columns={columns} 
              dataSource={csvData} 
              size="small" 
              scroll={{ x: 'max-content' }}
              pagination={{ 
                pageSize: 10, 
                showTotal: (total) => `Total ${total} records`,
                showSizeChanger: true,
                pageSizeOptions: ['10', '20', '50', '100']
              }}
            />
          </div>
        </Card>

        {/* Feature Descriptions */}
        <Card style={{ marginBottom: 16 }} id="feature_descriptions">
          <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>Feature Descriptions</h3>
          <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 12, fontSize: '13px' }}>
            Detailed metadata and explanations for each extracted feature
          </Typography.Text>
          <FeatureDescriptions data={csvData} showTitle={false} />
        </Card>

        {/* Feature Charts */}
        <FeatureCharts 
          data={csvData} 
          scatterConfigBuilder={scatterBuilder} 
          showSectionTitle={false}
          barFeatureOptions={categoricalFeatures}
          restrictBarToOptionsOnly={true}
        />
        
      </PageLayout>
    );
  }
}

export default DatasetPage;