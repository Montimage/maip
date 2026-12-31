import {
  combineReducers
} from 'redux';

import notificationReducer from './notificationReducer';
import allModelsReducer from './allModelsReducer';
import modelReducer from './modelReducer';
import xaiStatusReducer from './xaiStatusReducer';
import shapReducer from './shapReducer';
import limeReducer from './limeReducer';
import reportsReducer from './reportsReducer';
import metricsReducer from './metricsReducer';
import attacksStatusReducer from './attacksStatusReducer';
import buildStatusReducer from './buildStatusReducer';
import retrainStatusReducer from './retrainStatusReducer';
import mmtStatusReducer from './mmtStatusReducer';
import predictStatusReducer from './predictStatusReducer';

const rootReducer = combineReducers({
  notify: notificationReducer,
  models: allModelsReducer,
  model: modelReducer,
  shapValues: shapReducer,
  limeValues: limeReducer,
  xaiStatus: xaiStatusReducer,
  reports: reportsReducer,
  metrics: metricsReducer,
  attacksStatus: attacksStatusReducer,
  buildStatus: buildStatusReducer,
  retrainStatus: retrainStatusReducer,
  mmtStatus: mmtStatusReducer,
  predictStatus: predictStatusReducer,
});

export default rootReducer;
