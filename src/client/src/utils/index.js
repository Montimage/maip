import {
  AD_FEATURES_DESCRIPTIONS,
  FEATURE_SETS,
  DEFAULT_FEATURE_SET,
  AD_OUTPUT_LABELS,
  AD_COLUMNS_PERF_STATS,
  HEADER_ACCURACY_STATS, LABEL_COLORS_AD,
  LABEL_MAPPING_AD,
  AD_OUTPUT_LABELS_XAI,
  AD_CLASS_MAPPING
} from "../constants";
import { colors } from '../theme';

/**
 * Add new element into array
 * @param {Array} array The array to be added
 * @param {Object} newElement New element to be updated or added
 */
export const addNewElementToArray = (array, newElement) => {
  let found = false;
  for (let index = 0; index < array.length; index++) {
    const element = array[index];
    if (element.id === newElement.id) {
      // Found the element - update
      array[index] = { ...newElement };
      // array.splice(index, 1);
      // array.push(newElement);
      found = true;
      break;
    }
  }
  if (!found) {
    array.push(newElement);
  }
  return array;
};

export const removeElementFromArray = (array, elmId) => {
  let isDeleted = false;
  for (let index = 0; index < array.length; index++) {
    const element = array[index];
    if (element.id === elmId) {
      array.splice(index, 1);
      isDeleted = true;
      break;
    }
  }
  if (!isDeleted) {
    console.log(`[ERROR] Cannot find the element: ${elmId}`);
    return null;
  }
  return array;
};

/**
 * Get the last path in the URL /this-is-the-last-path?not-this-part
 */
export const getLastPath = () => {
  const array = window.location.pathname.split('/');
  let lastPath = array[array.length - 1];
  if (lastPath) {
    lastPath = lastPath.split('?')[0]; // Remove query path
  }
  return lastPath;
}

/**
 * True when the URL ends with a model id rather than one of the page's base paths
 * (e.g. /xai/shap/sae-dense-cicids2017.h5 vs /xai/shap). Read on each call: pages are reached without reloads.
 */
export const isModelIdInPath = (...basePaths) => !basePaths.includes(getLastPath());

// last-path (id = 1), right-before-last-path (id = 2)
export const getBeforeLastPath = (id) => {
  const array = window.location.pathname.split('/');
  return array[array.length - id];
}

export const getFilteredModels = (models = []) => {
  if (!Array.isArray(models)) {
    return [];
 }
  return models;
}

export const getFilteredModelsOptions = (models = []) => {
  const filteredModels = getFilteredModels(models);

  if (!filteredModels.length) {
    return [];
  }

  return filteredModels.map(model => ({
    value: model.modelId,
    label: model.modelId,
  }));
}

export const getColumnsPerfStats = () => AD_COLUMNS_PERF_STATS;

export const getFilteredFeatures = () => AD_FEATURES_DESCRIPTIONS;

export const getFilteredFeaturesModel = (modelId) => AD_FEATURES_DESCRIPTIONS;

/** True for a model input (not a flow key such as ip.session_id, nor the label or the score). */
export const isModelFeature = (name) => {
  const d = AD_FEATURES_DESCRIPTIONS[name];
  return d ? d.group === 'flow' || d.group === 'context' : !['key', 'ip', 'malware', 'malware_prob'].includes(name);
};

/**
 * Input features of a model: from its model.json (GET /api/models `meta`), else from the feature set
 * of its build configuration, else the default feature set.
 */
export const getModelFeatures = (modelId, models) => {
  const model = (models || []).find((m) => m && m.modelId === modelId);
  if (model && model.meta && Array.isArray(model.meta.features)) return model.meta.features;
  const params = (model && model.buildConfig && model.buildConfig.training_parameters) || {};
  return FEATURE_SETS[params.feature_set] || FEATURE_SETS[DEFAULT_FEATURE_SET];
};

export const getFilteredFeaturesOptions = (modelId, models) =>
  [...getModelFeatures(modelId, models)].sort().map((label) => ({ value: label, label }));

export const getNumberFeatures = (modelId, models) => getModelFeatures(modelId, models).length;

export const getNumberFeaturesModel = getNumberFeatures;

const getLabelScatterPlot = (modelId, data) => {
  return LABEL_MAPPING_AD[data.malware];
};

export const getConfigScatterPlot = (modelId, csvData, xScatterFeature, yScatterFeature) => {
  const labelCsvData = csvData.map((data) => {
    const { label } = getLabelScatterPlot(modelId, data);
    return { ...data, label };
  });
  //console.log(labelCsvData);

  const configScatter = {
    appendPadding: 10,
    data: labelCsvData,
    xField: xScatterFeature,
    yField: yScatterFeature,
    shape: 'circle',
    colorField: 'label',
    // Specify points' color based on label
    color: ({ label }) => {
      return LABEL_COLORS_AD[label];
    },
    size: 4,
    yAxis: {
      title: {
        text: yScatterFeature,
        style: {
          fontSize: 16,
        },
      },
      nice: true,
      line: {
        style: {
          stroke: '#aaa',
        },
      },
    },
    xAxis: {
      title: {
        text: xScatterFeature,
        style: {
          fontSize: 16,
        },
      },
      grid: {
        line: {
          style: {
            stroke: 'rgba(128, 128, 128, 0.2)',
          },
        },
      },
      nice: true,
      line: {
        style: {
          stroke: '#aaa',
        },
      },
    },
    // regressionLine: {
    //   type: 'linear', // linear, exp, loess, log, poly, pow, quad
    // },
  };

  return configScatter;
}

export const getLabelsList = (modelId) => AD_OUTPUT_LABELS;

export const getLabelsListXAI = (modelId) => AD_OUTPUT_LABELS_XAI;

export const getLabelsListAppXAI = () => AD_OUTPUT_LABELS_XAI;

const computeAccuracy = (confusionMatrix) => {
  const correctPredictions = confusionMatrix.reduce((sum, row, i) => sum + row[i], 0);
  const totalPredictions = confusionMatrix.reduce((sum, row) => sum + row.reduce((a, b) => a + b, 0), 0);
  return (correctPredictions / totalPredictions).toFixed(6);
}

const calculateMetrics = (TP, FP, FN) => {
  const precision = Number((TP / (TP + FP)).toFixed(6));
  const recall = Number((TP / (TP + FN)).toFixed(6));
  const f1Score = Number((2 * precision * recall / (precision + recall)).toFixed(6));
  const support = TP + FN;
  return [precision, recall, f1Score, support];
}

// Remove dataset's path of the buildConfig for AD models
export const removeCsvPath = (buildConfig) => {
  const updatedDatasets = buildConfig.datasets.map((dataset) => {
    const parts = dataset.csvPath.split('/');
    const newCsvPath = parts.slice(parts.indexOf('outputs') + 1).join('/');
    //console.log(newCsvPath);
    return {
      ...dataset,
      csvPath: newCsvPath,
    };
  });

  // remove "total_samples" for old buildConfig
  const { total_samples, ...newBuildConfig } = buildConfig;
  return {
    ...newBuildConfig,
    datasets: updatedDatasets,
  };
}

export const convertBuildConfigStrToJson = (buildConfig) => {
  return JSON.stringify(removeCsvPath(buildConfig), null, 2);
};

export const getConfigConfusionMatrix = (modelId, confusionMatrix) => {
  const classificationLabels = AD_OUTPUT_LABELS;
  const cmStr = confusionMatrix.map((row, i) => `${i},${row.join(',')}`).join('\n');
  const rows = cmStr.trim().split('\n');
  const data = rows.flatMap((row, i) => {
    const cols = row.split(',');
    const rowTotal = cols.slice(1).reduce((acc, val) => acc + Number(val), 0);
    return cols.slice(1).map((val, j) => ({
      actual: classificationLabels[i],
      predicted: classificationLabels[j],
      count: Number(val),
      percentage: `${((Number(val) / rowTotal) * 100).toFixed(2)}%`,
    }));
  });

  // Fixed size with fixed padding so the plot area, and so each of the 4 cells, is a square:
  // plot = (width - left - right) x (height - top - bottom) = 280 x 280
  const CM_PADDING = [16, 16, 64, 140]; // top, right, bottom (class names + "Predicted"), left (class names + "Observed")
  const CM_PLOT = 280;
  const configCM = {
    data: data,
    autoFit: false,
    width: CM_PLOT + CM_PADDING[1] + CM_PADDING[3],
    height: CM_PLOT + CM_PADDING[0] + CM_PADDING[2],
    padding: CM_PADDING,
    xField: 'predicted',
    yField: 'actual',
    colorField: 'count',
    // Medium to dark blue: white labels stay readable on every cell, in light and dark mode
    color: ['#4a86e0', '#0b2a6f'],
    tooltip: false,
    // The 4 cells touch: no gaps, borders or grid lines between them
    xAxis: { title: { style: { fontSize: 20 }, text: 'Predicted', }, grid: null },
    yAxis: { title: { style: { fontSize: 20 }, text: 'Observed', }, grid: null },
    label: {
      visible: true,
      position: 'middle',
      style: {
        fontSize: 18,
        fill: '#ffffff',
      },
      formatter: (datum) => {
        return `${datum.count}\n(${datum.percentage})`;
      },
    },
    heatmapStyle: {
      lineWidth: 0,
    },
  };

  return configCM;
}

export const getTablePerformanceStats = (modelId, stats, confusionMatrix) => {
  let dataStats = [];

  // Determine the number of classes based on model type
  const classificationLabels = AD_OUTPUT_LABELS;
  console.log(classificationLabels);
  console.log(classificationLabels.length);
  const numClasses = modelId && classificationLabels.length;
  console.log(confusionMatrix);
  const accuracy = computeAccuracy(confusionMatrix);
  console.log(accuracy);

  const statsStr = stats.map((row, i) => `${i},${row.join(',')}`).join('\n');
  console.log(statsStr);
  const rowsStats = statsStr.split('\n').map(row => row.split(','));
  console.log(rowsStats);

  // Loop over the rows in rowsStats excluding the accuracy row
  for (let rowIndex = 0; rowIndex < numClasses; rowIndex++) {
    const row = rowsStats[rowIndex];
    HEADER_ACCURACY_STATS.forEach((metric, metricIndex) => {
      if (!dataStats[metricIndex]) {
        dataStats[metricIndex] = {
          key: metricIndex.toString(),
          metric,
        };
      }
      if (row && row[metricIndex + 1]) {
        dataStats[metricIndex]['class' + rowIndex] = +row[metricIndex + 1];
      }
    });
  }

  // Append the accuracy metric to the stats
  const accuracyRow = {
    key: dataStats.length.toString(),
    metric: 'accuracy',
  };
  for (let i = 0; i < numClasses; i++) {
    accuracyRow['class' + i] = accuracy;
  }
  dataStats.push(accuracyRow);
  return dataStats;
}

/**
 * Impact of a poisoning attack: accuracy drop on the test set, in percentage points,
 * (accuracy before - accuracy after) * 100. Negative when the retrained model does better.
 * null when a matrix is missing or empty.
 */
export const calculateImpactMetric = (confusionMatrix, attacksConfusionMatrix) => {
  const accuracy = (cm) => {
    if (!Array.isArray(cm) || !cm.length) return null;
    const total = cm.reduce((sum, row) => sum + row.reduce((a, b) => a + b, 0), 0);
    return total ? cm.reduce((sum, row, i) => sum + (row[i] || 0), 0) / total : null;
  };
  const before = accuracy(confusionMatrix);
  const after = accuracy(attacksConfusionMatrix);
  return before === null || after === null ? null : (before - after) * 100;
};

/** Resilience level for an accuracy drop in percentage points (see calculateImpactMetric). */
export const resilienceLevel = (drop) => {
  if (drop === null || drop === undefined || Number.isNaN(drop)) return null;
  if (drop > 10) return { label: 'Low', tag: 'error' };
  if (drop > 5) return { label: 'Medium', tag: 'warning' };
  return { label: 'High', tag: 'success' };
};

export const updateConfusionMatrix = (predictions, cutoffProb) => {
  // TODO: use highCutoff and lowCutoff
  // let highCutoff = cutoffProb;
  // let lowCutoff = 0.33;
  const classificationLabels = AD_OUTPUT_LABELS;
  const numClasses = classificationLabels.length;
  let confusionMatrix = Array.from({ length: numClasses }, () => Array(numClasses).fill(0));
  let stats = [];

  predictions.forEach((d) => {
    if (isNaN(d.prediction) || isNaN(d.trueLabel)) return;
    const predictedClass = d.prediction >= cutoffProb ? 1 : 0;
    if (confusionMatrix[d.trueLabel] &&
      (confusionMatrix[d.trueLabel][predictedClass] !== undefined)) {
      confusionMatrix[d.trueLabel][predictedClass]++;
    } else {
      console.warn(`Unexpected index encountered: ${d.trueLabel}, ${predictedClass}`);
    }
  });

  for (let i = 0; i < numClasses; i++) {
    const TP = confusionMatrix[i][i];
    const FP = confusionMatrix.map(row => row[i]).reduce((a, b) => a + b) - TP;
    const FN = confusionMatrix[i].reduce((a, b) => a + b) - TP;
    stats.push(calculateMetrics(TP, FP, FN));
  }

  const classificationData = classificationLabels.map((label, index) => {
    return {
      "cutoffProb": "Below cutoff",
      "class": label,
      "value": confusionMatrix[index][index]
    }
  }).concat(classificationLabels.map((label, index) => {
    return {
      "cutoffProb": "Above cutoff",
      "class": label,
      "value": confusionMatrix.reduce((acc, row) => acc + row[index], 0) - confusionMatrix[index][index]
    }
  }));

  return {
    confusionMatrix,
    stats,
    classificationData
  };
}

export const getConfigClassification = (classificationData) => {
  const configClassification = {
    data: classificationData,
    xField: 'cutoffProb',
    yField: 'value',
    seriesField: 'class',
    isPercent: true,
    isStack: true,
    meta: {
      value: {
        min: 0,
        max: 1,
        alias: 'Fraction',
      },
      cutoffProb: {
        alias: 'Cutoff Probability',
      },
    },
    xAxis: {
      title: {
        text: 'Cutoff Probability',
        style: {
          fontSize: 13,
          fontWeight: 600,
        },
      },
      label: {
        style: {
          fontSize: 11,
        },
      },
    },
    yAxis: {
      title: {
        text: 'Fraction of Samples',
        style: {
          fontSize: 13,
          fontWeight: 600,
        },
      },
      label: {
        formatter: (v) => `${(parseFloat(v) * 100).toFixed(0)}%`,
        style: {
          fontSize: 11,
        },
      },
    },
    label: {
      position: 'middle',
      content: (item) => {
        const percentage = (item.value * 100).toFixed(1);
        return percentage > 5 ? `${percentage}%` : '';
      },
      style: {
        fill: '#fff',
        fontSize: 11,
        fontWeight: 600,
        textAlign: 'center',
      },
    },
    tooltip: {
      shared: true,
      showTitle: true,
      formatter: (datum) => {
        return {
          name: datum.class,
          value: `${(datum.value * 100).toFixed(2)}%`,
        };
      },
    },
    legend: {
      position: 'top-right',
      itemName: {
        style: {
          fontSize: 12,
        },
      },
    },
    color: [colors.primary, colors.success, colors.warning, colors.error],
    columnStyle: {
      radius: [2, 2, 0, 0],
    },
    interactions: [
      {
        type: 'element-highlight-by-color',
      },
      {
        type: 'element-link',
      },
    ],
    animation: {
      appear: {
        animation: 'scale-in-y',
        duration: 500,
      },
    },
  };

  return configClassification;
}

export const computeCutoff = (predictions, cutoffPercentile) => {
  // Sort the predictions array based on the prediction values in ascending order
  predictions.sort((a, b) => a.prediction - b.prediction);

  // Determine the index corresponding to the cutoff percentile
  const cutoffIndex = Math.floor(predictions.length * cutoffPercentile);

  // Retrieve the prediction value at the cutoff index
  const cutoffProb = predictions[cutoffIndex].prediction;

  //console.log('Cutoff Percentile of samples:', cutoffPercentile);
  //console.log('Cutoff Prediction Probability:', cutoffProb);

  return cutoffProb;
}

export const getDataPrecision = (predictions) => {
  let labelCounts = {}, correctCounts = {}, precisionArray = [];

  for (let i = 1; i <= 3; i++) {
    labelCounts[i] = 0;
    correctCounts[i] = 0;
  }

  for (const predObj of Object.values(predictions)) {
    const { prediction, trueLabel } = predObj;
    labelCounts[prediction]++;
    if (prediction === trueLabel) {
      correctCounts[prediction]++;
    }
  }

  for (let i = 1; i <= 3; i++) {
    const precision = (labelCounts[i] === 0)
                        ? 0
                        : correctCounts[i] / labelCounts[i];
    precisionArray.push(precision);
  }

  const dataPrecision = precisionArray.map((precision, index) => ({
    label: (index + 1).toString(),
    precision: precision
  }));

  return dataPrecision;
}

export const getConfigBarPlot = (csvData, barFeature) => {
  const countByFeature = csvData.reduce((acc, row) => {
    const category = row[barFeature];
    return { ...acc, [category]: (acc[category] || 0) + 1 };
  }, {});
  const totalCount = Object.values(countByFeature).reduce((acc, count) => acc + count, 0);
  const dataBar = Object.entries(countByFeature).map(([category, count]) => ({
    feature: category,
    count,
    percentage: (count / totalCount) * 100,
  }));

  const configBar = {
    data: dataBar,
    xField: 'count',
    yField: 'feature',
    seriesField: 'feature',
    legend: {
      position: 'top-right',
    },
    label: {
      position: 'middle',
      /*content: ({ percentage }) => `${percentage.toFixed(2)}%`,*/
      formatter: (datum) => `${datum.count} (${datum.percentage.toFixed(2)}%)`,
      style: {
        fill: '#FFFFFF',
        fontSize: 16,
      },
    },
    xAxis: {
      title: {
        text: barFeature,
        style: {
          fontSize: 16,
        },
      },
    },
    yAxis: {
      title: {
        text: 'frequency',
        style: {
          fontSize: 16,
        },
      },
    },
    interactions: [{ type: 'element-highlight' }],
  };

  return configBar;
}

function median(data) {
  const sortedData = data.slice().sort((a, b) => a - b);
  const mid = Math.floor(sortedData.length / 2);
  return sortedData.length % 2 === 0 ? (sortedData[mid - 1] + sortedData[mid]) / 2 : sortedData[mid];
}

function quartiles(data) {
  const sortedData = data.slice().sort((a, b) => a - b);
  const mid = Math.floor(data.length / 2);
  const q1 = median(sortedData.slice(0, mid));
  const q3 = median(sortedData.slice(mid + (data.length % 2 === 0 ? 0 : 1)));
  return [q1, q3];
}

function selectBinWidth(data, option) {
  const n = data.length;
  let binWidth;

  switch (option) {
    case 'square-root':
      binWidth = Math.ceil(Math.sqrt(n));
      break;
    case 'sturges':
      binWidth = Math.ceil(1 + Math.log2(n));
      break;
    case 'scott':
      const sum = data.reduce((acc, d) => acc + d, 0);
      const mean = sum / n;
      const s = Math.sqrt(data.reduce((acc, d) => acc + (d - mean) ** 2, 0) / n);
      binWidth = Math.ceil(3.5 * s / Math.pow(n, 1/3));
      break;
    case 'freedman-diaconis':
      const [q1, q3] = quartiles(data);
      const iqr = q3 - q1;
      binWidth = Math.ceil(2 * iqr / Math.pow(n, 1/3));
      break;
    default:
      throw new Error(`Invalid option: ${option}`);
  }

  return binWidth;
}

function computeFeatureStatistics(values) {
  const n = values.length;
  const nonMissingValues = values.filter((value) => !isNaN(value));
  const numMissingValues = n - nonMissingValues.length;
  const mean = nonMissingValues.reduce((sum, value) => sum + value, 0) / nonMissingValues.length;
  const variance = nonMissingValues.reduce((sum, value) => sum + (value - mean) ** 2, 0) / n;
  const stdDev = Math.sqrt(variance);
  const medianValue = median(nonMissingValues);
  // reduce instead of spread: spreading large arrays overflows the call stack
  const min = nonMissingValues.reduce((a, b) => (b < a ? b : a), Infinity);
  const max = nonMissingValues.reduce((a, b) => (b > a ? b : a), -Infinity);
  const uniqueValues = new Set(values.filter((value) => !isNaN(value)));
  const numUniqueValues = uniqueValues.size;

  return {
    numUniqueValues, numMissingValues, mean, stdDev, medianValue, min, max,
  };
}

export const getTableDatasetsStats = (csvData, selectedFeature) => {
  const featureValues = csvData.map((d) => d[selectedFeature]);
  const featureValuesFloat = featureValues.map((value) => parseFloat(value));

  const {
    numUniqueValues,
    numMissingValues,
    mean,
    stdDev,
    medianValue,
    min,
    max,
  } = computeFeatureStatistics(featureValuesFloat);

  const dataStats = [
    {
      feature: selectedFeature,
      unique: numUniqueValues,
      missing: numMissingValues,
      mean: mean.toFixed(2),
      stdDev: stdDev.toFixed(2),
      median: parseFloat(medianValue).toFixed(2),
      min: min.toFixed(2),
      max: max.toFixed(2),
    },
  ];

  return dataStats;
}

export const getConfigHistogram = (csvData, selectedFeature, binWidthChoice) => {
  const featureValues = csvData.map((d) => d[selectedFeature]);
  const histogramData = featureValues.map((value) => ({ value: parseFloat(value) }));
  //console.log(histogramData);
  const data = histogramData.map((d) => ({ value: d.value }));
  const binWidth = selectBinWidth(histogramData, binWidthChoice);

  // WIP: compute average values of histogram bins
  const minValue = histogramData.reduce((min, d) => d.value < min ? d.value : min, Number.MAX_VALUE);
  const maxValue = histogramData.reduce((max, d) => d.value > max ? d.value : max, Number.MIN_VALUE);
  const numBins = Math.ceil((maxValue - minValue) / binWidth);
  // Create bins
  const bins = [];
  for (let i = 0; i < numBins; i++) {
    const bin = {
      values: [],
      average: 0,
    };
    bin.start = minValue + i * binWidth;
    bin.end = bin.start + binWidth;
    bins.push(bin);
  }

  // Assign data points to bins
  histogramData.forEach((d) => {
    const value = d.value;
    for (let i = 0; i < numBins; i++) {
      const bin = bins[i];
      if (value >= bin.start && value < bin.end) {
        bin.values.push(value);
        break;
      }
    }
  });

  // Compute average value of each bin
  bins.forEach((bin) => {
    const sum = bin.values.reduce((a, b) => a + b, 0);
    bin.average = sum / bin.values.length;

  });
  const binAverages = bins.map((bin) => bin.average);
  console.log(binAverages);

  const configHistogram = {
    data,
    binField: 'value',
    binWidth,
    xAxis: {
      title: {
        text: `histogram bins`,
        style: { fontSize: 16 }
      },
    },
    yAxis: {
      title: {
        text: 'count',
        style: { fontSize: 16 }
      },
    },
    interactions: [
      {
        type: 'element-highlight',
      },
    ],
    // TODO: how to display average of bins on the plot ?
    // TODO: update color of bars width small values to make them visible ?
  };

  return configHistogram;
}

export const getConfigLabelsColumn = (dataLabelsColumn) => {
  const configLabelsColumn = {
    data: dataLabelsColumn,
    xField: 'datasetType',
    yField: 'value',
    seriesField: 'class',
    isPercent: true,
    isStack: true,
    color: ({ class: className }) => {
      // Malware/attack classes in red, normal/benign in blue
      const classLower = String(className).toLowerCase();
      const isMalware = classLower.includes('malware') || 
                       classLower.includes('attack') || 
                       classLower.includes('ddos') ||
                       classLower.includes('malicious') ||
                       className === '1';
      return isMalware ? colors.error : colors.primary;
    },
    xAxis: {
      title: {
        text: 'Dataset Type',
        style: {
          fontSize: 14,
          fontWeight: 600,
        },
      },
    },
    yAxis: {
      title: {
        text: 'Percentage (%)',
        style: {
          fontSize: 14,
          fontWeight: 600,
        },
      },
    },
    meta: {
      value: {
        min: 0,
        max: 1,
      },
    },
    label: {
      position: 'middle',
      content: (item) => {
        return `${item.count} (${(item.value * 100).toFixed(2)}%)`;
      },
      style: {
        fill: '#fff',
        fontSize: 16,
      },
    },
    tooltip: false,
    interactions: [
      {
        type: 'element-highlight-by-color',
      },
      {
        type: 'element-link',
      },
    ],
  };

  return configLabelsColumn;
}

/** Ground truth of test sample `index` from the model's predictions ("prob,label" lines); '' if unknown. */
export const getTrueLabel = (modelId, predictions, index) => {
  if (typeof predictions !== 'string' || !Number.isInteger(index) || index < 0) return '';
  const line = predictions.split('\n')[index];
  if (!line || !line.includes(',')) return '';  // past the end of the test set
  const trueLabel = line.split(',')[1];
  return AD_CLASS_MAPPING[parseInt(trueLabel, 10)] || '';
}
/** Human-readable size: 1536 -> "1.5 KB" (binary units). Non-numbers and negatives give "0 B". */
export const formatBytes = (bytes) => {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.max(0, Math.min(sizes.length - 1, Math.floor(Math.log(n) / Math.log(k))));
  return `${parseFloat((n / k ** i).toFixed(2))} ${sizes[i]}`;
};
