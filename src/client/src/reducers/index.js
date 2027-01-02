import { combineReducers } from 'redux';

import notificationReducer from './notificationReducer';
import allModelsReducer from './allModelsReducer';
import reportsReducer from './reportsReducer';

const rootReducer = combineReducers({
  notify: notificationReducer,
  models: allModelsReducer,
  reports: reportsReducer,
});

export default rootReducer;
